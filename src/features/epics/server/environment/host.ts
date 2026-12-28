import { dbConnect } from "@/lib/db"
import { DomainError } from "@/lib/api/route"
import { AgenticCentral } from "@/lib/db/models/Agentic"
import { parseCentralConfig, resolveCentralPorts } from "@/features/agentic/logic"
import { composeProjectFor } from "@/features/agentic/prompts"
import type { CentralConfig } from "@/features/agentic/schemas"
import { loadAgenticPorts } from "@/features/agentic/server/settings"
import { configCommand } from "@/features/environments/commands"
import { parseEnvText } from "@/features/environments/env-import"
import { envServerAccess, toRunners } from "@/features/environments/server/access"
import { Environment, type IEnvironment } from "@/features/environments/server/models"
import { composePlanOf } from "@/features/environments/server/service"
import { opexServerStatus, pinnedOpexRunner } from "@/features/environments/server/servers"
import { runEnvHost } from "@/features/environments/server/settings"
import { shellQuote } from "@/features/agentic/preview-backup"
import type { HostRunner } from "@/features/local-docker/server/shell"
import type { IEpicEnvironment } from "@/lib/db/models/EpicBranches"
import { checkIsolation, composeEnvs, ENV_FILE_PROBLEM, type IsolationConfig, type IsolationReport } from "../../branches/isolation"
import { BRANCHES_ERROR, environmentBranch, environmentKey } from "../../branches/rules"
import { ENV_SECRET, ENV_SECRET_MAX, environmentSecret, fillVariables, parseConfigOutput, reviewConfigCommand, worktreeConfigCommand, type EnvironmentPlan } from "./commands"
import { decryptVariables } from "./variables"

/** O que o ambiente de teste do épico lê do Servidor do Opex (OPE-290). Os valores das variáveis nunca saem daqui. */

const READ_TIMEOUT_MS = 60_000

export interface HostContext {
    centralId: string
    projectName: string
    config: CentralConfig
    ports: { min: number; max: number }
}

/** Troca `~` pela pasta da conta: os caminhos vão entre aspas nos comandos e para o estado do script da prévia. */
async function withHome(config: CentralConfig, run: HostRunner): Promise<CentralConfig> {
    if (![config.sessionDirectory, config.worktreeRoot].some((path) => path.startsWith("~"))) return config
    const read = await run(`printf '%s' "$HOME"`, 20_000, { quiet: true, retryOnLost: true }).catch(() => null)
    const home = read?.exitCode === 0 ? read.output.trim() : ""
    // Sem resposta, a revisão mostra o impedimento do servidor; os comandos seguintes também não passariam.
    if (!home.startsWith("/")) return config
    const expand = (path: string) => (path.startsWith("~") ? `${home}${path.slice(1)}` : path)
    return { ...config, sessionDirectory: expand(config.sessionDirectory), worktreeRoot: expand(config.worktreeRoot) }
}

export async function hostContext(projectId: string, run: HostRunner = runEnvHost): Promise<HostContext> {
    await dbConnect()
    const central = await AgenticCentral.findOne({ projectId }).lean()
    if (!central) throw new DomainError(409, "O projeto não tem central de desenvolvimento", BRANCHES_ERROR.blocked)
    const config = await withHome(parseCentralConfig(central.config), run)
    return { centralId: String(central._id), projectName: central.projectName, config, ports: resolveCentralPorts(await loadAgenticPorts(), config.environment) }
}

/** Sem o SSH do Servidor do Opex não há como entregar as variáveis sem deixá-las no histórico do OpenCode. */
export async function hostBlocker(): Promise<string | null> {
    const status = await opexServerStatus()
    return status.available ? null : `O Servidor do Opex não está pronto em Ambientes › Servidores${status.reason ? `: ${status.reason}` : ""}`
}

export interface OpexHost {
    run: HostRunner
    destination: string
}

/** Executor preso a um destino, para a operação inteira. O ambiente que já existe só aceita o servidor em que ele está. */
export async function openHost(saved: string | null): Promise<OpexHost> {
    const { run, destination } = await pinnedOpexRunner()
    if (saved && saved !== destination) throw new DomainError(409, `O ambiente de teste está em ${saved.split(" (")[0]}, e o Servidor do Opex agora é outro. Volte a configuração em Ambientes › Servidores para atualizá-lo ou encerrá-lo.`, BRANCHES_ERROR.blocked)
    return { run, destination }
}

type SavedPlan = Pick<IEpicEnvironment, "directory" | "candidatePath" | "helperBranch" | "composeProject">

/**
 * O que o ambiente já usa no servidor vale mais que a configuração atual: um nome novo deixaria containers sem dono. Cada
 * tentativa tem a própria pasta, para não tocar na da versão no ar.
 */
export function planOf(context: HostContext, epicCode: string, projectId: string, port: number, attempt: string, saved: SavedPlan | null = null): EnvironmentPlan {
    const { config, projectName } = context
    const { environment } = config
    const key = environmentKey(epicCode, projectId)
    return {
        directory: saved?.directory ?? config.sessionDirectory,
        worktreePath: saved?.candidatePath ?? `${config.worktreeRoot || `${config.sessionDirectory}/worktrees`}/epic-env-${key}-${attempt.slice(0, 8)}`,
        helperBranch: saved?.helperBranch ?? environmentBranch(epicCode, projectId),
        composeProject: saved?.composeProject ?? composeProjectFor(projectName, `epic-env-${key}`),
        composeFile: environment.composeFile.trim() || (environment.previewMethod === "github" ? "docker-compose.yml" : ""),
        services: environment.previewMethod === "github" ? [environment.previewService] : environment.composeServices,
        dockerBuilder: environment.dockerBuilder.trim(),
        portEnvVar: environment.portEnvVar,
        port,
        previewHost: environment.previewHost,
    }
}

/** Variáveis da produção: do `.env` da central e dos Ambientes do projeto já implantados, ao rodar e no build. */
async function readProduction(projectId: string, context: HostContext, run: HostRunner): Promise<{ envs: Record<string, string>[]; buildEnvs: Record<string, string>[]; unreadable: string[] }> {
    const file = `${shellQuote(context.config.sessionDirectory)}/.env`
    const read = await run(`if [ -f ${file} ]; then cat ${file}; fi`, READ_TIMEOUT_MS, { quiet: true, retryOnLost: true })
    const unreadable = read.exitCode === 0 ? [] : [`o .env de ${context.projectName}`]
    const own = Object.fromEntries((read.exitCode === 0 ? parseEnvText(read.output).entries : []).map((item) => [item.key, item.value]))
    const filled = (items: Record<string, string>[]) => items.filter((item) => Object.keys(item).length)
    const envs = filled([own])
    const buildEnvs: Record<string, string>[] = []
    const deployed = await Environment.find({ deployedOn: { $ne: null }, $or: [{ projectId }, { "source.kind": "central", "source.centralId": context.centralId }] }).lean<IEnvironment[]>()
    for (const env of deployed) {
        try {
            const server = await envServerAccess(env.deployedOn!.serverId ?? null, toRunners())
            const result = await server.run(configCommand(composePlanOf(env, server.settings), server.access.targets[env.deployedOn!.runOn]), READ_TIMEOUT_MS, { quiet: true })
            const start = result.output.search(/^\{/m)
            if (result.exitCode !== 0 || start < 0) throw new Error("config")
            const { runtime, build } = composeEnvs(JSON.parse(result.output.slice(start)) as IsolationConfig)
            envs.push(...filled(runtime))
            buildEnvs.push(...filled(build))
        } catch {
            unreadable.push(`o ambiente ${env.name}`)
        }
    }
    return { envs, buildEnvs, unreadable }
}

const hideValues = (text: string, vars: readonly { value: string }[]) => vars.reduce((current, { value }) => (value.length >= 4 ? current.replaceAll(value, "[valor oculto]") : current), text)

/**
 * Confere o isolamento da configuração que vai subir. Com `sha`, lê o commit numa pasta temporária (revisão); sem ele, usa
 * o worktree já preparado e deixa o `.env` gravado nele.
 */
export async function inspectIsolation(env: Pick<IEpicEnvironment, "projectId" | "variables" | "databaseKeys" | "noDatabase" | "noProduction">, plan: EnvironmentPlan, context: HostContext, sha: string | null, run: HostRunner): Promise<IsolationReport> {
    const variables = fillVariables(decryptVariables(env), plan.previewHost, plan.port)
    const secret = environmentSecret(variables)
    if (secret.length > ENV_SECRET_MAX) return { blockers: ["As variáveis somam mais do que o servidor aceita de uma vez: reduza os valores."], shared: [] }
    const result = await run(sha ? reviewConfigCommand(plan, sha) : worktreeConfigCommand(plan), READ_TIMEOUT_MS, { secretEnv: { [ENV_SECRET]: secret }, quiet: true, redactedAs: "conferir o isolamento do ambiente de teste" })
    if (result.exitCode !== 0) throw new DomainError(502, "Não foi possível ler a configuração do Compose no servidor. Tente de novo.", BRANCHES_ERROR.blocked)
    const read = parseConfigOutput(result.output)
    if (read.envFile !== "written") return { blockers: [ENV_FILE_PROBLEM[read.envFile]], shared: [] }
    if (!read.config) return { blockers: [`O Compose recusou a configuração: ${hideValues(read.error ?? "", variables).slice(0, 300)}`], shared: [] }
    const production = await readProduction(env.projectId, context, run)
    const report = checkIsolation({
        config: read.config,
        fileEnv: Object.fromEntries(variables.map((item) => [item.key, item.value])),
        composeProject: plan.composeProject,
        worktreePath: read.dir,
        links: read.links,
        port: plan.port,
        production: production.envs,
        productionBuild: production.buildEnvs,
        databaseKeys: env.databaseKeys,
        noDatabase: env.noDatabase,
        noProduction: env.noProduction,
    })
    return { ...report, blockers: [...report.blockers, ...production.unreadable.map((name) => `Não foi possível ler ${name} para comparar com a produção.`)] }
}
