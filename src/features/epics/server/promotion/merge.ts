import { DomainError } from "@/lib/api/route"
import { AcaoAuditoria, recordAudit } from "@/lib/db"
import { countPromotionFailure, type PromotionFailure } from "@/lib/telemetry/epic-promotion"
import { telemetry } from "@/lib/telemetry/server"
import { GithubError } from "@/features/github/client"
import { toGithubDomainError } from "@/features/github/server/errors"
import { EPIC_AUDIT_ENTITY } from "../../constants"
import { APPROVAL_LOSS_LABELS, midSentence, PROMOTION_ERROR } from "../../promotion/constants"
import { approvalLoss, canApprove, childrenIn, evaluatePromotion, includedIds } from "../../promotion/rules"
import type { ApprovePromotionInput, MergePromotionInput } from "../../promotion/schemas"
import type { PromotionChildDto, PromotionImpediment, PullFacts } from "../../promotion/types"
import { publishEpicUpdated } from "../events"
import { assertIsolationSupported } from "../integration/compatibility"
import { containsCommit } from "../integration/github"
import { loadContext, type PromotionContext } from "./context"
import { mergeInto, readPull } from "./github"
import { noteEpicMilestones } from "./milestones"
import { failureOf, noteMerge, refreshPromotion } from "./refresh"
import { currentPromotion, withPromotion, type HeldPromotion } from "./store"

/**
 * Aprovação do conteúdo e merge final (OPE-291): dois atos do dono, sempre pela tela. Nada aqui é chamado por rotina, fila,
 * agente ou pelo merge automático das filhas.
 */

const refuse = (message: string, code: string, details?: unknown) => new DomainError(409, message, code, details)
const changed = (detail: string) => refuse(`${detail} Confira a entrega de novo antes de continuar.`, PROMOTION_ERROR.changed)

/** Reserva a entrega e relê o GitHub: as ações decidem pelo que está lá agora, não pelo que a tela mostrava. */
async function withFresh(epicId: string, projectId: string, run: (context: PromotionContext, held: HeldPromotion) => Promise<void>): Promise<void> {
    assertIsolationSupported()
    const context = await loadContext(epicId, projectId)
    const promotion = await currentPromotion(context)
    if (!promotion?.prNumber) throw refuse("O PR desta entrega ainda não foi aberto.", PROMOTION_ERROR.blocked)
    try {
        await withPromotion(promotion, async (held) => run(await refreshPromotion(context, held), held))
        await noteEpicMilestones(epicId)
    } catch (error) {
        toGithubDomainError(error)
    } finally {
        await publishEpicUpdated(epicId, "promotion")
    }
}

function assertShown(pull: PullFacts | null, input: { prNumber: number; headSha: string }): asserts pull is PullFacts {
    if (pull?.state !== "open") throw changed("O PR não está mais aberto.")
    if (pull.number !== input.prNumber) throw changed("O PR desta entrega mudou.")
    if (pull.headSha !== input.headSha) throw changed("A branch do épico recebeu commits novos.")
}

export async function approvePromotion(epicId: string, projectId: string, input: ApprovePromotionInput, actorId: string): Promise<void> {
    await withFresh(epicId, projectId, async (context, held) => {
        const { pull } = held.doc
        assertShown(pull, input)
        const children = includedIds(context.children)
        if (context.target !== input.target) throw changed("O destino final mudou.")
        if (JSON.stringify([...input.children].sort()) !== JSON.stringify(children)) throw changed("As tarefas incluídas mudaram.")
        const { impediments } = evaluatePromotion(held.doc, context.children)
        if (!canApprove(impediments)) throw refuse(impediments.map((item) => item.message).join(" "), PROMOTION_ERROR.blocked)
        await held.save({ approval: { prNumber: pull.number, headSha: pull.headSha, target: context.target, children, by: actorId, at: new Date() }, approvalLost: null })
        await held.mark("approved")
        await recordAudit({
            userId: actorId,
            entidade: EPIC_AUDIT_ENTITY,
            entidadeId: epicId,
            acao: AcaoAuditoria.ATUALIZAR,
            depois: { codigo: context.root.code, repositorio: context.repo, entregaFinal: `Conteúdo aprovado: PR #${pull.number}, commit ${pull.headSha.slice(0, 7)} para ${context.target}, ${children.length} tarefa(s)` },
        })
    })
}

const CATEGORY: Partial<Record<PromotionImpediment["id"], PromotionFailure>> = { conflict: "conflict", behind: "conflict", failed_checks: "checks", inconclusive_checks: "checks", running_checks: "checks", no_checks_yet: "checks", review: "protection", changes: "protection", protection: "protection", protected: "protection", method: "protection", draft: "protection" }

/** Nada impede o merge, e cada aviso foi aceito no diálogo. */
function assertMergeable(doc: HeldPromotion["doc"], children: readonly PromotionChildDto[], accepted: MergePromotionInput["accepted"]): void {
    const { impediments, acceptances } = evaluatePromotion(doc, children)
    if (impediments.length) {
        countPromotionFailure(doc.sampled, "merge", CATEGORY[impediments[0]!.id] ?? "stale")
        throw refuse(impediments.map((item) => item.message).join(" "), PROMOTION_ERROR.blocked)
    }
    const missing = acceptances.filter((item) => !accepted.includes(item.id))
    if (missing.length) throw refuse(missing.map((item) => item.message).join(" "), PROMOTION_ERROR.confirm, { acceptances: missing })
}

/**
 * Pede o merge do commit aprovado no destino aprovado. Devolve o commit criado; `null` = o destino já tinha o conteúdo, por
 * um merge que não partiu daqui.
 */
async function requestMerge({ repo, target, integration }: PromotionContext, held: HeldPromotion, pull: PullFacts): Promise<{ sha: string | null } | null> {
    try {
        return await mergeInto(repo, target, pull.headSha, `Merge pull request #${pull.number} from ${repo.split("/")[0]}/${integration.branch}`)
    } catch (error) {
        if (!(error instanceof GithubError)) throw error
        // O GitHub pode ter feito o merge e a resposta se perdido: só o destino sabe.
        const landed = await containsCommit(repo, pull.headSha, target).catch(() => null)
        if (landed) return { sha: (await readPull(repo, pull.number).catch(() => null))?.mergeSha ?? null }
        if (landed === null || error.code === "UNAVAILABLE") throw refuse("O GitHub não confirmou o merge. O Opex vai conferir de novo em instantes; não é preciso repetir agora.", PROMOTION_ERROR.uncertain)
        await held.save({ mergeRequest: null })
        throw error
    }
}

/**
 * Última conferência antes do pedido: a rota da central, as tarefas e o PR são relidos, com revisões e verificações, porque o
 * merge direto no destino não passa pelas regras do PR. Depois disto, o pedido só pode levar o commit aprovado ao destino
 * aprovado, mesmo que o PR ou a branch do épico mude. Devolve o PR como foi lido.
 */
async function assertStillApproved(context: PromotionContext, held: HeldPromotion, pull: PullFacts, accepted: MergePromotionInput["accepted"]): Promise<PullFacts> {
    const latest = await loadContext(context.epicId, context.projectId)
    const now = await readPull(context.repo, pull.number)
    if (latest.integration.id !== context.integration.id || now.headRef !== latest.integration.branch) throw changed("A branch do épico mudou.")
    if (now.baseRef !== latest.target) throw changed(`O PR aponta para ${now.baseRef}, e o destino final é ${latest.target}.`)
    assertShown(now, { prNumber: pull.number, headSha: pull.headSha })
    const children = childrenIn(latest.children, held.doc)
    const lost = approvalLoss(held.doc.approval!, { prNumber: now.number, headSha: now.headSha, target: latest.target, children: includedIds(children) })
    if (lost) throw changed(`${APPROVAL_LOSS_LABELS[lost]}.`)
    if (now.baseSha !== pull.baseSha) throw changed(`${latest.target} recebeu commits novos.`)
    // Gravado antes da recusa: a tela passa a mostrar o que impede.
    await held.save({ pull: now })
    assertMergeable(held.doc, children, accepted)
    return now
}

async function merge(epicId: string, projectId: string, input: MergePromotionInput, actorId: string): Promise<void> {
    await withFresh(epicId, projectId, async (context, held) => {
        const { doc } = held
        // Mergeado por outra tela, no GitHub ou por um pedido cuja resposta se perdeu: a releitura acima já registrou.
        if (doc.merge && doc.prNumber === input.prNumber) return
        const fail = (category: PromotionFailure) => countPromotionFailure(doc.sampled, "merge", category)
        try {
            const { pull, approval } = doc
            assertShown(pull, input)
            if (!approval) throw refuse(doc.approvalLost ? `A aprovação não vale mais: ${midSentence(APPROVAL_LOSS_LABELS[doc.approvalLost])}. Aprove o conteúdo de novo.` : "Aprove o conteúdo antes do merge.", PROMOTION_ERROR.notApproved)
            if (context.target !== input.target) throw changed("O destino final mudou.")
            if (pull.baseSha !== input.baseSha) throw changed(`${context.target} recebeu commits novos.`)
            assertMergeable(doc, context.children, input.accepted)
            const latest = await assertStillApproved(context, held, pull, input.accepted)
            // Gravado antes do pedido: se este processo cair, a próxima leitura sabe de quem foi o merge.
            await held.save({ mergeRequest: { headSha: latest.headSha, by: actorId, at: new Date() } })
            await held.renew()
            const made = await requestMerge(context, held, latest)
            if (made) await noteMerge(context, held, { ...latest, mergedAt: null, mergeSha: made.sha })
            else await held.save({ mergeRequest: null })
        } catch (error) {
            if (!(error instanceof DomainError)) fail(failureOf(error))
            else if (error.code === PROMOTION_ERROR.changed || error.code === PROMOTION_ERROR.notApproved) fail("stale")
            else if (error.code === PROMOTION_ERROR.uncertain) fail("unavailable")
            throw error
        }
        // O merge está feito: se a comprovação falhar agora, a varredura a repete, sem tocar no merge.
        await refreshPromotion(context, held).catch((error: unknown) => {
            if (!(error instanceof GithubError)) throw error
        })
    })
}

export const mergePromotion = (epicId: string, projectId: string, input: MergePromotionInput, actorId: string): Promise<void> => telemetry.measure("epics.promotion.merge", () => merge(epicId, projectId, input, actorId))
