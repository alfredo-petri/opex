import { AgenticWorkbench } from "@/lib/db/models/Agentic"
import { DevTask } from "@/lib/db/models/DevTask"
import { Epic, type EpicPromotionMilestone } from "@/lib/db/models/Epic"
import { EpicPromotion } from "@/lib/db/models/EpicPromotion"
import { logger } from "@/lib/logger"
import { countEpicMilestone, samplePromotion } from "@/lib/telemetry/epic-promotion"
import { currentCycle } from "../../execution/eligibility"
import { taskKey } from "../../keys"
import { countsInProgress } from "../../progress"
import { missingIn } from "../../promotion/rules"
import { loadEpic } from "../children"
import { loadNodeStates } from "../states"

/**
 * Marcos do épico inteiro na telemetria (OPE-291): um por ciclo, somando todos os repositórios. Os contadores de
 * `epic_promotions` são por entrega de repositório e não dizem quantos épicos chegaram ao destino.
 */

/**
 * Quem está de fato na branch do épico: a comparação da entrega em curso, e não a prova guardada da integração, que é de antes
 * de a branch ser reescrita. Repositório sem comparação, ou com a última leitura em falha, ainda não comprova ninguém.
 */
async function presence(epicId: string): Promise<(projectId: string, taskId: string) => boolean> {
    const docs = await EpicPromotion.find({ epicId, status: "open", error: null }).select({ projectId: 1, comparison: 1, merge: 1 }).lean()
    const missing = new Map(docs.flatMap((doc) => (doc.comparison ? [[doc.projectId, new Set(missingIn(doc))] as const] : [])))
    return (projectId, taskId) => missing.get(projectId)?.has(taskId) === false
}

/** Onde o épico está, somando os repositórios; vazio = ainda em desenvolvimento. */
async function reached(epicId: string): Promise<EpicPromotionMilestone[]> {
    const tasks = await DevTask.find({ epicId }).select({ archived: 1, projectId: 1 }).lean()
    const ids = tasks.map((task) => String(task._id))
    const [states, present, open] = await Promise.all([loadNodeStates(ids.map(taskKey)), presence(epicId), AgenticWorkbench.find({ taskId: { $in: ids }, stage: { $ne: "done" } }).select({ taskId: 1 }).lean()])
    const active = new Set(open.map((doc) => doc.taskId))
    const children = tasks.flatMap((task) => {
        const id = String(task._id)
        const state = states.get(taskKey(id))
        if (!state) return [{ delivered: false, integrated: false, active: false }]
        const { concluded, cancelled, proof, integrated } = state
        if (!countsInProgress({ concluded, cancelled, delivered: proof.delivered, archived: task.archived === true })) return []
        // Projeto sem PR não tem destino a comprovar: vale a conclusão.
        const delivered = proof.delivered || (concluded && proof.reason === "no_pr_possible")
        return [{ delivered, integrated: Boolean(integrated?.delivered) && present(task.projectId, id), active: active.has(id) }]
    })
    if (!children.length) return []
    if (children.every((child) => child.delivered)) return ["developed", "delivered"]
    return children.every((child) => !child.active && (child.delivered || child.integrated)) ? ["developed"] : []
}

async function note(epicId: string): Promise<void> {
    const { epic } = await loadEpic(epicId)
    const cycle = currentCycle(epic)
    if (epic.status === "archived" || epic.promotionMarks?.[cycle.number]?.delivered) return
    // Só o ciclo que passou pela entrega final: reabrir um épico já entregue não conta de novo.
    if (!(await EpicPromotion.exists({ epicId, $or: [{ cycle: cycle.number }, { status: "open" }, { "merge.at": { $gte: new Date(cycle.startedAt) } }] }))) return
    const milestones = await reached(epicId)
    if (!milestones.length) return
    const path = `promotionMarks.${cycle.number}`
    // Sorteio único do ciclo, para os dois marcos entrarem ou ficarem de fora juntos.
    await Epic.updateOne({ taskId: epicId, [`${path}.sampled`]: null }, { $set: { [`${path}.sampled`]: samplePromotion() } })
    const sampled = (await loadEpic(epicId)).epic.promotionMarks?.[cycle.number]?.sampled ?? false
    for (const milestone of milestones) {
        const marked = await Epic.updateOne({ taskId: epicId, [`${path}.${milestone}`]: null }, { $set: { [`${path}.${milestone}`]: new Date() } })
        if (marked.modifiedCount) countEpicMilestone(sampled, milestone)
    }
}

/** A medição nunca interrompe a entrega: o que falhar aqui a próxima varredura registra. */
export async function noteEpicMilestones(epicId: string): Promise<void> {
    try {
        await note(epicId)
    } catch (error) {
        logger.warn({ err: error, epicId }, "[epics] Marcos da entrega final não registrados")
    }
}
