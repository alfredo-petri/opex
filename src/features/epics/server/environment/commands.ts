import { shellQuote } from "@/features/agentic/preview-backup"
import { envFileContent } from "@/features/environments/commands"
import { previewMarkerEnv } from "@/lib/preview-marker"
import type { IsolationConfig } from "../../branches/isolation"

/** Comandos (puros) do ambiente de teste do épico (OPE-290) no Servidor do Opex. */

export interface EnvironmentPlan {
    /** Checkout principal da central. */
    directory: string
    worktreePath: string
    helperBranch: string
    composeProject: string
    composeFile: string
    services: readonly string[]
    dockerBuilder: string
    portEnvVar: string
    port: number
    previewHost: string
}

/** Caminho da central para o shell: `~` só vira a pasta da conta fora das aspas. */
export const hostPath = (path: string) => (path.startsWith("~") ? `"$HOME"${path.length > 1 ? shellQuote(path.slice(1)) : ""}` : shellQuote(path))

/** Variável em que o executor SSH entrega o `.env` pela entrada padrão: o conteúdo nunca entra no comando. */
export const ENV_SECRET = "OPEX_EPIC_ENV"
/** Uma variável de ambiente maior que isto impede o Linux de iniciar os comandos. */
export const ENV_SECRET_MAX = 100_000

const SIMPLE_VALUE = /^[\w./:@%+,=?&~-]*$/

/** `{{URL}}` e `{{PORTA}}` viram o endereço e a porta reservados, que só existem na publicação. */
export const fillVariables = (vars: readonly { key: string; value: string }[], host: string, port: number) => vars.map(({ key, value }) => ({ key, value: value.replaceAll("{{URL}}", `http://${host}:${port}`).replaceAll("{{PORTA}}", String(port)) }))

/** Sem aspas quando o valor dispensa: nem todo leitor de `.env` desfaz o escape que o Compose usa. */
export const environmentFile = (vars: readonly { key: string; value: string }[]) => vars.map((item) => (SIMPLE_VALUE.test(item.value) ? `${item.key}=${item.value}\n` : envFileContent([item]))).join("")

export const environmentSecret = (vars: readonly { key: string; value: string }[]) => Buffer.from(environmentFile(vars), "utf8").toString("base64")

const composeEnv = (plan: EnvironmentPlan) => `${plan.portEnvVar}=${plan.port} ${previewMarkerEnv(plan.previewHost, plan.port)}`
const compose = (plan: EnvironmentPlan, args: string) => `${composeEnv(plan)} docker compose -p ${plan.composeProject}${plan.composeFile ? ` -f ${shellQuote(plan.composeFile)}` : ""} ${args}`
const servicesArg = (plan: EnvironmentPlan) => plan.services.map((service) => ` ${shellQuote(service)}`).join("")

export const fetchBranchCommand = (directory: string, branch: string, sha: string) =>
    `git -C ${shellQuote(directory)} fetch --quiet --no-tags origin ${shellQuote(`+refs/heads/${branch}:refs/remotes/origin/${branch}`)} && git -C ${shellQuote(directory)} cat-file -e ${sha}^{commit}`

/** Cria o worktree próprio do ambiente ou o leva ao commit fixado. A pasta é só do Opex: nada nela é trabalho de alguém. */
export function prepareWorktreeCommand(plan: EnvironmentPlan, sha: string): string {
    const git = `git -C ${shellQuote(plan.directory)}`
    const worktree = shellQuote(plan.worktreePath)
    return [
        `${git} worktree prune`,
        `if [ -e ${worktree}/.git ]; then git -C ${worktree} checkout --quiet --force -B ${shellQuote(plan.helperBranch)} ${sha} && git -C ${worktree} clean -fdq; else ${git} worktree add --quiet --force -B ${shellQuote(plan.helperBranch)} ${worktree} ${sha}; fi`,
        `[ "$(git -C ${worktree} rev-parse HEAD)" = ${sha} ]`,
    ].join(" && ")
}

const DIR_MARK = "@@opex-dir "
const IGNORED_MARK = "@@opex-env-ignored "
const ERROR_MARK = "@@opex-compose-error"

const WRITE_ENV = `umask 077 && printf '%s' "$${ENV_SECRET}" | base64 -d > .env`

/** A configuração final do Compose traz os valores das variáveis: só roda pelo executor SSH, que não guarda a saída. */
const configSteps = (plan: EnvironmentPlan) => `echo "${DIR_MARK}$(pwd)" && errors=$(mktemp) && { ${compose(plan, "config --format json")} 2>"$errors" || { echo "${ERROR_MARK}"; tail -n 3 "$errors"; }; }; rm -f "$errors"`

/** Lê a configuração do commit numa pasta temporária, sem tocar no worktree da versão no ar. */
export const reviewConfigCommand = (plan: EnvironmentPlan, sha: string) =>
    `( tmp=$(mktemp -d) && trap 'rm -rf "$tmp"' EXIT && git -C ${shellQuote(plan.directory)} archive ${sha} | tar -x -C "$tmp" && cd "$tmp" && git init -q . && { git check-ignore -q .env && echo "${IGNORED_MARK}yes" || echo "${IGNORED_MARK}no"; } && ${WRITE_ENV} && ${configSteps(plan)} )`

/** Grava o `.env` no worktree, só se o Git o ignorar, e lê a configuração que vai subir. */
export const worktreeConfigCommand = (plan: EnvironmentPlan) =>
    `( cd ${shellQuote(plan.worktreePath)} && if git check-ignore -q .env; then echo "${IGNORED_MARK}yes" && ${WRITE_ENV}; else echo "${IGNORED_MARK}no"; fi && ${configSteps(plan)} )`

export interface ConfigRead {
    dir: string
    envIgnored: boolean
    config: IsolationConfig | null
    /** Texto do Compose quando a configuração não vale. */
    error: string | null
}

export function parseConfigOutput(output: string): ConfigRead {
    const lines = output.split(/\r?\n/)
    const after = (mark: string) => lines.find((line) => line.startsWith(mark))?.slice(mark.length).trim() ?? ""
    const read = { dir: after(DIR_MARK), envIgnored: after(IGNORED_MARK) === "yes" }
    const failed = lines.indexOf(ERROR_MARK)
    if (failed >= 0) return { ...read, config: null, error: lines.slice(failed + 1).join(" ").trim() || "erro sem detalhes" }
    const start = lines.findIndex((line) => line.startsWith("{"))
    try {
        return { ...read, config: JSON.parse(lines.slice(start).join("\n")) as IsolationConfig, error: null }
    } catch {
        return { ...read, config: null, error: "a configuração não pôde ser lida" }
    }
}

/** Constrói tudo antes de trocar o container: a falha do build deixa a versão no ar como está. */
export function localBuildCommand(plan: EnvironmentPlan): { command: string; run: string } {
    const builder = plan.dockerBuilder ? `BUILDX_BUILDER=${shellQuote(plan.dockerBuilder)} ` : ""
    const build = `${builder}${compose(plan, `build${servicesArg(plan)}`)}`
    const up = compose(plan, `up -d --no-build${servicesArg(plan)}`)
    return { command: `${build} && ${up}`, run: `cd ${shellQuote(plan.worktreePath)} && BUILDKIT_PROGRESS=plain ${build} && ${up}` }
}

export function remoteBuildCommand(plan: Pick<EnvironmentPlan, "worktreePath">, statePath: string, attempt: string): { command: string; run: string } {
    const command = `npx --yes tsx scripts/preview-github.ts ${shellQuote(statePath)} ${shellQuote(attempt)}`
    return { command, run: `cd ${shellQuote(plan.worktreePath)} && ${command}` }
}

const projectLabel = (project: string) => `--filter ${shellQuote(`label=com.docker.compose.project=${project}`)}`

export const containersCreatedCommand = (project: string) => `ids=$(docker ps -aq ${projectLabel(project)}) && { [ -z "$ids" ] || docker inspect --format '{{.Created}}' $ids; }`

/** O container trocou nesta tentativa? Sem nenhum container, a versão anterior também não está no ar. */
export function containersSwapped(output: string, startedAt: Date): boolean {
    const created = output.split(/\r?\n/).map((line) => Date.parse(line.trim())).filter(Number.isFinite)
    return !created.length || created.some((at) => at >= startedAt.getTime())
}

/** Só alcança o que tem o nome de projeto deste ambiente: containers, redes e, se pedido, volumes. */
export function teardownCommands(input: { composeProject: string; directory: string; worktreePath: string; helperBranch: string; removeVolumes: boolean }): string[] {
    const label = projectLabel(input.composeProject)
    const git = `git -C ${shellQuote(input.directory)}`
    const worktree = shellQuote(input.worktreePath)
    return [
        `docker compose -p ${input.composeProject} down --remove-orphans`,
        `[ -z "$(docker ps -aq ${label})" ]`,
        ...(input.removeVolumes ? [`volumes=$(docker volume ls -q ${label}) && { [ -z "$volumes" ] || docker volume rm $volumes; }`] : []),
        `images=$(docker image ls -q ${label} | sort -u); [ -z "$images" ] || docker image rm $images >/dev/null 2>&1 || true`,
        `if [ -e ${worktree} ]; then ${git} worktree remove --force ${worktree}; fi && ${git} worktree prune && [ ! -e ${worktree} ]`,
        `if ${git} show-ref --verify --quiet ${shellQuote(`refs/heads/${input.helperBranch}`)}; then ${git} branch -D ${shellQuote(input.helperBranch)}; fi`,
    ]
}
