import type { EpicEnvironmentStatus, EpicSyncStatus, IEpicEnvironment } from "@/lib/db/models/EpicBranches"
import type { EpicEnvironmentDto } from "./types"

/** Regras puras da sincronização e do ambiente de teste do épico (OPE-290). */

export const BRANCHES_ERROR = {
    changed: "EPIC_BRANCHES_CHANGED",
    blocked: "EPIC_BRANCHES_BLOCKED",
    busy: "EPIC_BRANCHES_BUSY",
    notFound: "EPIC_BRANCHES_NOT_FOUND",
    uncertain: "EPIC_SYNC_UNCERTAIN",
    squashed: "EPIC_SYNC_SQUASHED",
    conflict: "EPIC_SYNC_CONFLICT",
    confirm: "EPIC_ENVIRONMENT_CONFIRM",
} as const

/** Evento Pusher (`private-app`) do ambiente de teste. Payload: `{ epicId, environmentId, status }`. */
export const EPIC_ENVIRONMENT_UPDATED_EVENT = "epic-environment-updated"

/** Telemetria de teste recebida, recusada ou desligada (OPE-293). Payload: `{ epicId, environmentId }`. */
export const EPIC_TELEMETRY_UPDATED_EVENT = "epic-telemetry-updated"

export const SYNC_STATUS_LABELS: Record<EpicSyncStatus, string> = {
    running: "Sincronizando",
    pull_open: "Aguardando o PR",
    done: "Sincronizada",
    failed: "Falhou",
    cancelled: "Cancelada",
}

export const ENVIRONMENT_STATUS_LABELS: Record<EpicEnvironmentStatus, string> = {
    idle: "Não publicado",
    queued: "Na fila",
    preparing: "Preparando",
    checking: "Verificando o isolamento",
    building: "Construindo",
    starting: "Testando a resposta",
    running: "No ar",
    failed: "Falhou",
    stopping: "Encerrando",
    stopped: "Encerrado",
}

/** Etapas em que uma tentativa está em curso, na ordem em que acontecem. */
export const ENVIRONMENT_STEPS = ["queued", "preparing", "checking", "building", "starting"] as const satisfies readonly EpicEnvironmentStatus[]
export const BUSY_ENVIRONMENT: readonly EpicEnvironmentStatus[] = [...ENVIRONMENT_STEPS, "stopping"]
export const isEnvironmentBusy = (status: EpicEnvironmentStatus): boolean => BUSY_ENVIRONMENT.includes(status)
/** Filtro dos ambientes que ocupam o servidor. A publicação na fila ainda não tem porta, mas já vai criar containers. */
export const OCCUPIED_ENVIRONMENT = { $or: [{ port: { $ne: null } }, { status: { $in: [...BUSY_ENVIRONMENT] } }] }

export const syncKey = (repo: string, branch: string) => `${repo.toLowerCase()}#${branch}`

/** Sem código de tarefa: a branch auxiliar e o PR não podem virar prova de entrega de uma filha. */
export const syncHelperBranch = (sourceSha: string, syncId: string) => `epic-sync/${sourceSha.slice(0, 12)}-${syncId.slice(-8)}`
/** Onde o merge é montado antes de a branch do épico avançar. */
export const syncMergeBranch = (syncId: string) => `epic-merge/${syncId.slice(-12)}`
export const syncPullTitle = (finalBranch: string) => `Sincronizar com ${finalBranch}`
export const syncMergeMessage = (finalBranch: string, sourceSha: string) => `Sincroniza com ${finalBranch} (${sourceSha.slice(0, 7)})`

/** O projeto entra no nome: dois projetos do épico podem usar o mesmo repositório. */
export const environmentKey = (epicCode: string, projectId: string) => `${epicCode.toLowerCase()}-${projectId.slice(-6).toLowerCase()}`
export const environmentBranch = (epicCode: string, projectId: string) => `epic-env/${environmentKey(epicCode, projectId)}`

/** A versão exibida continua sendo a publicada; isto só diz que há uma mais nova. */
export const isOutdated = (env: Pick<IEpicEnvironment, "published" | "latestSha">): boolean => Boolean(env.published && env.latestSha && env.published.sha !== env.latestSha)

export const environmentUrl = (env: Pick<IEpicEnvironment, "port" | "previewHost">): string | null => (env.port && env.previewHost ? `http://${env.previewHost}:${env.port}` : null)

/** O que a pessoa vê ao decidir encerrar: a versão no ar e a tentativa em curso. Muda quando qualquer uma delas muda. */
export const environmentRevision = (env: Pick<IEpicEnvironment, "published" | "offline" | "attempt">) => [env.published?.publicationId ?? "", env.offline ? "offline" : "", env.attempt ?? ""].join(":")

/** O que o encerramento derruba, em texto: a versão no ar e a que está sendo publicada. */
export function stopTargets({ published, target, status }: Pick<EpicEnvironmentDto, "published" | "target" | "status">, formatDate: (iso: string) => string): string[] {
    const items = published ? [`No ar: ${published.sha.slice(0, 7)}, publicado em ${formatDate(published.at)}`] : ["Nenhuma versão no ar"]
    return target && isEnvironmentBusy(status) && status !== "stopping" ? [...items, `Em publicação: ${target.sha.slice(0, 7)}`] : items
}

/**
 * O que sobra de uma tentativa que falhou. Antes da troca do container a versão publicada continua no ar; depois dela, a
 * antiga já saiu e não há versão respondendo.
 */
export function failedAttempt(env: Pick<IEpicEnvironment, "published" | "offline">, swapped: boolean): { status: EpicEnvironmentStatus; offline: boolean } {
    if (swapped) return { status: "failed", offline: true }
    return { status: env.published && !env.offline ? "running" : "failed", offline: env.offline }
}
