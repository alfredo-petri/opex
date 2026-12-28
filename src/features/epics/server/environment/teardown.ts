import { runAfterResponse } from "@/lib/after-response"
import { DomainError } from "@/lib/api/route"
import { AcaoAuditoria, recordAudit } from "@/lib/db"
import { loggerFor } from "@/lib/logger"
import { telemetry } from "@/lib/telemetry/server"
import { EpicEnvironment, type IEpicEnvironment } from "@/lib/db/models/EpicBranches"
import { shellQuote } from "@/features/agentic/preview-backup"
import { settleBuild } from "@/features/agentic/server/build-logs"
import { releasePreviewBuild } from "@/features/agentic/server/preview-build"
import { dropReservationCommand } from "@/features/agentic/server/remote-preview"
import { runEnvHost } from "@/features/environments/server/settings"
import { EPIC_AUDIT_ENTITY } from "../../constants"
import { BRANCHES_ERROR } from "../../branches/rules"
import { assertIsolationSupported } from "../integration/compatibility"
import { branchHead, deleteBranch, isNotFound } from "../integration/github"
import { teardownCommands } from "./commands"
import { hostContext } from "./host"
import { activeOperations, buildJobId, conduct, lease, NO_LEASE, publishEnvironmentUpdated, remoteStateDir } from "./state"

/** Encerramento do ambiente de teste do épico (OPE-290). A porta só fica livre depois de nada mais usá-la no servidor. */

const log = loggerFor("epics-branches")

const failWith = (message: string): never => {
    throw new DomainError(502, message, BRANCHES_ERROR.blocked)
}

/** Impede que a publicação em curso ainda suba containers: invalida a reserva do script e encerra o job. */
async function cancelAttempt(env: IEpicEnvironment, stateDir: string): Promise<void> {
    if (!env.attempt) return
    if (env.method === "github") {
        const dropped = await runEnvHost(dropReservationCommand(`${stateDir}/remote-preview-${env.attempt}.json`), 150_000)
        if (dropped.exitCode !== 0) failWith("O servidor não confirmou o cancelamento da publicação.")
    }
    if (env.buildSent && !(await releasePreviewBuild(buildJobId(env.attempt)))) failWith("O servidor não confirmou o fim do build em andamento.")
}

async function teardown(id: string): Promise<void> {
    const env = await EpicEnvironment.findOne({ _id: id, status: "stopping" }).lean()
    if (!env) return
    let removed = false
    try {
        if (env.worktreePath && env.composeProject && env.directory && env.helperBranch) {
            const { config } = await hostContext(env.projectId)
            const stateDir = remoteStateDir(config, env.worktreePath)
            await cancelAttempt(env, stateDir)
            const commands = teardownCommands({ composeProject: env.composeProject, directory: env.directory, worktreePath: env.worktreePath, helperBranch: env.helperBranch, removeVolumes: env.removeVolumes })
            for (const command of [...commands, `rm -rf ${shellQuote(stateDir)}`]) {
                const result = await runEnvHost(command, 180_000)
                if (result.exitCode !== 0) failWith(removed ? "Os containers saíram, mas a limpeza no servidor não terminou." : "O servidor não confirmou a parada dos containers.")
                // O segundo comando confere que nenhum container sobrou.
                if (command === commands[1]) removed = true
            }
            const head = await branchHead(env.repo, env.helperBranch).catch((error: unknown) => (isNotFound(error) ? null : Promise.reject(error)))
            if (head) await deleteBranch(env.repo, env.helperBranch)
        }
        await settleBuild(id, "interrupted", "Ambiente encerrado")
    } catch (error) {
        log.warn({ reason: error instanceof Error ? error.name : "unknown", epicId: env.epicId, environmentId: id }, "[epics] Encerramento do ambiente de teste não concluído")
        const message = `${error instanceof DomainError ? error.message : "O encerramento falhou."} Encerre de novo para terminar.`
        await EpicEnvironment.updateOne({ _id: id, status: "stopping" }, { $set: { status: "failed", offline: env.offline || removed, target: null, message, ...NO_LEASE } })
        await publishEnvironmentUpdated({ ...env, status: "failed" })
        throw error
    }
    await EpicEnvironment.updateOne(
        { _id: id, status: "stopping" },
        { $set: { status: "stopped", attempt: null, target: null, published: null, offline: false, port: null, worktreePath: null, directory: null, helperBranch: null, composeProject: null, buildSent: false, removeVolumes: false, warnings: [], latestSha: null, latestAt: null, message: null, ...NO_LEASE } },
    )
    await publishEnvironmentUpdated({ ...env, status: "stopped" })
}

export const conductTeardown = (id: string): Promise<void> => conduct(id, () => telemetry.measure("epics.environment.stop", () => teardown(id)))

/** Vale também com o épico concluído, arquivado ou sem a branch: o ambiente não pode ficar sem dono. */
export async function stopEnvironment(epicId: string, projectId: string, options: { removeVolumes: boolean }, actorId: string): Promise<void> {
    assertIsolationSupported()
    const env = await EpicEnvironment.findOne({ epicId, projectId }).lean()
    if (!env || (["idle", "stopped"].includes(env.status) && env.port === null)) throw new DomainError(404, "Não há ambiente de teste para encerrar", BRANCHES_ERROR.notFound)
    if (env.status === "stopping") return
    const saved = await EpicEnvironment.updateOne({ _id: env._id, status: env.status, attempt: env.attempt }, { $set: { status: "stopping", removeVolumes: options.removeVolumes, message: null, ...lease() } })
    if (!saved.matchedCount) throw new DomainError(409, "O ambiente mudou neste instante. Confira e tente de novo.", BRANCHES_ERROR.changed)
    await recordAudit({ userId: actorId, entidade: EPIC_AUDIT_ENTITY, entidadeId: epicId, acao: AcaoAuditoria.ATUALIZAR, antes: { ambienteTeste: { repositorio: env.repo, commit: env.published?.sha.slice(0, 7) ?? null } }, depois: { ambienteTeste: { repositorio: env.repo, encerrado: true, volumesApagados: options.removeVolumes } } })
    await publishEnvironmentUpdated({ ...env, status: "stopping" })
    activeOperations.get(String(env._id))?.controller.abort()
    runAfterResponse("epic-environment-stop", () => conductTeardown(String(env._id)))
}
