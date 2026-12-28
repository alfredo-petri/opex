import { DomainError } from "@/lib/api/route"
import { dbConnect } from "@/lib/db"
import { Epic } from "@/lib/db/models/Epic"
import { EpicPromotion } from "@/lib/db/models/EpicPromotion"
import { logger } from "@/lib/logger"
import { GithubError } from "@/features/github/client"
import { toGithubDomainError } from "@/features/github/server/errors"
import { PROMOTION_ERROR } from "../../promotion/constants"
import { allDelivered, pendingChildren } from "../../promotion/rules"
import { publishEpicUpdated } from "../events"
import { assertIsolationSupported, isolationBlocker } from "../integration/compatibility"
import { retryCleanup } from "./cleanup"
import { loadContext, loadContexts, type PromotionContext } from "./context"
import { noteEpicMilestones } from "./milestones"
import { refreshPromotion } from "./refresh"
import { ensurePromotion, withPromotion, type PromotionDoc } from "./store"

/** Acompanhamento das entregas finais (OPE-291): só lê e registra. Nunca abre PR, aprova nem faz merge. */

/** O que a tela mostra: sem mudança aqui, nenhum evento é publicado. */
const shownOf = ({ status, pull, comparison, otherPulls, emptyReads, approval, approvalLost, merge, prNumber, error }: PromotionDoc) => JSON.stringify([status, pull, comparison, otherPulls, emptyReads, approval, approvalLost, merge, prNumber, error])

async function refresh(context: PromotionContext): Promise<boolean> {
    const promotion = await ensurePromotion(context)
    return withPromotion(promotion, async (held) => {
        const before = shownOf(held.doc)
        try {
            await refreshPromotion(context, held)
        } catch (error) {
            // A falha já está registrada na entrega: a tela a mostra ao lado do último estado conhecido.
            if (before !== shownOf(held.doc)) await publishEpicUpdated(context.epicId, "promotion")
            throw error
        }
        return before !== shownOf(held.doc)
    })
}

/** "Conferir agora". */
export async function checkPromotion(epicId: string, projectId: string): Promise<void> {
    assertIsolationSupported()
    const context = await loadContext(epicId, projectId)
    if (await refresh(context).catch(toGithubDomainError)) await publishEpicUpdated(epicId, "promotion")
    await noteEpicMilestones(epicId)
}

/** Há o que conferir: tarefas prontas e ainda fora do destino, ou um PR em andamento. */
const worthReading = (context: PromotionContext, open: ReadonlyMap<string, number | null>) =>
    Boolean(open.get(context.integration.id)) || (!pendingChildren(context.children).length && context.children.some((child) => child.situation === "included") && (open.has(context.integration.id) || !allDelivered(context.children)))

/** A branch do épico foi trocada: a entrega dela não terminou e vira histórico. */
async function closeReplaced(integrationIds: readonly string[]): Promise<void> {
    if (!integrationIds.length) return
    const epics = await Epic.find({ "integrations.id": { $in: [...integrationIds] } }).select({ integrations: 1 }).lean()
    const current = new Set(epics.flatMap((epic) => (epic.integrations ?? []).flatMap((item) => (item.state === "retired" ? [] : [item.id]))))
    const gone = integrationIds.filter((id) => !current.has(id))
    if (gone.length) await EpicPromotion.updateMany({ integrationId: { $in: gone }, status: "open" }, { $set: { status: "closed" } })
}

/** Etapa da rotina `agentic-pr-watch`. Uma entrega com falha não atrapalha as outras. */
export async function watchPromotions(): Promise<string> {
    if (isolationBlocker()) return "Entregas finais: não se aplica aqui"
    await dbConnect()
    const epics = await Epic.find({ status: { $ne: "archived" }, "integrations.state": "active" }).select({ taskId: 1 }).lean()
    const docs = await EpicPromotion.find({ status: "open" }).select({ integrationId: 1, prNumber: 1 }).lean()
    const open = new Map(docs.map((doc) => [doc.integrationId, doc.prNumber]))
    await closeReplaced(docs.map((doc) => doc.integrationId))
    const result = { checked: 0, failed: 0 }
    const attempt = async (epicId: string, run: () => Promise<boolean>): Promise<boolean> => {
        try {
            if (await run()) await publishEpicUpdated(epicId, "promotion")
            result.checked++
        } catch (error) {
            // Outra ação está com a entrega: ela mesma relê o GitHub.
            if (error instanceof DomainError && error.code === PROMOTION_ERROR.busy) return true
            result.failed++
            logger.warn({ err: error, epicId }, "[epics] Falha ao conferir a entrega final")
            // Sem token ou sem limite, as próximas falhariam do mesmo jeito.
            if (error instanceof GithubError && (error.code === "RATE_LIMITED" || error.code === "NOT_CONFIGURED")) return false
        }
        return true
    }
    let reachable = true
    for (const { taskId } of epics) {
        if (!reachable) break
        let contexts: PromotionContext[] = []
        try {
            contexts = await loadContexts(taskId)
        } catch (error) {
            result.failed++
            logger.warn({ err: error, epicId: taskId }, "[epics] Falha ao carregar a entrega final")
        }
        for (const context of contexts) {
            if (reachable && worthReading(context, open)) reachable = await attempt(taskId, () => refresh(context))
        }
    }
    const cleanups = reachable ? await EpicPromotion.find({ "cleanup.state": "retired" }).select({ epicId: 1, projectId: 1 }).lean() : []
    for (const { epicId, projectId } of cleanups) {
        if (reachable) reachable = await attempt(epicId, () => retryCleanup(epicId, projectId))
    }
    // Por último, e só com o banco: a última comprovação do épico pode ter vindo de outra rotina ou de outro repositório.
    for (const epicId of new Set(await EpicPromotion.distinct("epicId"))) await noteEpicMilestones(epicId)
    return `Entregas finais: ${result.checked} conferida(s)${result.failed ? `, ${result.failed} com falha` : ""}`
}
