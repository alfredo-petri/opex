import { randomUUID } from "node:crypto"
import { cancelReservation, recoverOpening, recoverReservation, reservationFilter } from "./central-deletion"
import { OCCUPIED_ENVIRONMENT } from "@/features/epics/branches/rules"
import { withLinksLock } from "@/features/epics/server/lock"
import { recoverIntegrationWrite } from "@/features/epics/server/integration/write"
import { Epic } from "@/lib/db/models/Epic"
import { EpicEnvironment } from "@/lib/db/models/EpicBranches"
import { isValidObjectId } from "mongoose"
import { DomainError } from "@/lib/api/route"
import { AcaoAuditoria, dbConnect, recordAudit } from "@/lib/db"
import { AgenticCentral, AgenticEvent, AgenticWorkbench, type IAgenticCentral } from "@/lib/db/models/Agentic"
import { Project } from "@/lib/db/models/Project"
import { publishAppEvent } from "@/lib/pusher/channels"
import { AGENT_ROLE_LABELS, AGENT_ROLES, AGENTIC_AUDIT_CENTRAL, AGENTIC_UPDATED_EVENT } from "../constants"
import { parseCentralConfig } from "../logic"
import { defaultCentralConfig, type CentralConfig, type CreateCentralInput } from "../schemas"

import type { CentralDto } from "../types"
import { scheduleAttention } from "./attention-schedule"
import { toCentralDto } from "./dto"
import { centralLogger } from "./log"
import { assertAgentConfigs } from "./settings"

export async function publishAgentic(payload: Record<string, unknown>): Promise<void> {
    await publishAppEvent(AGENTIC_UPDATED_EVENT, payload).catch(() => undefined)
    // Aviso ao dono (OPE-286): em segundo plano, sem segurar o fluxo da mesa.
    scheduleAttention(payload.workbenchId)
}

export async function repoForProject(projectId: string): Promise<{ repo: string; repoUrl: string; sigla: string } | null> {
    const project = await Project.findById(projectId).select({ repo: 1, repoUrl: 1, sigla: 1 }).lean().catch(() => null)
    return project ? { repo: project.repo, repoUrl: project.repoUrl, sigla: project.sigla } : null
}

/** Coluna de entrada do vínculo do projeto (usada como destino ao reabrir a mesa quando a central não define "Ao abrir a mesa"). */
export async function entryColumnForProject(projectId: string): Promise<string | null> {
    const project = await Project.findById(projectId).select({ entryColumnKey: 1 }).lean().catch(() => null)
    return project?.entryColumnKey ?? null
}

async function countsByCentral(): Promise<Map<string, { active: number; running: number }>> {
    const rows = await AgenticWorkbench.aggregate<{ _id: string; active: number; running: number }>([
        { $match: { stage: { $ne: "done" } } },
        { $group: { _id: "$centralId", active: { $sum: 1 }, running: { $sum: { $cond: [{ $eq: ["$runState", "running"] }, 1, 0] } } } },
    ])
    return new Map(rows.map((row) => [row._id, { active: row.active, running: row.running }]))
}

export async function listCentrals(): Promise<CentralDto[]> {
    await dbConnect()
    const [docs, counts, projects] = await Promise.all([AgenticCentral.find().sort({ projectName: 1 }).lean(), countsByCentral(), Project.find().select({ repo: 1, repoUrl: 1, sigla: 1 }).lean()])
    const repos = new Map(projects.map((project) => [String(project._id), { repo: project.repo, repoUrl: project.repoUrl, sigla: project.sigla }]))
    return docs.map((doc) => {
        const count = counts.get(String(doc._id)) ?? { active: 0, running: 0 }
        return toCentralDto(doc, { repo: repos.get(doc.projectId) ?? null, ...count })
    })
}

/** Central + configuração validada (404 se não existir). */
export async function loadCentral(id: string): Promise<{ doc: IAgenticCentral; config: CentralConfig }> {
    if (!isValidObjectId(id)) throw new DomainError(404, "Central não encontrada", "CENTRAL_NOT_FOUND")
    await dbConnect()
    const doc = await AgenticCentral.findById(id).lean()
    if (!doc) throw new DomainError(404, "Central não encontrada", "CENTRAL_NOT_FOUND")
    return { doc, config: parseCentralConfig(doc.config) }
}

export async function getCentral(id: string): Promise<CentralDto> {
    const { doc } = await loadCentral(id)
    const counts = (await countsByCentral()).get(id) ?? { active: 0, running: 0 }
    return toCentralDto(doc, { repo: await repoForProject(doc.projectId), ...counts })
}

export async function createCentral(input: CreateCentralInput, actorId: string): Promise<CentralDto> {
    await dbConnect()
    if (await AgenticCentral.exists({ projectId: input.projectId })) throw new DomainError(409, `Já existe uma central para ${input.projectName}`, "CENTRAL_EXISTS")
    const config = defaultCentralConfig(input.sessionDirectory)
    let doc: IAgenticCentral
    try {
        doc = (await AgenticCentral.create({ projectId: input.projectId, projectName: input.projectName, config })).toObject()
    } catch (error) {
        if ((error as { code?: number }).code === 11000) throw new DomainError(409, `Já existe uma central para ${input.projectName}`, "CENTRAL_EXISTS")
        throw error
    }
    const id = String(doc._id)
    await recordAudit({ userId: actorId, entidade: AGENTIC_AUDIT_CENTRAL, entidadeId: id, acao: AcaoAuditoria.CRIAR, depois: { produto: input.projectName, diretorio: input.sessionDirectory } })
    centralLogger(id).success(`Central criada para ${input.projectName} em ${input.sessionDirectory}`)
    await publishAgentic({ centralId: id })
    // Canal de memórias da central no Engramind (melhor esforço: sem ele, nasce na primeira gravação).
    void import("@/features/ai/server/agent-memory-service").then((memories) => memories.ensureCentralMemoryChannel(id, input.projectName))
    return getCentral(id)
}

export async function updateCentral(id: string, config: CentralConfig, actorId: string): Promise<CentralDto> {
    const { doc, config: before } = await loadCentral(id)
    await assertAgentConfigs(
        AGENT_ROLES.map((role) => ({ label: AGENT_ROLE_LABELS[role].label, config: config.agents[role] })),
        false,
    )
    await withLinksLock(async () => {
        const gitRevision = await recoverIntegrationWrite(doc.projectId)
        const branch = config.git.prTargetBranch
        if (await Epic.exists({ integrations: { $elemMatch: { projectId: doc.projectId, branch, state: { $in: ["active", "creating"] } } } }) ||
            await AgenticWorkbench.exists({ centralId: id, stage: { $ne: "done" }, "gitRoute.mode": "isolated", "gitRoute.target": branch })) {
            throw new DomainError(409, `${branch} está em uso como integração de épico. Escolha outro destino final para a central.`, "CENTRAL_TARGET_IN_USE")
        }
        const saved = await AgenticCentral.updateOne({ _id: doc._id, gitRevision, integrationWrite: null }, { $set: { config, gitRevision: randomUUID() } })
        if (!saved.matchedCount) throw new DomainError(409, "A central mudou. Atualize antes de salvar novamente.", "CENTRAL_BUSY")
    })
    await recordAudit({ userId: actorId, entidade: AGENTIC_AUDIT_CENTRAL, entidadeId: id, acao: AcaoAuditoria.ATUALIZAR, antes: before, depois: config })
    centralLogger(id).info("Configuração da central atualizada")
    await publishAgentic({ centralId: id })
    // A coluna da fila ou o limite podem ter mudado: reavalia a fila da central (import dinâmico evita ciclo).
    void import("./queue")
        .then((queue) => queue.pumpCentralQueue(id))
        .catch(() => undefined)
    return getCentral(id)
}

export async function deleteCentral(id: string, actorId: string): Promise<void> {
    const { doc } = await loadCentral(id)
    if (doc.openingId) await recoverOpening(id)
    const active = await AgenticWorkbench.countDocuments({ centralId: id, stage: { $ne: "done" } })
    if (active > 0) throw new DomainError(409, `A central tem ${active} mesa(s) em andamento: conclua ou exclua as mesas antes`, "CENTRAL_IN_USE")
    // Encerrar o ambiente de teste de um épico depende das pastas configuradas na central.
    if (await EpicEnvironment.exists({ projectId: doc.projectId, ...OCCUPIED_ENVIRONMENT })) throw new DomainError(409, "Um épico deste projeto tem ambiente de teste no servidor: encerre-o antes", "CENTRAL_IN_USE")
    const changed = () => new DomainError(409, "As mesas da central mudaram. Confira as mesas antes de tentar novamente.", "CENTRAL_IN_USE")
    const cleaning = doc.deletion?.phase === "cleaning"
    if (doc.deletion && !cleaning && !await cancelReservation(id, doc.deletion.id, true)) throw changed()
    const finished = await AgenticWorkbench.find({ centralId: id, stage: "done" }).select({ _id: 1, taskId: 1, gitRoute: 1, pr: 1, completedAt: 1, centralDeletionId: 1 }).lean()
    const centralDeletionId = cleaning && doc.deletion ? doc.deletion.id : randomUUID()
    for (const item of finished) {
        if (cleaning && item.centralDeletionId === centralDeletionId) continue
        if (item.centralDeletionId && !await recoverReservation(id, item.centralDeletionId)) throw changed()
        if (item.gitRoute?.mode === "isolated" && item.pr) await (await import("@/features/epics/server/deliveries")).preserveWorkbenchDelivery(item)
    }
    if (!cleaning) {
        // A criação relê deletion sob a mesma trava. Se ela venceu, a conferência do lote abaixo
        // detecta a mesa nova; se a reserva venceu, a abertura não pode inserir.
        const claim = await withLinksLock(async () => {
            if (doc.integrationWrite) await recoverIntegrationWrite(doc.projectId)
            return AgenticCentral.updateOne({ _id: id, deletion: null, openingId: null, integrationWrite: null }, { $set: { deletion: { id: centralDeletionId, phase: "reserving", at: new Date() } } })
        })
        if (!claim.matchedCount) throw changed()
    }
    try {
        for (const item of finished) {
            if (cleaning && item.centralDeletionId === centralDeletionId) continue
            const result = await AgenticWorkbench.updateOne(
                reservationFilter(id, item),
                { $set: { centralDeletionId } },
            )
            if (!result.matchedCount) throw changed()
        }
        if (await AgenticWorkbench.exists({ centralId: id, centralDeletionId: { $ne: centralDeletionId } })) throw changed()
        const fence = await AgenticCentral.updateOne(
            { _id: id, "deletion.id": centralDeletionId, "deletion.phase": cleaning ? "cleaning" : "reserving" },
            { $set: { "deletion.phase": "cleaning" } },
        )
        if (!fence.matchedCount) throw changed()
    } catch (error) {
        if (!cleaning) await cancelReservation(id, centralDeletionId, false)
        throw error
    }
    await (await import("./forks")).deleteCentralForks(id)
    await AgenticEvent.deleteMany({ workbenchId: { $in: finished.map((item) => String(item._id)) } })
    const { deleteWorkbenchFiles } = await import("./files")
    for (const item of finished) await deleteWorkbenchFiles(String(item._id))
    await AgenticWorkbench.deleteMany({ centralId: id, stage: "done", centralDeletionId, _id: { $in: finished.map((item) => item._id) } })
    if (await AgenticWorkbench.exists({ centralId: id })) throw new DomainError(409, "As mesas da central mudaram. Confira as mesas antes de tentar novamente.", "CENTRAL_IN_USE")
    await import("./attention").then(({ forgetWorkbenchAttention }) => forgetWorkbenchAttention(finished.map((item) => String(item._id)))).catch((error: unknown) => centralLogger(id).warn("Falha ao remover os avisos das mesas", { error: error instanceof Error ? error.message : String(error) }))
    // Memórias do agente desenvolvedor desta central: o canal é arquivado no Engramind (recuperável); falha não bloqueia.
    const archived = await (await import("@/features/ai/server/agent-memory-service")).archiveCentralMemories(id)
    await AgenticCentral.deleteOne({ _id: doc._id, "deletion.id": centralDeletionId })
    await recordAudit({ userId: actorId, entidade: AGENTIC_AUDIT_CENTRAL, entidadeId: id, acao: AcaoAuditoria.EXCLUIR, antes: { produto: doc.projectName }, depois: { canalMemoriasArquivado: archived } })
    await publishAgentic({ centralId: id })
}

export async function saveCentralTest(id: string, result: { ok: boolean; message: string }): Promise<void> {
    await AgenticCentral.updateOne({ _id: id }, { $set: { lastTest: { at: new Date(), ...result } } })
    await publishAgentic({ centralId: id })
}

