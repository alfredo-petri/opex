import { DomainError } from "@/lib/api/route"
import { loggerFor } from "@/lib/logger"
import { telemetry } from "@/lib/telemetry/server"
import { EpicEnvironment, type IEpicEnvironment } from "@/lib/db/models/EpicBranches"
import { buildExitLine, terminalBuildFailure } from "@/features/agentic/build-log"
import { appendBuildOutput, beginBuildSection, restartBuildSection, resumeBuild, setBuildRun, settleBuild, startBuild } from "@/features/agentic/server/build-logs"
import { holdBuildJob, releaseBuildJob } from "@/features/agentic/server/build-job-cleanup"
import { runExclusiveBuild } from "@/features/agentic/server/build-queue"
import { createRunFollower } from "@/features/agentic/server/github-run-follow"
import { allocateEnvironmentPort, waitForPreview } from "@/features/agentic/server/ports"
import { previewJobExists, runPreviewBuild } from "@/features/agentic/server/preview-build"
import { remotePreviewTimeoutMinutes, remoteReservation } from "@/features/agentic/server/remote-preview"
import { shellQuote } from "@/features/agentic/preview-backup"
import { runEnvHost } from "@/features/environments/server/settings"
import { BRANCHES_ERROR, ENVIRONMENT_STEPS, failedAttempt } from "../../branches/rules"
import { loadEpic } from "../children"
import { branchHead, containsCommit, deleteBranch, isNotFound } from "../integration/github"
import { containersCreatedCommand, containersSwapped, fetchBranchCommand, localBuildCommand, prepareWorktreeCommand, remoteBuildCommand, type EnvironmentPlan } from "./commands"
import { hostContext, inspectIsolation, planOf, type HostContext } from "./host"
import { buildJobId, conduct, lease, NO_LEASE, publishEnvironmentUpdated, remoteStateDir } from "./state"

/**
 * Condução de uma tentativa (OPE-290): preparação → isolamento → build → troca → teste de saúde. Cada etapa é gravada antes
 * de começar, e só enquanto a tentativa ainda é a do ambiente. Reiniciar o app retoma o mesmo job do build.
 */

const log = loggerFor("epics-branches")

/** A tentativa deixou de ser a do ambiente (encerrado ou retomado por outro processo): nada mais é gravado por ela. */
class LostAttempt extends Error {}

const fail = (message: string): never => {
    throw new DomainError(409, message, BRANCHES_ERROR.blocked)
}

interface Attempt {
    id: string
    attempt: string
    env: IEpicEnvironment
    context: HostContext
    plan: EnvironmentPlan
    signal: AbortSignal
}

async function advance({ id, attempt, signal }: Pick<Attempt, "id" | "attempt" | "signal">, fields: Partial<IEpicEnvironment>): Promise<void> {
    if (signal.aborted) throw new LostAttempt()
    const saved = await EpicEnvironment.updateOne({ _id: id, attempt, status: { $in: [...ENVIRONMENT_STEPS] } }, { $set: { ...fields, ...("holder" in fields ? {} : lease()) } })
    if (!saved.matchedCount) throw new LostAttempt()
    const env = await EpicEnvironment.findById(id).lean()
    if (env) await publishEnvironmentUpdated(env)
}

async function prepare(run: Attempt): Promise<void> {
    const { env, plan, context } = run
    const { sha, branch } = env.target!
    await advance(run, { status: "preparing", directory: plan.directory, worktreePath: plan.worktreePath, helperBranch: plan.helperBranch, composeProject: plan.composeProject, composeFile: plan.composeFile, previewHost: plan.previewHost, port: plan.port })
    const prepared = await runEnvHost(`${fetchBranchCommand(plan.directory, branch, sha)} && ${prepareWorktreeCommand(plan, sha)}`, 180_000)
    if (prepared.exitCode !== 0) fail("O servidor não conseguiu preparar a pasta do ambiente com o commit escolhido.")
    await advance(run, { status: "checking" })
    const report = await inspectIsolation(env, plan, context, null)
    if (report.blockers.length) fail(report.blockers.join(" "))
    const added = report.shared.filter((name) => !env.warnings.includes(name))
    if (added.length) fail(`Apareceram serviços iguais aos da produção que não estavam na revisão: ${added.join(", ")}. Revise e confirme de novo.`)
}

/** Reserva o script da prévia nesta tentativa. A branch auxiliar é só do Opex: a que não avança em linha reta sai antes. */
async function reserveRemote({ attempt, env, plan, context }: Attempt): Promise<{ command: string; run: string }> {
    const { sha } = env.target!
    const { environment } = context.config
    const dir = remoteStateDir(context.config, plan.worktreePath)
    const head = await branchHead(env.repo, plan.helperBranch).catch((error: unknown) => (isNotFound(error) ? null : Promise.reject(error)))
    if (head && head !== sha && !(await containsCommit(env.repo, head, sha))) await deleteBranch(env.repo, plan.helperBranch)
    // O banco de teste não é do Opex: não há dump a exigir.
    const { statePath, command } = remoteReservation({ ...environment, composeFile: plan.composeFile }, { attempt, repo: env.repo, port: plan.port, range: context.ports, dir, backupPath: `${dir}/none`, dumpRequired: false, branch: plan.helperBranch, worktreePath: plan.worktreePath, composeProject: plan.composeProject })
    const reserved = await runEnvHost(command, 150_000)
    if (reserved.exitCode !== 0) fail("Não foi possível reservar a publicação no servidor.")
    return remoteBuildCommand(plan, statePath, attempt)
}

async function build(run: Attempt, resumed: boolean): Promise<void> {
    const { id, attempt, env, plan, context, signal } = run
    const { environment } = context.config
    const remote = env.method === "github"
    const jobId = buildJobId(attempt)
    const minutes = remote ? remotePreviewTimeoutMinutes(environment.buildTimeoutMinutes) : environment.buildTimeoutMinutes
    const statePath = `${remoteStateDir(context.config, plan.worktreePath)}/remote-preview-${attempt}.json`
    await advance(run, { status: "building" })
    const follow = resumed && (await previewJobExists(jobId)) === true
    const commands = !remote ? localBuildCommand(plan) : resumed ? remoteBuildCommand(plan, statePath, attempt) : await reserveRemote(run)
    if (resumed) {
        await resumeBuild(id)
        restartBuildSection(id)
    } else {
        await startBuild(id, { port: plan.port, local: false, method: env.method })
        beginBuildSection(id, commands.command)
    }
    const write = (text: string) => appendBuildOutput(id, text)
    const follower = remote ? createRunFollower({ repo: env.repo, signal, write, onRun: (ref) => setBuildRun(id, ref) }) : null
    try {
        const result = await runPreviewBuild({
            run: commands.run,
            jobId,
            // O script tem o próprio prazo e precisa de folga para baixar a imagem e testar a resposta.
            timeoutMs: (minutes + (remote ? 25 : 0)) * 60_000,
            signal,
            onOutput: (chunk) => (follower ? follower.output(chunk) : write(chunk)),
            follow,
            maybeStarted: resumed,
            beforeStart: () => advance(run, { buildSent: true }),
        })
        await follower?.finish()
        if (signal.aborted) throw new LostAttempt()
        write(buildExitLine(result.exitCode))
        if (result.outcomeUnknown) fail("O servidor parou de responder durante o build, e o fim dele é desconhecido. Confira o log e publique de novo.")
        if (result.exitCode !== 0) fail((result.exitCode !== null && terminalBuildFailure(result.exitCode, minutes)) || "A publicação falhou. O log do build mostra o motivo.")
    } catch (error) {
        follower?.abort()
        throw error
    }
}

const aborted = (signal: AbortSignal) => new Promise<never>((_, reject) => (signal.aborted ? reject(new LostAttempt()) : signal.addEventListener("abort", () => reject(new LostAttempt()), { once: true })))

/** O container trocou? Sem resposta do servidor, não dá para afirmar que a versão antiga segue no ar. */
async function swapped(plan: EnvironmentPlan, since: Date): Promise<boolean> {
    const read = await runEnvHost(containersCreatedCommand(plan.composeProject), 30_000, { quiet: true, retryOnLost: true }).catch(() => null)
    return read?.exitCode !== 0 || containersSwapped(read.output, since)
}

const messageOf = (error: unknown) => (error instanceof DomainError ? error.message : "Falha inesperada ao publicar. Tente de novo.")

/** Fecha a tentativa com o que sobrou no ar. */
async function settleFailure(id: string, attempt: string, signal: AbortSignal, error: unknown, plan: EnvironmentPlan | null): Promise<void> {
    const env = await EpicEnvironment.findOne({ _id: id, attempt }).lean()
    if (!env) return
    const gone = env.buildSent && plan ? await swapped(plan, new Date(env.target!.at)) : false
    const state = failedAttempt(env, gone)
    const kept = state.status === "running" ? " A versão anterior continua no ar." : ""
    await advance({ id, attempt, signal }, { ...state, target: null, message: `${messageOf(error)}${kept}`, ...NO_LEASE })
}

async function releaseJob(id: string, attempt: string, context: HostContext, plan: EnvironmentPlan, remote: boolean): Promise<void> {
    await releaseBuildJob(id, buildJobId(attempt))
    // A imagem baixada do GitHub passa de 100 MB e não serve a outra tentativa.
    if (remote) await runEnvHost(`rm -rf ${shellQuote(`${remoteStateDir(context.config, plan.worktreePath)}/artifact-${attempt}-`)}*`, 30_000, { quiet: true }).catch(() => undefined)
}

async function drive(id: string, attempt: string, signal: AbortSignal): Promise<void> {
    const env = await EpicEnvironment.findOne({ _id: id, attempt, status: { $in: [...ENVIRONMENT_STEPS] } }).lean()
    if (!env?.target) return
    const { target } = env
    const resumed = env.buildSent
    let plan: EnvironmentPlan | null = null
    let context: HostContext | null = null
    let interaction: ReturnType<typeof telemetry.start> | null = null

    const steps = async () => {
        interaction = telemetry.start("epics.environment.publish")
        const run: Attempt = { id, attempt, env, context: context!, plan: plan!, signal }
        if (!resumed) await prepare(run)
        await build(run, resumed)
        await advance(run, { status: "starting" })
        const url = `http://${plan!.previewHost}:${plan!.port}`
        if (!(await Promise.race([waitForPreview(`${url}${context!.config.environment.healthPath || "/"}`), aborted(signal)]))) fail(`A versão nova subiu, mas ${url} não respondeu.`)
        const latest = await branchHead(env.repo, target.branch).catch(() => target.sha)
        await holdBuildJob(id, buildJobId(attempt))
        await advance(run, { status: "running", published: target, target: null, offline: false, message: null, latestSha: latest, latestAt: new Date(), ...NO_LEASE })
        interaction.ok()
        await settleBuild(id, "succeeded")
    }

    try {
        const { root } = await loadEpic(env.epicId)
        context = await hostContext(env.projectId)
        const port = await allocateEnvironmentPort(id, context.config.environment.previewHost, context.ports)
        plan = planOf(context, root.code, env.projectId, port, env)
        if (env.method === "github") await steps()
        else await runExclusiveBuild(steps, { signal })
    } catch (error) {
        const started = interaction as ReturnType<typeof telemetry.start> | null
        if (error instanceof LostAttempt || signal.aborted) {
            started?.cancel()
            await settleBuild(id, "interrupted", "Publicação interrompida")
            return
        }
        started?.error(error)
        log.warn({ reason: error instanceof Error ? error.name : "unknown", epicId: env.epicId, environmentId: id }, "[epics] Publicação do ambiente de teste falhou")
        await holdBuildJob(id, buildJobId(attempt))
        await settleBuild(id, "failed", messageOf(error))
        await settleFailure(id, attempt, signal, error, plan).catch((failure: unknown) => (failure instanceof LostAttempt ? undefined : Promise.reject(failure)))
    }
    if (context && plan) await releaseJob(id, attempt, context, plan, env.method === "github")
}

export const conductAttempt = (id: string, attempt: string): Promise<void> => conduct(id, (signal) => drive(id, attempt, signal))
