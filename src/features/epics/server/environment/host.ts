import { dbConnect } from "@/lib/db"
import { DomainError } from "@/lib/api/route"
import { AgenticCentral } from "@/lib/db/models/Agentic"
import { parseCentralConfig, resolveCentralPorts } from "@/features/agentic/logic"
import { composeProjectFor } from "@/features/agentic/prompts"
import type { CentralConfig } from "@/features/agentic/schemas"
import { loadAgenticSettings } from "@/features/agentic/server/settings"
import { checkoutContainerEnvsCommand, configCommand, containerEnvsCommand, parseContainerEnvs, type ContainerEnv } from "@/features/environments/commands"
import { COMPOSE_LABELS } from "@/features/environments/constants"
import { parseEnvText } from "@/features/environments/env-import"
import { envServerAccess, toRunners } from "@/features/environments/server/access"
import { Environment, type IEnvironment } from "@/features/environments/server/models"
import { composePlanOf } from "@/features/environments/server/service"
import { opexServerStatus, pinnedOpexRunner } from "@/features/environments/server/servers"
import { runEnvHost } from "@/features/environments/server/settings"
import { shellQuote } from "@/features/agentic/preview-backup"
import type { HostRunner } from "@/features/local-docker/server/shell"
import type { IEpicEnvironment } from "@/lib/db/models/EpicBranches"
import { checkIsolation, composeEnvs, databasesOf, ENV_FILE_PROBLEM, type IsolationConfig, type IsolationReport, type ProductionContainer } from "../../branches/isolation"
import { BRANCHES_ERROR, environmentBranch, environmentKey } from "../../branches/rules"
import { ENV_SECRET, ENV_SECRET_MAX, environmentSecret, fillVariables, parseConfigOutput, reviewConfigCommand, withholdTelemetryCommand, worktreeConfigCommand, type EnvironmentPlan } from "./commands"
import { remoteStateDir } from "./state"
import { telemetryDelivery, type EnvVariable, type TelemetryDelivery } from "../../telemetry/delivery"
import { decryptVariables } from "./variables"

/** O que o ambiente de teste do épico lê do Servidor do Opex (OPE-290). Os valores das variáveis nunca saem daqui. */

const READ_TIMEOUT_MS = 60_000
/** A leitura do Compose traz também o conteúdo dos arquivos conferidos. */
const CONFIG_OUTPUT_MAX = 8_000_000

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
    return { centralId: String(central._id), projectName: central.projectName, config, ports: resolveCentralPorts((await loadAgenticSettings()).settings.ports, config.environment) }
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

interface Production {
    /** O que está em uso: as variáveis de cada container. */
    running: ProductionContainer[]
    /** O que os arquivos declaram: pode ter mudado depois que os containers subiram. */
    files: Record<string, string>[]
    blockers: string[]
}

const unreadable = (name: string) => `Não foi possível ler ${name} para comparar com a produção.`

async function readContainers(run: HostRunner, command: string): Promise<ContainerEnv[] | null> {
    const result = await run(command, READ_TIMEOUT_MS, { quiet: true, retryOnLost: true }).catch(() => null)
    return result?.exitCode === 0 && !result.truncated ? parseContainerEnvs(result.output) : null
}

const named = (containers: readonly ContainerEnv[], stackOf: (item: ContainerEnv) => string): ProductionContainer[] => containers.map((item) => ({ name: `${item.service} de ${stackOf(item)}`, env: item.env }))

/** Produção do projeto: o checkout da central e os Ambientes implantados, no Compose em disco e nos containers. */
async function readProduction(projectId: string, databaseKeys: readonly string[], context: HostContext, run: HostRunner): Promise<Production> {
    const directory = context.config.sessionDirectory
    const file = `${shellQuote(directory)}/.env`
    const read = await run(`if [ -f ${file} ]; then cat ${file}; fi`, READ_TIMEOUT_MS, { quiet: true, retryOnLost: true })
    const own = Object.fromEntries((read.exitCode === 0 ? parseEnvText(read.output).entries : []).map((item) => [item.key, item.value]))
    const blockers = read.exitCode === 0 ? [] : [unreadable(`o .env de ${context.projectName}`)]
    const hasDatabase = (env: Record<string, string>) => databasesOf(env, databaseKeys).length > 0

    // Um `~` que sobrou (ver `withHome`) não é um caminho: a pasta não foi identificada.
    const checkout = directory.startsWith("~") ? null : await readContainers(run, checkoutContainerEnvsCommand(directory, context.config.worktreeRoot || `${directory}/worktrees`))
    if (!checkout) blockers.push(unreadable(`os containers de ${context.projectName}`))
    else if (checkout.length && hasDatabase(own) && !checkout.some((item) => hasDatabase(item.env))) blockers.push(`O .env de ${context.projectName} tem um banco que não aparece nos containers em execução, e não dá para confirmar qual eles usam. Passe a variável pelo Compose da produção e recrie os containers.`)
    // O checkout pode ter mais de um Compose, e pastas diferentes podem gerar o mesmo nome de projeto.
    const running = named(checkout ?? [], ({ project, workingDir }) => `${project} (${workingDir})`)
    const files = [own]

    const deployed = await Environment.find({ deployedOn: { $ne: null }, $or: [{ projectId }, { "source.kind": "central", "source.centralId": context.centralId }] }).lean<IEnvironment[]>()
    for (const env of deployed) {
        const name = `o ambiente ${env.name}`
        try {
            const { runOn, serverId } = env.deployedOn!
            const server = await envServerAccess(serverId ?? null, toRunners())
            const plan = composePlanOf(env, server.settings)
            const label = `${COMPOSE_LABELS.project}=${plan.projectName}`
            const target = server.access.targets[runOn]
            const result = await server.run(configCommand(plan, target), READ_TIMEOUT_MS, { quiet: true })
            const start = result.output.search(/^\{/m)
            if (result.exitCode !== 0 || start < 0) throw new Error("config")
            const config = JSON.parse(result.output.slice(start)) as IsolationConfig
            const declared = composeEnvs(config)
            files.push(...declared.runtime, ...declared.build)

            const containers = await readContainers(server.run, containerEnvsCommand(target, label))
            if (!containers) throw new Error("containers")
            running.push(...named(containers, () => env.name))
            if (!containers.length) blockers.push(`${env.name} consta como implantado, mas não tem containers, e não dá para confirmar o banco que ele usa. Levante o ambiente ou, se ele não existe mais, exclua-o em Ambientes.`)
            const unconfirmed = Object.entries(config.services ?? {}).filter(([service, value]) => {
                const live = containers.filter((item) => item.service === service)
                return live.length > 0 && composeEnvs({ services: { [service]: value } }).runtime.some(hasDatabase) && !live.every((item) => hasDatabase(item.env))
            })
            if (unconfirmed.length) blockers.push(`O banco de ${unconfirmed.map(([service]) => service).join(", ")} em ${env.name} está no Compose, mas não no container em execução, e não dá para confirmar qual ele usa. Faça o deploy do ambiente de novo.`)

            // Mover entre servidores que falhou no meio: a origem continua no ar, com as variáveis dela.
            if (env.pendingOrigin) {
                const origin = await envServerAccess(env.pendingOrigin.serverId, toRunners())
                const left = await readContainers(origin.run, containerEnvsCommand(origin.access.targets[env.pendingOrigin.runOn], label))
                if (!left) throw new Error("origin")
                running.push(...named(left, () => `${env.name} (servidor de origem)`))
            }
        } catch {
            blockers.push(unreadable(name))
        }
    }
    return { running, files, blockers }
}

const hideValues = (text: string, vars: readonly { value: string }[]) => vars.reduce((current, { value }) => (value.length >= 4 ? current.replaceAll(value, "[valor oculto]") : current), text)

/**
 * Confere o isolamento da configuração que vai subir. Com `sha`, lê o commit numa pasta temporária (revisão); sem ele, usa
 * o worktree já preparado e deixa o `.env` gravado nele. `telemetry` são as variáveis que o Opex acrescenta (OPE-293).
 */
export async function inspectIsolation(env: Pick<IEpicEnvironment, "projectId" | "variables" | "databaseKeys" | "noDatabase" | "noProduction">, plan: EnvironmentPlan, context: HostContext, sha: string | null, run: HostRunner, telemetry: readonly EnvVariable[] = []): Promise<IsolationReport & { telemetry?: TelemetryDelivery }> {
    const variables = [...fillVariables(decryptVariables(env), plan.previewHost, plan.port), ...telemetry]
    const secret = environmentSecret(variables)
    if (secret.length > ENV_SECRET_MAX) return { blockers: ["As variáveis somam mais do que o servidor aceita de uma vez: reduza os valores."], shared: [] }
    const result = await run(sha ? reviewConfigCommand(plan, sha) : worktreeConfigCommand(plan), READ_TIMEOUT_MS, { secretEnv: { [ENV_SECRET]: secret }, quiet: true, redactedAs: "conferir o isolamento do ambiente de teste", maxOutput: CONFIG_OUTPUT_MAX })
    if (result.exitCode !== 0) throw new DomainError(502, "Não foi possível ler a configuração do Compose no servidor. Tente de novo.", BRANCHES_ERROR.blocked)
    if (result.truncated) return { blockers: ["Os arquivos que o Compose monta ou entrega por secrets e configs somam mais do que o Opex consegue conferir: monte só os necessários."], shared: [] }
    const read = parseConfigOutput(result.output)
    if (read.envFile !== "written") return { blockers: [ENV_FILE_PROBLEM[read.envFile]], shared: [] }
    if (!read.config) return { blockers: [`O Compose recusou a configuração: ${hideValues(read.error ?? "", variables).slice(0, 300)}`], shared: [] }
    const production = await readProduction(env.projectId, env.databaseKeys, context, run)
    const report = checkIsolation({
        config: read.config,
        fileEnv: Object.fromEntries(variables.map((item) => [item.key, item.value])),
        composeProject: plan.composeProject,
        worktreePath: read.dir,
        links: read.links,
        files: read.files,
        mounts: read.mounts,
        mountLinks: read.mountLinks,
        port: plan.port,
        production: production.running,
        productionFiles: production.files,
        databaseKeys: env.databaseKeys,
        noDatabase: env.noDatabase,
        noProduction: env.noProduction,
    })
    return { ...report, blockers: [...report.blockers, ...production.blockers], telemetry: telemetryDelivery(read.config, telemetry, remoteStateDir(context.config, plan.composeProject)) }
}

/** Troca o `.env` da pasta pelo que o build pode ver, sem a credencial da telemetria; o completo espera fora dela. */
export async function withholdTelemetry(env: Pick<IEpicEnvironment, "variables">, plan: EnvironmentPlan, context: HostContext, attempt: string, run: HostRunner): Promise<void> {
    const secret = environmentSecret(fillVariables(decryptVariables(env), plan.previewHost, plan.port))
    const result = await run(withholdTelemetryCommand(plan, remoteStateDir(context.config, plan.composeProject), attempt), READ_TIMEOUT_MS, { secretEnv: { [ENV_SECRET]: secret }, quiet: true, redactedAs: "separar a credencial da telemetria do build" })
    if (result.exitCode !== 0) throw new DomainError(502, "Não foi possível tirar a credencial da telemetria da pasta do build. Tente de novo.", BRANCHES_ERROR.blocked)
}
