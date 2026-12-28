import { AcaoAuditoria, recordAudit } from "@/lib/db"
import { DomainError } from "@/lib/api/route"
import { TaskDelivery } from "@/lib/db/models/Epic"
import { EpicPromotion } from "@/lib/db/models/EpicPromotion"
import { logger } from "@/lib/logger"
import { addPromotionDurations, countPromotionFailure, type PromotionFailure } from "@/lib/telemetry/epic-promotion"
import { telemetry } from "@/lib/telemetry/server"
import { GithubError } from "@/features/github/client"
import { errorMessage } from "@/features/github/server/errors"
import { EPIC_AUDIT_ENTITY } from "../../constants"
import { taskKey } from "../../keys"
import { promotionBlock, withPromotionBlock } from "../../promotion/body"
import { attributeCommits } from "../../promotion/commits"
import { PROMOTION_ERROR } from "../../promotion/constants"
import { allDelivered, approvalLoss, childrenIn, evaluatePromotion, includedIds, pendingChildren, phaseOf } from "../../promotion/rules"
import type { ComparisonSummary, PullFacts } from "../../promotion/types"
import { refreshDeliveries } from "../deliveries"
import { branchHead, containsCommit, isNotFound, readRepository } from "../integration/github"
import { measurable } from "../integration/telemetry"
import { withPullTextLock } from "../lock"
import { loadChildren, type PromotionContext } from "./context"
import { compareBranches, getPull, patchPull, pullsFrom, readPull, type ListedPull } from "./github"
import type { HeldPromotion } from "./store"

/**
 * Leitura de uma entrega final no GitHub (OPE-291). É o único caminho que atualiza o registro: a tela, a varredura e cada
 * ação passam por aqui, então uma operação interrompida é retomada a partir do que o GitHub diz, nunca repetida às cegas.
 */

export const failureOf = (error: unknown): PromotionFailure => {
    if (error instanceof DomainError) return error.code === PROMOTION_ERROR.uncertain ? "unavailable" : "stale"
    if (!(error instanceof GithubError)) return "unavailable"
    if (error.code === "RATE_LIMITED") return "rate_limit"
    if (error.code === "UNAVAILABLE") return "unavailable"
    return error.code === "REJECTED" ? "rejected" : "permission"
}

/** Ponta da branch; `null` só quando o repositório responde e a branch não existe. */
export async function headOf(repo: string, branch: string): Promise<string | null> {
    try {
        return await branchHead(repo, branch)
    } catch (error) {
        if (!isNotFound(error)) throw error
        await readRepository(repo)
        return null
    }
}

/**
 * Tarefas dadas como integradas cujo commit não está em `headSha`. A prova da integração é de uma leitura anterior, e a
 * branch pode ter sido reescrita desde então. Sem resposta do GitHub, lança: a dúvida nunca vira presença.
 */
async function missingFrom(context: PromotionContext, headSha: string, listed: ReadonlySet<string>): Promise<string[]> {
    const applicable = new Set(context.children.flatMap((child) => (child.situation === "included" && !child.delivered ? [child.taskId] : [])))
    const missing: string[] = []
    for (const { taskId, integratedSha } of context.owners) {
        if (!applicable.has(taskId) || !integratedSha || listed.has(integratedSha)) continue
        if (!(await containsCommit(context.repo, integratedSha, headSha))) missing.push(taskId)
    }
    return missing
}

export async function compare(context: PromotionContext, headSha: string): Promise<ComparisonSummary> {
    // Entre dois commits, e não duas branches: é o que o diálogo confirma, e as páginas não misturam duas pontas.
    const baseSha = await branchHead(context.repo, context.target)
    const { ahead, behind, commits, partial } = await compareBranches(context.repo, baseSha, headSha)
    const missing = await missingFrom(context, headSha, new Set(commits.map((commit) => commit.sha)))
    return { baseSha, headSha, ahead, behind, partial, missing, ...attributeCommits(commits, context.owners) }
}

const isMergedInto = (pull: ListedPull, target: string, since: Date) => pull.merged_at !== null && pull.base.ref === target && new Date(pull.merged_at).getTime() >= new Date(since).getTime()

/** Merge feito fora do Opex, em um PR que esta entrega não acompanhava. PR de uma entrega anterior não conta de novo. */
async function externalMerge(context: PromotionContext, pulls: readonly ListedPull[]): Promise<ListedPull | null> {
    const candidates = pulls.filter((pull) => isMergedInto(pull, context.target, context.integration.at))
    if (!candidates.length) return null
    const past = await EpicPromotion.find({ integrationId: context.integration.id, status: "delivered" }).select({ prNumber: 1 }).lean()
    return candidates.find((pull) => !past.some((item) => item.prNumber === pull.number)) ?? null
}

/** Mantém a lista de tarefas do PR em dia, sem tocar no que a pessoa escreveu. Falhar aqui não atrapalha a entrega. */
export async function syncBody(context: PromotionContext, held: HeldPromotion, pull: Pick<ListedPull, "number" | "body">): Promise<void> {
    const { epicId, root, integration, target, children } = context
    const block = promotionBlock({ epicId, root, branch: integration.branch, target, children, comparison: held.doc.comparison })
    const updated = (body: string | null) => {
        const current = (body ?? "").replace(/\r\n/g, "\n")
        const next = withPromotionBlock(current, epicId, block)
        return next === current ? null : next
    }
    if (updated(pull.body) === null) return
    try {
        // O GitHub só grava o texto inteiro: ler e gravar é um passo só por PR, que outro épico da mesma branch pode dividir.
        await withPullTextLock(context.repo, pull.number, async (stillHeld) => {
            await held.renew()
            const body = updated((await getPull(context.repo, pull.number)).body)
            if (body !== null && (await stillHeld())) await patchPull(context.repo, pull.number, { body })
        })
    } catch (error) {
        logger.warn({ err: error, repo: context.repo }, "[epics] Texto do PR final não atualizado")
    }
}

/** O merge aconteceu: registra uma vez, com quem o pediu quando partiu daqui. */
export async function noteMerge(context: PromotionContext, held: HeldPromotion, pull: Pick<PullFacts, "number" | "url" | "headSha" | "mergedAt" | "mergeSha">): Promise<void> {
    if (held.doc.merge) return
    const { mergeRequest, approval } = held.doc
    const own = mergeRequest?.headSha === pull.headSha
    await held.save({
        prNumber: pull.number,
        prUrl: pull.url,
        merge: { at: pull.mergedAt ? new Date(pull.mergedAt) : new Date(), sha: pull.mergeSha, headSha: pull.headSha, via: own ? "opex" : "github" },
        children: approval?.headSha === pull.headSha ? approval.children : includedIds(context.children),
    })
    if (!(await held.mark("merged"))) return
    await recordAudit({
        userId: own ? mergeRequest.by : "system",
        entidade: EPIC_AUDIT_ENTITY,
        entidadeId: context.epicId,
        acao: AcaoAuditoria.ATUALIZAR,
        depois: { codigo: context.root.code, repositorio: context.repo, entregaFinal: `${own ? "Merge" : "Merge feito no GitHub reconhecido"}: PR #${pull.number}, ${context.integration.branch} → ${context.target} (${pull.headSha.slice(0, 7)})` },
    })
}

/** O que o GitHub respondeu às tarefas que não puderam ser comprovadas. */
async function unprovenMessage({ target }: PromotionContext, held: HeldPromotion, left: readonly { taskId: string; code: string }[]): Promise<string> {
    const deliveries = await TaskDelivery.find({ key: { $in: left.map((child) => taskKey(child.taskId)) } }).select({ error: 1, evidence: 1 }).lean()
    const cause = deliveries.flatMap((delivery) => delivery.evidence?.error ?? delivery.error ?? [])[0]
    const codes = left.map((child) => child.code).join(", ")
    return `${held.doc.merge ? `O merge está feito, mas falta comprovar ${codes} em ${target}` : `Não foi possível comprovar ${codes} em ${target}`}: ${cause ?? "o GitHub não respondeu"}`
}

/**
 * Confere no GitHub se cada tarefa chegou ao destino. É essa prova, e não o merge, que libera quem depende do épico.
 * `failure`: a consulta falhou, o que é diferente de ter respondido que a tarefa ainda não está lá.
 */
async function confirm(context: PromotionContext, held: HeldPromotion): Promise<{ context: PromotionContext; failure: string | null }> {
    const measured = telemetry.start("epics.promotion.confirm")
    try {
        const ids = context.children.flatMap((child) => (!child.delivered && (child.situation === "included" || held.doc.children.includes(child.taskId)) ? [child.taskId] : []))
        const { failed } = await refreshDeliveries(ids.map(taskKey))
        const loaded = await loadChildren(context.epicId, context.integration, context.target)
        const next = { ...context, ...loaded, children: childrenIn(loaded.children, held.doc) }
        const left = next.children.filter((child) => ids.includes(child.taskId) && !child.delivered)
        const failure = failed && left.length ? await unprovenMessage(context, held, left) : null
        if (failure) {
            measured.error({ code: "ERR_NETWORK" })
            countPromotionFailure(held.doc.sampled, "confirm", "unavailable")
        } else if (next.children.some((child) => child.delivered)) measured.ok()
        else measured.cancel()
        return { context: next, failure }
    } catch (error) {
        measured.error(error)
        throw error
    }
}

/** Encerra a entrega. O que entrar na branch depois disto é outra. */
async function finish(held: HeldPromotion, children: string[], now: Date): Promise<void> {
    const { waiting, spent = { owner: 0, technical: 0 } } = held.doc
    const total = waiting ? { ...spent, [waiting.phase]: spent[waiting.phase] + Math.max(0, now.getTime() - new Date(waiting.since).getTime()) } : spent
    await held.save({ status: "delivered", children, spent: total, waiting: null, error: null, checkedAt: now })
    if (await held.mark("delivered")) addPromotionDurations(held.doc.sampled, total)
}

async function read(input: PromotionContext, held: HeldPromotion): Promise<{ context: PromotionContext; failure: string | null }> {
    let context = input
    let failure: string | null = null
    const { repo, integration, target } = context
    const { doc } = held
    const [head, pulls] = await Promise.all([headOf(repo, integration.branch), pullsFrom(repo, integration.branch)])
    const listed = pulls.find((pull) => pull.number === doc.prNumber && pull.base.ref === target)
    const detail = listed ? await readPull(repo, listed.number) : null
    // São duas leituras: a base do PR pode ter mudado entre elas, inclusive para uma branch no mesmo commit.
    const own = detail?.baseRef === target && detail.headRef === integration.branch ? listed : undefined
    // O destino mudou, no PR ou na central: aquele PR não é mais o desta entrega.
    const pull = own ? detail : null
    const merged = pull?.state === "merged"
    // Pedido de merge sem resposta: quem diz se ele aconteceu é o destino, e não o PR, que pode ter mudado de base.
    const asked = !merged && !doc.merge && doc.prNumber !== null ? doc.mergeRequest : null
    const landed = asked && (await containsCommit(repo, asked.headSha, target)) ? asked : null
    const moved = doc.prNumber !== null && !own && !doc.merge && !landed

    const measured = merged || !head ? null : telemetry.start("epics.promotion.compare")
    let comparison = doc.comparison
    try {
        if (measured) comparison = await compare(context, pull?.state === "open" ? pull.headSha : head!)
        measured?.ok()
    } catch (error) {
        measured?.error(measurable(error))
        throw error
    }

    context = { ...context, children: childrenIn(context.children, { comparison, merge: merged ? pull : (landed ?? doc.merge) }) }

    const now = new Date()
    const approval = doc.approval
    const lost = !approval ? null : moved ? "target" : pull?.state === "open" ? approvalLoss(approval, { prNumber: pull.number, headSha: pull.headSha, target, children: includedIds(context.children) }) : null
    const emptyReads = pull?.state !== "open" || pull.checks.length ? 0 : doc.pull?.headSha === pull.headSha ? doc.emptyReads + 1 : 1
    await held.save({
        target,
        pull,
        comparison,
        emptyReads,
        otherPulls: pulls.filter((item) => item.state === "open" && item.number !== own?.number).map((item) => ({ number: item.number, url: item.html_url, baseRef: item.number === detail?.number ? detail.baseRef : item.base.ref })),
        ...(own ? { prUrl: own.html_url } : moved ? { prNumber: null, prUrl: null } : {}),
        ...(lost ? { approval: null, approvalLost: lost } : {}),
    })

    if (merged) await noteMerge(context, held, pull)
    else if (landed) await noteMerge(context, held, { number: doc.prNumber!, url: doc.prUrl!, headSha: landed.headSha, mergedAt: null, mergeSha: null })
    const external = own || doc.merge ? null : await externalMerge(context, pulls)
    if (doc.merge || external || (comparison?.ahead === 0 && context.children.some((child) => child.situation === "included"))) {
        const result = await confirm(context, held)
        context = result.context
        failure = result.failure
        const done = new Set(context.children.flatMap((child) => (child.delivered ? [child.taskId] : [])))
        // O merge de fora só é reconhecido com as entregas comprovadas no destino.
        if (external && allDelivered(context.children)) await noteMerge(context, held, { number: external.number, url: external.html_url, headSha: external.head.sha, mergedAt: external.merged_at, mergeSha: external.merge_commit_sha ?? null })
        const carried = doc.merge ? doc.children : includedIds(context.children)
        // Tarefa que entrou na branch depois do merge fica para a próxima entrega.
        const later = Boolean(doc.merge && head && head !== doc.merge.headSha) && !failure
        if (carried.length ? carried.every((id) => done.has(id)) || (later && carried.some((id) => done.has(id))) : allDelivered(context.children)) {
            await finish(held, carried.length ? carried.filter((id) => done.has(id)) : [...done], now)
            return { context, failure: null }
        }
    } else if (own && pull?.state === "open") await syncBody(context, held, own)

    const { stage } = evaluatePromotion(doc, context.children)
    if (!pendingChildren(context.children).length && stage !== "developing") await held.mark("developed")
    const phase = phaseOf(stage)
    const { waiting, spent = { owner: 0, technical: 0 } } = doc
    // Só conta a partir do desenvolvimento pronto; antes disso não há entrega a esperar.
    const clock = stage === "developing" ? (waiting ? { waiting: null } : {}) : waiting?.phase === phase ? {} : { waiting: { phase, since: now }, ...(waiting ? { spent: { ...spent, [waiting.phase]: spent[waiting.phase] + (now.getTime() - new Date(waiting.since).getTime()) } } : {}) }
    await held.save({ ...clock, checkedAt: now, error: failure })
    return { context, failure }
}

/**
 * Relê o GitHub e atualiza o registro. Em falha, o último estado conhecido fica na tela com o motivo. A comprovação que não
 * pôde ser consultada também lança, depois de gravar o merge: "Conferir agora" não pode parecer que deu certo.
 */
export async function refreshPromotion(context: PromotionContext, held: HeldPromotion): Promise<PromotionContext> {
    // Encerrada: o que veio depois é outra entrega, e o histórico não muda.
    if (held.doc.status !== "open") return context
    let result: Awaited<ReturnType<typeof read>>
    try {
        result = await read(context, held)
    } catch (error) {
        if (error instanceof GithubError) {
            countPromotionFailure(held.doc.sampled, "compare", failureOf(error))
            await held.save({ error: errorMessage(error) })
        }
        throw error
    }
    if (result.failure) throw new GithubError(result.failure, "UNAVAILABLE", 502)
    return result.context
}
