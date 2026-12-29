import { DomainError } from "@/lib/api/route"
import { loggerFor } from "@/lib/logger"
import { telemetry } from "@/lib/telemetry/server"
import { EpicEnvironment, type IEpicEnvironment, type IEpicEnvironmentVersion } from "@/lib/db/models/EpicBranches"
import { EpicTestPublication } from "@/lib/db/models/EpicTelemetry"
import { buildExitLine, terminalBuildFailure } from "@/features/agentic/build-log"
import { appendBuildOutput, beginBuildSection, restartBuildSection, resumeBuild, setBuildRun, settleBuild, startBuild } from "@/features/agentic/server/build-logs"
import { holdBuildJob, releaseBuildJob } from "@/features/agentic/server/build-job-cleanup"
import { runExclusiveBuild } from "@/features/agentic/server/build-queue"
import { createRunFollower } from "@/features/agentic/server/github-run-follow"
import { allocateEnvironmentPort, waitForPreview } from "@/features/agentic/server/ports"
import { previewJobExists, runPreviewBuild } from "@/features/agentic/server/preview-build"
import { remotePreviewTimeoutMinutes, remoteReservation } from "@/features/agentic/server/remote-preview"
import { shellQuote } from "@/features/agentic/preview-backup"
import type { HostRunner } from "@/features/local-docker/server/shell"
import { BRANCHES_ERROR, ENVIRONMENT_STEPS, failedAttempt } from "../../branches/rules"
import { changeAir, issueCredential, RELEASE_HOLD, settlePublications } from "../../telemetry/server/credential"
import { loadEpic } from "../children"
import { branchHead, containsCommit, deleteBranch, isNotFound } from "../integration/github"
import { containersCreatedCommand, containersSwapped, dropEnvCopiesCommand, fetchBranchCommand, localBuildCommand, prepareWorktreeCommand, remoteBuildCommand, retireWorktreeCommand, type EnvironmentPlan } from "./commands"
import { hostContext, inspectIsolation, openHost, planOf, withholdTelemetry, type HostContext, type OpexHost } from "./host"
import { TELEMETRY_EXPOSED } from "./review"
import { buildJobId, conduct, lease, LostOperation, NO_LEASE, ownedHost, publishEnvironmentUpdated, remoteStateDir, type Ownership } from "./state"

/**
 * Condução de uma tentativa (OPE-290): preparação → isolamento → build → troca → teste de saúde. Cada etapa é gravada antes
 * de começar, e só enquanto a posse é de quem conduz. A versão nova é preparada numa pasta própria: até os containers trocarem,
 * nada da versão no ar muda. Reiniciar o app retoma o mesmo job do build.
 */

const log = loggerFor({ module: "epics-branches" })

/** Condição de quem conduz a tentativa: encerrada ou assumida por outro, nada mais é gravado. */
const ownedBy = (attempt: string, own: Ownership) => ({ attempt, holder: own.holder, status: { $in: [...ENVIRONMENT_STEPS] } })

const fail = (message: string): never => {
    throw new DomainError(409, message, BRANCHES_ERROR.blocked)
}

interface Attempt {
    id: string
    attempt: string
    env: IEpicEnvironment
    context: HostContext
    plan: EnvironmentPlan
    own: Ownership
    host: OpexHost
    /** O executor de `host`, com a posse conferida antes de cada comando. */
    run: HostRunner
}

type Conducted = Pick<Attempt, "id" | "attempt" | "own">

async function save({ id, attempt, own }: Conducted, fields: Partial<IEpicEnvironment>, held: object = {}): Promise<boolean> {
    if (own.signal.aborted) throw new LostOperation()
    const saved = await EpicEnvironment.updateOne({ ...ownedBy(attempt, own), _id: id, ...held }, { $set: { ...fields, ...("holder" in fields ? {} : lease(own.holder)) } })
    return saved.matchedCount > 0
}

/** `leavesAir`: a versão no ar sai nesta gravação, e a telemetria dela para junto. */
async function advance(run: Conducted, fields: Partial<IEpicEnvironment>, leavesAir = false): Promise<void> {
    const { id } = run
    const saved = leavesAir ? await changeAir(id, (held) => save(run, { ...fields, ...RELEASE_HOLD }, held)) : await save(run, fields)
    if (!saved) throw new LostOperation()
    const env = await EpicEnvironment.findById(id).lean()
    if (env) await publishEnvironmentUpdated(env)
}

/** Prepara a pasta e devolve a versão com a publicação de telemetria dela, se estiver ligada. */
async function prepare(run: Attempt): Promise<IEpicEnvironmentVersion> {
    const { env, plan, context, host } = run
    const { sha, branch } = env.target!
    // Uma queda pode ter deixado a versão no ar sem a marcação dela, e a troca apagaria os horários.
    await settlePublications(run.id)
    await advance(run, { status: "preparing", destination: host.destination, directory: plan.directory, candidatePath: plan.worktreePath, helperBranch: plan.helperBranch, composeProject: plan.composeProject, composeFile: plan.composeFile, previewHost: plan.previewHost, port: plan.port })
    const others = [...(env.worktreePath ? [env.worktreePath] : []), ...env.retiredPaths]
    const prepared = await run.run(`${fetchBranchCommand(plan.directory, branch, sha)} && ${prepareWorktreeCommand(plan, sha, others)}`, 180_000)
    if (prepared.exitCode !== 0) fail("O servidor não conseguiu preparar a pasta do ambiente com o commit escolhido.")
    // A credencial nasce com a tentativa e só passa a valer quando esta versão for a publicada.
    const telemetry = env.telemetry ? await issueCredential(env, run.attempt, env.target!) : null
    const target = { ...env.target!, telemetry: telemetry?.id ?? null }
    await advance(run, { status: "checking", target })
    if (telemetry) await settlePublications(run.id)
    const report = await inspectIsolation(env, plan, context, null, run.run, telemetry?.variables)
    if (report.blockers.length) fail(report.blockers.join(" "))
    const added = report.shared.filter((name) => !env.warnings.includes(name))
    if (added.length) fail(`Apareceram serviços iguais aos da produção que não estavam na revisão: ${added.join(", ")}. Revise e confirme de novo.`)
    if (telemetry && report.telemetry?.exposed) fail(TELEMETRY_EXPOSED)
    if (telemetry && !report.telemetry?.delivered) await EpicTestPublication.updateOne({ _id: telemetry.id }, { $set: { delivered: false } })
    // Na publicação pelo GitHub, a imagem é feita lá, a partir do commit.
    if (telemetry && env.method === "local") await withholdTelemetry(env, plan, context, run.attempt, run.run)
    return target
}

/** Reserva o script da prévia nesta tentativa. A branch auxiliar é só do Opex: a que não avança em linha reta sai antes. */
async function reserveRemote({ attempt, env, plan, context, run }: Attempt): Promise<{ command: string; run: string }> {
    const { sha } = env.target!
    const { environment } = context.config
    const dir = remoteStateDir(context.config, plan.composeProject)
    const head = await branchHead(env.repo, plan.helperBranch).catch((error: unknown) => (isNotFound(error) ? null : Promise.reject(error)))
    if (head && head !== sha && !(await containsCommit(env.repo, head, sha))) await deleteBranch(env.repo, plan.helperBranch)
    // O banco de teste não é do Opex: não há dump a exigir.
    const { statePath, command } = remoteReservation({ ...environment, composeFile: plan.composeFile }, { attempt, repo: env.repo, port: plan.port, range: context.ports, dir, backupPath: `${dir}/none`, dumpRequired: false, branch: plan.helperBranch, worktreePath: plan.worktreePath, composeProject: plan.composeProject })
    const reserved = await run(command, 150_000)
    if (reserved.exitCode !== 0) fail("Não foi possível reservar a publicação no servidor.")
    return remoteBuildCommand(plan, statePath, attempt)
}

async function build(run: Attempt, resumed: boolean, target: IEpicEnvironmentVersion): Promise<void> {
    const { id, attempt, env, plan, context, own } = run
    const { signal } = own
    const { environment } = context.config
    const remote = env.method === "github"
    const jobId = buildJobId(attempt)
    const minutes = remote ? remotePreviewTimeoutMinutes(environment.buildTimeoutMinutes) : environment.buildTimeoutMinutes
    const statePath = `${remoteStateDir(context.config, plan.composeProject)}/remote-preview-${attempt}.json`
    await advance(run, { status: "building" })
    const follow = resumed && (await previewJobExists(jobId, run.run)) === true
    const withheld = target.telemetry ? { secretDir: remoteStateDir(context.config, plan.composeProject), attempt } : null
    const commands = !remote ? localBuildCommand(plan, withheld) : resumed ? remoteBuildCommand(plan, statePath, attempt) : await reserveRemote(run)
    if (resumed) {
        await resumeBuild(id)
        restartBuildSection(id)
    } else {
        await startBuild(id, { port: plan.port, local: false, method: env.method })
        beginBuildSection(id, commands.command)
    }
    // O log passa a ser de quem assumiu.
    const write = (text: string) => void (signal.aborted || appendBuildOutput(id, text))
    const follower = remote ? createRunFollower({ repo: env.repo, signal, write, onRun: (ref) => setBuildRun(id, ref) }) : null
    try {
        const job = runPreviewBuild(
            {
                run: commands.run,
                jobId,
                // O script tem o próprio prazo e precisa de folga para baixar a imagem e testar a resposta.
                timeoutMs: (minutes + (remote ? 25 : 0)) * 60_000,
                // Perder a posse só larga o acompanhamento: cancelar mataria o job que quem assumiu está seguindo. Quem encerra o ambiente cancela o job.
                signal: new AbortController().signal,
                onOutput: (chunk) => (signal.aborted ? undefined : follower ? follower.output(chunk) : write(chunk)),
                follow,
                maybeStarted: resumed,
                beforeStart: () => advance(run, { buildSent: true }),
            },
            run.run,
        )
        const result = await Promise.race([job, aborted(signal)])
        await follower?.finish()
        await own.confirm()
        write(buildExitLine(result.exitCode))
        if (result.outcomeUnknown) fail("O servidor parou de responder durante o build, e o fim dele é desconhecido. Confira o log e publique de novo.")
        if (result.exitCode !== 0) fail((result.exitCode !== null && terminalBuildFailure(result.exitCode, minutes)) || "A publicação falhou. O log do build mostra o motivo.")
    } catch (error) {
        follower?.abort()
        throw error
    }
}

const aborted = (signal: AbortSignal) => new Promise<never>((_, reject) => (signal.aborted ? reject(new LostOperation()) : signal.addEventListener("abort", () => reject(new LostOperation()), { once: true })))

/** O container trocou? Sem resposta do servidor, não dá para afirmar que a versão antiga segue no ar. */
async function swapped(plan: EnvironmentPlan, since: Date, run: HostRunner): Promise<boolean> {
    const read = await run(containersCreatedCommand(plan.composeProject), 30_000, { quiet: true, retryOnLost: true }).catch(() => null)
    return read?.exitCode !== 0 || containersSwapped(read.output, since)
}

const messageOf = (error: unknown) => (error instanceof DomainError ? error.message : "Falha inesperada ao publicar. Tente de novo.")

/** Fecha a tentativa com o que sobrou no ar. A pasta que ficou sem uso sai depois. */
async function settleFailure(id: string, attempt: string, own: Ownership, error: unknown, ready: Pick<Attempt, "plan" | "host"> | null): Promise<void> {
    const env = await EpicEnvironment.findOne({ _id: id, attempt }).lean()
    if (!env) return
    // Sem falar com o servidor, também não dá para afirmar que os containers não trocaram.
    const gone = env.buildSent && (!ready || (await swapped(ready.plan, new Date(env.target!.at), ready.host.run)))
    const state = failedAttempt(env, gone)
    const kept = state.status === "running" ? " A versão anterior continua no ar." : ""
    await advance({ id, attempt, own }, { ...state, target: null, message: `${messageOf(error)}${kept}`, ...(gone ? { airChangedAt: new Date() } : {}), ...(env.candidatePath ? movePaths(env, gone) : {}), ...NO_LEASE }, gone)
    await settlePublications(id)
}

/** Pastas depois da tentativa: a nova passa a ser a do ambiente só se os containers trocaram. */
function movePaths(env: Pick<IEpicEnvironment, "worktreePath" | "candidatePath" | "retiredPaths">, swappedNow: boolean): Pick<IEpicEnvironment, "worktreePath" | "candidatePath" | "retiredPaths"> {
    const [current, retired] = swappedNow ? [env.candidatePath, env.worktreePath] : [env.worktreePath, env.candidatePath]
    return { worktreePath: current, candidatePath: null, retiredPaths: [...env.retiredPaths, ...(retired ? [retired] : [])] }
}

/** Sobras da tentativa no servidor. Nada aqui é reaproveitado por outra: não depende da posse, e o que falhar fica para a próxima. */
async function cleanUp({ id, attempt, env, plan, context, host }: Pick<Attempt, "id" | "attempt" | "env" | "plan" | "context" | "host">): Promise<void> {
    await releaseBuildJob(id, buildJobId(attempt), host.destination)
    // A imagem baixada do GitHub passa de 100 MB e não serve a outra tentativa.
    if (env.method === "github") await host.run(`rm -rf ${shellQuote(`${remoteStateDir(context.config, plan.composeProject)}/artifact-${attempt}-`)}*`, 30_000, { quiet: true }).catch(() => undefined)
    else await host.run(dropEnvCopiesCommand(remoteStateDir(context.config, plan.composeProject), attempt), 30_000, { quiet: true }).catch(() => undefined)
    const latest = await EpicEnvironment.findById(id).select({ retiredPaths: 1 }).lean()
    for (const path of latest?.retiredPaths ?? []) {
        const retired = await host.run(retireWorktreeCommand(plan, path), 60_000, { quiet: true }).catch(() => null)
        if (retired?.exitCode === 0) await EpicEnvironment.updateOne({ _id: id }, { $pull: { retiredPaths: path } })
    }
}

async function drive(id: string, attempt: string, own: Ownership): Promise<void> {
    const env = await EpicEnvironment.findOne({ ...ownedBy(attempt, own), _id: id }).lean()
    if (!env?.target) return
    let { target } = env
    const resumed = env.buildSent
    const { signal } = own
    let ready: Attempt | null = null
    let interaction: ReturnType<typeof telemetry.start> | null = null

    const steps = async () => {
        interaction = telemetry.start("epics.environment.publish")
        const run = ready!
        const { plan, context, host } = run
        if (!resumed) target = await prepare(run)
        await build(run, resumed, target!)
        await advance(run, { status: "starting" })
        const url = `http://${plan.previewHost}:${plan.port}`
        if (!(await Promise.race([waitForPreview(`${url}${context.config.environment.healthPath || "/"}`), aborted(signal)]))) fail(`A versão nova subiu, mas ${url} não respondeu.`)
        const latest = await branchHead(env.repo, run.env.target!.branch).catch(() => run.env.target!.sha)
        await own.confirm()
        await holdBuildJob(id, buildJobId(attempt), host.destination)
        // Os horários da troca vão na mesma gravação: a marcação das publicações pode ser refeita depois de uma queda.
        const liveAt = new Date()
        await advance(run, { status: "running", published: { ...target!, liveAt }, airChangedAt: liveAt, target: null, offline: false, message: null, latestSha: latest, latestAt: new Date(), ...movePaths({ ...env, candidatePath: plan.worktreePath }, true), ...NO_LEASE }, true)
        interaction.ok()
        await settleBuild(id, "succeeded")
        await settlePublications(id)
    }

    try {
        const { root } = await loadEpic(env.epicId)
        const host = await openHost(env.destination)
        const run = ownedHost(host.run, own)
        const context = await hostContext(env.projectId, run)
        await own.confirm()
        const port = await allocateEnvironmentPort(id, ownedBy(attempt, own), context.config.environment.previewHost, context.ports)
        if (port === null) throw new LostOperation()
        ready = { id, attempt, env, context, plan: planOf(context, root.code, env.projectId, port, attempt, env), own, host, run }
        if (env.method === "github") await steps()
        else await runExclusiveBuild(steps, { signal })
    } catch (error) {
        const started = interaction as ReturnType<typeof telemetry.start> | null
        try {
            if (error instanceof LostOperation) throw error
            await own.confirm()
            started?.error(error)
            log.warn({ reason: error instanceof Error ? error.name : "unknown", epicId: env.epicId, environmentId: id }, "[epics] Publicação do ambiente de teste falhou")
            if (ready) await holdBuildJob(id, buildJobId(attempt), ready.host.destination)
            await settleBuild(id, "failed", messageOf(error))
            await settleFailure(id, attempt, own, error, ready)
        } catch (failure) {
            // O registro, o log e o job agora são de quem assumiu ou está encerrando.
            if (!(failure instanceof LostOperation)) throw failure
            started?.cancel()
            return
        }
    }
    if (ready) await cleanUp(ready)
}

export const conductAttempt = (id: string, attempt: string, holder: string): Promise<void> => conduct(id, holder, (own) => drive(id, attempt, own))
