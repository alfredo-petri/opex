import { DomainError } from "@/lib/api/route"
import { AcaoAuditoria, recordAudit } from "@/lib/db"
import { telemetry } from "@/lib/telemetry/server"
import { GithubError } from "@/features/github/client"
import { toGithubDomainError } from "@/features/github/server/errors"
import { EPIC_AUDIT_ENTITY } from "../../constants"
import { hasPromotionBlock, promotionBlock, promotionTitle } from "../../promotion/body"
import { PROMOTION_ERROR } from "../../promotion/constants"
import { childrenIn, includedIds, pendingChildren } from "../../promotion/rules"
import type { OpenPromotionInput } from "../../promotion/schemas"
import type { ComparisonSummary } from "../../promotion/types"
import { publishEpicUpdated } from "../events"
import { assertIsolationSupported } from "../integration/compatibility"
import { branchHead, readRepository } from "../integration/github"
import { countPromotionFailure } from "@/lib/telemetry/epic-promotion"
import { loadContext, type PromotionContext } from "./context"
import { createPull, patchPull, pullsFrom, type ListedPull } from "./github"
import { noteEpicMilestones } from "./milestones"
import { compare, failureOf, headOf, refreshPromotion, syncBody } from "./refresh"
import { ensurePromotion, withPromotion, type HeldPromotion } from "./store"

/** Abrir, reutilizar ou reabrir o PR consolidado (OPE-291). */

const refuse = (message: string, code: string = PROMOTION_ERROR.blocked) => new DomainError(409, message, code)

const changed = (detail: string) => refuse(`${detail} Confira a entrega de novo antes de continuar.`, PROMOTION_ERROR.changed)

/** O PR leva o que a pessoa leu no diálogo, e nada que tenha mudado desde então. */
function assertConfirmed(input: OpenPromotionInput, { integration, target, children }: PromotionContext, comparison: ComparisonSummary, prNumber: number | null): void {
    if (input.branch !== integration.branch) throw changed("A branch do épico mudou.")
    if (input.target !== target) throw changed("O destino final mudou.")
    if (input.headSha !== comparison.headSha) throw changed("A branch do épico recebeu commits novos.")
    // Com outra ponta no destino, as mesmas tarefas podem vir com outras diferenças.
    if (input.baseSha !== comparison.baseSha) throw changed(`${target} mudou, e a diferença a levar pode ser outra.`)
    if (JSON.stringify([...input.children].sort()) !== JSON.stringify(includedIds(children))) throw changed("As tarefas incluídas mudaram.")
    if (input.prNumber !== undefined && input.prNumber !== prNumber) throw changed("O PR desta entrega mudou.")
}

/** As duas pontas ainda são as confirmadas? Lidas logo antes de escrever: a procura do PR leva tempo, e elas podem ter mudado. */
async function assertUnmoved({ repo, integration, target }: PromotionContext, { headSha, baseSha }: ComparisonSummary): Promise<void> {
    const [head, base] = await Promise.all([headOf(repo, integration.branch), branchHead(repo, target)])
    if (head !== headSha) throw changed("A branch do épico mudou.")
    if (base !== baseSha) throw changed(`${target} mudou, e a diferença a levar pode ser outra.`)
}

/**
 * O PR ficou com o que foi confirmado? O GitHub o cria pelos nomes das branches, então uma delas pode mudar no instante do
 * pedido. O PR já está registrado e segue acompanhado, mas a abertura não vale como confirmada.
 */
async function assertOpenedAsConfirmed(context: PromotionContext, held: HeldPromotion, number: number, confirmed: ComparisonSummary): Promise<void> {
    try {
        await refreshPromotion(context, held)
    } catch (error) {
        if (!(error instanceof GithubError)) throw error
        throw refuse(`O PR #${number} está aberto, mas o GitHub não confirmou o conteúdo dele. O Opex vai conferir de novo em instantes; não é preciso repetir agora.`, PROMOTION_ERROR.uncertain)
    }
    const { prNumber, comparison } = held.doc
    if (prNumber !== number || comparison?.headSha !== confirmed.headSha || comparison.baseSha !== confirmed.baseSha) throw changed(`O PR #${number} está aberto, mas as branches mudaram nesse instante: ele pode levar outras diferenças.`)
}

const openPull = (pulls: readonly ListedPull[], target: string) => pulls.find((pull) => pull.state === "open" && pull.base.ref === target) ?? null

/** Só há PR a abrir com as tarefas prontas e commits novos. */
function assertReady({ children, integration, target }: PromotionContext, ahead: number): void {
    const pending = pendingChildren(children)
    if (pending.length) throw refuse(`Tarefas ainda fora de ${integration.branch}: ${pending.map((child) => child.code).join(", ")}. Conclua, cancele, arquive ou desvincule antes de abrir o PR.`)
    if (!includedIds(children).length) throw refuse(`Nenhuma tarefa deste repositório foi integrada em ${integration.branch}.`)
    if (!ahead) throw refuse(`${integration.branch} não tem commits novos para levar a ${target}.`)
}

/** Cria o PR. Sem resposta, ou se o GitHub diz que já existe, procura antes de concluir que falhou: nunca abre dois. */
async function createOnce(context: PromotionContext, held: HeldPromotion): Promise<{ pull: ListedPull; reused: boolean }> {
    const { epicId, repo, integration, target, root, children } = context
    const body = promotionBlock({ epicId, root, branch: integration.branch, target, children, comparison: held.doc.comparison })
    try {
        return { pull: await createPull(repo, { title: promotionTitle(root), body, head: integration.branch, base: target }), reused: false }
    } catch (error) {
        if (!(error instanceof GithubError) || (error.code !== "UNAVAILABLE" && error.status !== 422)) throw error
        const found = openPull(await pullsFrom(repo, integration.branch), target)
        if (!found) throw error
        return { pull: found, reused: !hasPromotionBlock(found.body, epicId) }
    }
}

async function resolvePull(context: PromotionContext, held: HeldPromotion, reopen: boolean, confirmed: ComparisonSummary): Promise<{ pull: ListedPull; reused: boolean }> {
    const { repo, integration, target } = context
    const pulls = await pullsFrom(repo, integration.branch)
    const existing = openPull(pulls, target)
    if (existing && reopen && existing.number !== held.doc.prNumber) throw changed(`O PR #${existing.number} já está aberto para ${target}: use Abrir outro PR para acompanhá-lo.`)
    const closed = pulls.find((pull) => pull.number === held.doc.prNumber && pull.base.ref === target && !pull.merged_at)
    if (!existing && reopen && !closed) throw refuse("O PR fechado não foi encontrado. Abra outro.")
    await held.renew()
    await assertUnmoved(context, confirmed)
    if (existing) return { pull: existing, reused: existing.number !== held.doc.prNumber }
    if (!reopen) return createOnce(context, held)
    try {
        return { pull: await patchPull(repo, closed!.number, { state: "open" }), reused: false }
    } catch (error) {
        // Resposta perdida: a reabertura pode ter acontecido.
        const found = error instanceof GithubError && error.code === "UNAVAILABLE" ? openPull(await pullsFrom(repo, integration.branch), target) : null
        if (found) return { pull: found, reused: false }
        throw error
    }
}

async function run(epicId: string, projectId: string, input: OpenPromotionInput, actorId: string): Promise<void> {
    assertIsolationSupported()
    const reopen = input.prNumber !== undefined
    const context = await loadContext(epicId, projectId)
    const { repo, integration, target } = context
    const promotion = await ensurePromotion(context)
    await withPromotion(promotion, async (held) => {
        if (held.doc.status !== "open") throw refuse("Tudo o que está na branch do épico já chegou ao destino final.")
        try {
            if ((await readRepository(repo)).permissions?.push === false) throw new GithubError(`O token do GitHub não pode abrir PRs em ${repo}. Dê a ele escrita em conteúdo e em pull requests.`, "FORBIDDEN", 403)
            const head = await headOf(repo, integration.branch)
            if (!head) throw refuse(`A branch ${integration.branch} não existe em ${repo}.`)
            const comparison = await compare(context, head)
            // Gravada antes das recusas: a tela passa a mostrar o que mudou.
            await held.save({ comparison, target })
            const current = { ...context, children: childrenIn(context.children, { comparison, merge: null }) }
            assertReady(current, comparison.ahead)
            assertConfirmed(input, current, comparison, held.doc.prNumber)
            const { pull, reused } = await resolvePull(current, held, reopen, comparison)
            const first = held.doc.prNumber !== pull.number
            await held.save({ prNumber: pull.number, prUrl: pull.html_url, ...(first ? { approval: null, approvalLost: null, pull: null, emptyReads: 0 } : {}) })
            await syncBody(current, held, pull)
            await held.mark("developed")
            await held.mark(reused ? "reused" : "opened")
            await recordAudit({
                userId: actorId,
                entidade: EPIC_AUDIT_ENTITY,
                entidadeId: epicId,
                acao: AcaoAuditoria.ATUALIZAR,
                depois: { codigo: context.root.code, repositorio: repo, entregaFinal: `PR #${pull.number} ${reopen && !first ? "reaberto" : reused ? "reutilizado" : "aberto"}: ${integration.branch} → ${target}` },
            })
            await assertOpenedAsConfirmed(context, held, pull.number, comparison)
        } catch (error) {
            countPromotionFailure(held.doc.sampled, "open", failureOf(error))
            throw error
        }
    }).catch(toGithubDomainError)
}

export async function openPromotion(epicId: string, projectId: string, input: OpenPromotionInput, actorId: string): Promise<void> {
    try {
        await telemetry.measure("epics.promotion.open", () => run(epicId, projectId, input, actorId))
        await noteEpicMilestones(epicId)
    } finally {
        await publishEpicUpdated(epicId, "promotion")
    }
}
