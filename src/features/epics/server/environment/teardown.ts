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
import { detachedCancelCommand } from "@/features/local-docker/detached-commands"
import type { HostRunner } from "@/features/local-docker/server/shell"
import { EPIC_AUDIT_ENTITY } from "../../constants"
import { BRANCHES_ERROR, environmentRevision } from "../../branches/rules"
import { changeAir, RELEASE_HOLD, settlePublications } from "../../telemetry/server/credential"
import { assertIsolationSupported } from "../integration/compatibility"
import { branchHead, deleteBranch, isNotFound } from "../integration/github"
import { teardownCommands } from "./commands"
import { hostContext, openHost } from "./host"
import { activeOperations, buildJobId, conduct, lease, LostOperation, newHolder, NO_LEASE, ownedHost, publishEnvironmentUpdated, remoteStateDir, type Ownership } from "./state"

/** Encerramento do ambiente de teste do épico (OPE-290). A porta só fica livre depois de nada mais usá-la no servidor. */

const log = loggerFor({ module: "epics-branches" })

const failWith = (message: string): never => {
    throw new DomainError(502, message, BRANCHES_ERROR.blocked)
}

/** Impede que a publicação em curso ainda suba containers: invalida a reserva do script e encerra o job. */
async function cancelAttempt(env: IEpicEnvironment, stateDir: string, run: HostRunner): Promise<void> {
    if (!env.attempt) return
    if (env.method === "github") {
        const dropped = await run(dropReservationCommand(`${stateDir}/remote-preview-${env.attempt}.json`), 150_000)
        if (dropped.exitCode !== 0) failWith("O servidor não confirmou o cancelamento da publicação.")
    }
    if (!env.buildSent) return
    // Liberar só apaga a pasta do job: o processo dele precisa parar antes.
    const stopped = await run(detachedCancelCommand(buildJobId(env.attempt), { closeUnstarted: true }), 30_000, { quiet: true, retryOnLost: true })
    if (stopped.exitCode !== 0 || !(await releasePreviewBuild(buildJobId(env.attempt), run))) failWith("O servidor não confirmou o fim do build em andamento.")
}

async function teardown(id: string, own: Ownership): Promise<void> {
    const mine = { _id: id, status: "stopping", holder: own.holder } as const
    const env = await EpicEnvironment.findOne(mine).lean()
    if (!env) throw new LostOperation()
    let removed = false
    try {
        if (env.composeProject && env.directory && env.helperBranch) {
            const run = ownedHost((await openHost(env.destination)).run, own)
            const { config } = await hostContext(env.projectId, run)
            const stateDir = remoteStateDir(config, env.composeProject)
            await cancelAttempt(env, stateDir, run)
            const worktreePaths = [env.worktreePath, env.candidatePath, ...env.retiredPaths].filter((path): path is string => Boolean(path))
            const commands = teardownCommands({ composeProject: env.composeProject, directory: env.directory, worktreePaths, helperBranch: env.helperBranch, removeVolumes: env.removeVolumes })
            for (const command of [...commands, `rm -rf ${shellQuote(stateDir)}`]) {
                const result = await run(command, 180_000)
                if (result.exitCode !== 0) failWith(removed ? "Os containers saíram, mas a limpeza no servidor não terminou." : "O servidor não confirmou a parada dos containers.")
                // O segundo comando confere que nenhum container sobrou.
                if (command === commands[1]) removed = true
            }
            const head = await branchHead(env.repo, env.helperBranch).catch((error: unknown) => (isNotFound(error) ? null : Promise.reject(error)))
            if (head) await deleteBranch(env.repo, env.helperBranch)
        }
        await own.confirm()
        await settleBuild(id, "interrupted", "Ambiente encerrado")
    } catch (error) {
        if (error instanceof LostOperation) throw error
        log.warn({ reason: error instanceof Error ? error.name : "unknown", epicId: env.epicId, environmentId: id }, "[epics] Encerramento do ambiente de teste não concluído")
        const message = `${error instanceof DomainError ? error.message : "O encerramento falhou."} Encerre de novo para terminar.`
        await EpicEnvironment.updateOne(mine, { $set: { status: "failed", offline: env.offline || removed, target: null, message, ...NO_LEASE } })
        await publishEnvironmentUpdated({ ...env, status: "failed" })
        throw error
    }
    // Antes de apagar o vínculo: o encerramento retomado depois de uma queda ainda não marcou as publicações.
    await settlePublications(id)
    await EpicEnvironment.updateOne(
        mine,
        { $set: { status: "stopped", attempt: null, target: null, published: null, offline: false, port: null, worktreePath: null, candidatePath: null, retiredPaths: [], destination: null, directory: null, helperBranch: null, composeProject: null, buildSent: false, removeVolumes: false, warnings: [], latestSha: null, latestAt: null, message: null, ...NO_LEASE } },
    )
    await publishEnvironmentUpdated({ ...env, status: "stopped" })
}

export const conductTeardown = (id: string, holder: string): Promise<void> =>
    conduct(id, holder, async (own) => {
        const interaction = telemetry.start("epics.environment.stop")
        try {
            await teardown(id, own)
            interaction.ok()
        } catch (error) {
            // Outro processo assumiu: o resultado é contado por ele.
            if (error instanceof LostOperation) return interaction.cancel()
            interaction.error(error)
            throw error
        }
    })

/** Vale também com o épico concluído, arquivado ou sem a branch: o ambiente não pode ficar sem dono. */
export async function stopEnvironment(epicId: string, projectId: string, options: { removeVolumes: boolean; revision: string }, actorId: string): Promise<void> {
    assertIsolationSupported()
    const env = await EpicEnvironment.findOne({ epicId, projectId }).lean()
    if (!env || (["idle", "stopped"].includes(env.status) && env.port === null)) throw new DomainError(404, "Não há ambiente de teste para encerrar", BRANCHES_ERROR.notFound)
    if (env.status === "stopping") return
    const changed = () => new DomainError(409, "O ambiente mudou depois que você abriu o encerramento. Confira a versão e confirme de novo.", BRANCHES_ERROR.changed)
    if (environmentRevision(env) !== options.revision) throw changed()
    const holder = newHolder()
    const saved = await changeAir(String(env._id), async (held) => {
        const stopping = { status: "stopping", airChangedAt: new Date(), removeVolumes: options.removeVolumes, message: null, ...lease(holder), ...RELEASE_HOLD }
        return (await EpicEnvironment.updateOne({ ...held, status: env.status, attempt: env.attempt }, { $set: stopping })).matchedCount > 0
    })
    if (!saved) throw changed()
    await recordAudit({ userId: actorId, entidade: EPIC_AUDIT_ENTITY, entidadeId: epicId, acao: AcaoAuditoria.ATUALIZAR, antes: { ambienteTeste: { repositorio: env.repo, commit: env.published?.sha.slice(0, 7) ?? null } }, depois: { ambienteTeste: { repositorio: env.repo, encerrado: true, volumesApagados: options.removeVolumes } } })
    await publishEnvironmentUpdated({ ...env, status: "stopping" })
    // O ambiente em encerramento não recebe mais nada, mesmo se a parada no servidor falhar depois.
    await settlePublications(String(env._id))
    activeOperations.get(String(env._id))?.controller.abort()
    runAfterResponse("epic-environment-stop", () => conductTeardown(String(env._id), holder))
}
