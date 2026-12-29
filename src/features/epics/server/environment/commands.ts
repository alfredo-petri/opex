import { shellQuote } from "@/features/agentic/preview-backup"
import { envFileContent } from "@/features/environments/commands"
import { previewMarkerEnv } from "@/lib/preview-marker"
import { BUILD_PLACEHOLDERS } from "../../telemetry/delivery"
import type { ENV_FILE_PROBLEM, IsolationConfig, WorktreeLinks } from "../../branches/isolation"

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

/**
 * Cria a pasta desta versão no commit fixado. A da versão no ar (`others`) só solta a branch auxiliar, sem ter nenhum
 * arquivo tocado: os containers dela podem servi-los direto do disco.
 */
export function prepareWorktreeCommand(plan: EnvironmentPlan, sha: string, others: readonly string[] = []): string {
    const git = `git -C ${shellQuote(plan.directory)}`
    const worktree = shellQuote(plan.worktreePath)
    return [
        `${git} worktree prune`,
        ...others.filter((path) => path !== plan.worktreePath).map((path) => `if [ -e ${shellQuote(path)}/.git ]; then git -C ${shellQuote(path)} checkout --quiet --detach; fi`),
        `if [ -e ${worktree}/.git ]; then git -C ${worktree} checkout --quiet --force -B ${shellQuote(plan.helperBranch)} ${sha} && git -C ${worktree} clean -fdq; else ${git} worktree add --quiet --force -B ${shellQuote(plan.helperBranch)} ${worktree} ${sha}; fi`,
        `[ "$(git -C ${worktree} rev-parse HEAD)" = ${sha} ]`,
    ].join(" && ")
}

const removeWorktree = (directory: string, path: string) => {
    const [git, worktree] = [`git -C ${shellQuote(directory)}`, shellQuote(path)]
    return `if [ -e ${worktree} ]; then ${git} worktree remove --force ${worktree} 2>/dev/null || rm -rf ${worktree}; fi && ${git} worktree prune && [ ! -e ${worktree} ]`
}

/** Apaga a pasta de uma versão que saiu, só se nenhum container do ambiente ainda a monta. */
export const retireWorktreeCommand = (plan: Pick<EnvironmentPlan, "directory" | "composeProject">, path: string) =>
    `( ids=$(docker ps -aq ${projectLabel(plan.composeProject)}) && { [ -z "$ids" ] || mounts=$(docker inspect --format '{{range .Mounts}}{{println .Source}}{{end}}' $ids); } && ! printf '%s' "$mounts" | grep -qF ${shellQuote(path)} && ${removeWorktree(plan.directory, path)} )`

const DIR_MARK = "@@opex-dir "
const ENV_MARK = "@@opex-env "
const LINK_MARK = "@@opex-link "
const FILE_MARK = "@@opex-file "
const MOUNT_MARK = "@@opex-mount "
const UNREAD_MARK = "@@opex-unread "
const INNER_LINK_MARK = "@@opex-inner-link "
const ERROR_MARK = "@@opex-compose-error"

/**
 * Links simbólicos da pasta atual com o destino final, separados por tabulação; destino vazio = sai da pasta. Um nome que
 * não cabe numa linha vira um link da raiz para fora, e nenhuma pasta passa.
 */
export const linksCommand = `root=$(pwd -P) && find . -path ./.git -prune -o -type l -print0 | while IFS= read -r -d '' link; do real=$(realpath -m -- "$link") || real=/; link=\${link#./}; case "$link$real" in *[[:cntrl:]]*) link=; real=/;; esac; case "$real/" in "$root"/*) real=\${real#"$root"}; real=\${real:-/};; *) real=;; esac; printf '${LINK_MARK}%s\\t%s\\n' "$link" "$real"; done`

/** Grava num arquivo novo e troca o nome: se `.env` for um link, sai o link, e o arquivo apontado fica intacto. */
const WRITE_ENV = `{ file=$(umask 077 && mktemp .env.XXXXXX) && { { printf '%s' "$${ENV_SECRET}" | base64 -d > "$file" && mv -fT -- "$file" .env; } || { rm -f -- "$file"; false; }; }; }`

/** Só grava o `.env` e lê o Compose se o commit não tiver um `.env` (`committed`) e o Git o ignorar. */
const withEnvFile = (committed: string, plan: EnvironmentPlan) =>
    `if ${committed}; then echo "${ENV_MARK}committed"; elif ! git check-ignore -q .env; then echo "${ENV_MARK}exposed"; else ${WRITE_ENV} && echo "${ENV_MARK}written" && ${configSteps(plan)}; fi`

/** Teto de cada arquivo lido, em bytes. Acima dele, o arquivo não é conferido e a publicação para. */
const FILE_MAX = 65_536

/**
 * Conteúdo dos arquivos que a configuração (em `$config`) entrega por `secrets` e `configs`, se estiverem na pasta atual. O
 * caminho sai como veio no JSON; o que tiver escape não é achado e fica sem conteúdo.
 */
const FILE_CONTENTS = `root=$(pwd -P) && printf '%s\\n' "$config" | sed -n 's/^ *"file": "\\(.*\\)",\\{0,1\\}$/\\1/p' | sort -u | while IFS= read -r file; do real=$(realpath -e -- "$file" 2>/dev/null) || continue; case "$real" in "$root"/*) ;; *) continue ;; esac; if [ -f "$real" ] && [ "$(wc -c < "$real")" -le ${FILE_MAX} ]; then printf '${FILE_MARK}%s\\t%s\\n' "$file" "$(base64 -w0 < "$real")"; fi; done`

/** Arquivos lidos por pasta montada. Acima disto, a pasta conta como não conferida. */
const MOUNT_FILES_MAX = 500

/**
 * O mesmo para o que os serviços montam por bind: o arquivo, ou todos os da pasta. A marca do `source` diz que ele foi
 * conferido (inclusive o que não existe, que o Docker cria vazio); sem ela, a publicação para. Numa pasta, o binário (tem
 * byte nulo e não é UTF-16) não é configuração e fica de fora; os links saem com o destino escrito, que vale dentro do container.
 */
const MOUNT_CONTENTS = [
    `root=$(pwd -P) && printf '%s\\n' "$config" | sed -n 's/^ *"source": "\\(\\/.*\\)",\\{0,1\\}$/\\1/p' | sort -u | while IFS= read -r source; do real=$(realpath -m -- "$source") || continue`,
    `case "$real/" in "$root"/*) ;; *) continue ;; esac`,
    `printf '${MOUNT_MARK}%s\\n' "$source"`,
    `[ -e "$real" ] || continue`,
    `count=$(find "$real" -path "$real/.git" -prune -o ! -type d ! -type l -printf x 2>/dev/null) && [ "\${#count}" -le ${MOUNT_FILES_MAX} ] || { printf '${UNREAD_MARK}%s\\n' "$source"; continue; }`,
    `find "$real" -path "$real/.git" -prune -o -type l -printf '%P\\0%l\\0' | while IFS= read -r -d '' link && IFS= read -r -d '' target; do case "$link$target" in *[[:cntrl:]]*) printf '${UNREAD_MARK}%s\\n' "$source" ;; *) printf '${INNER_LINK_MARK}%s/%s\\t%s\\n' "$source" "$link" "$target" ;; esac; done`,
    `find "$real" -path "$real/.git" -prune -o ! -type d ! -type l -print0 | while IFS= read -r -d '' file; do name=$source\${file#"$real"}`,
    `case "$name" in *[[:cntrl:]]*) printf '${UNREAD_MARK}%s\\n' "$source"; continue ;; esac`,
    `if [ -f "$file" ] && [ -r "$file" ]; then if [ -d "$real" ] && [ "$(tr -d '\\000' < "$file" | wc -c)" -ne "$(wc -c < "$file")" ]; then case "$(head -c 2 < "$file" | od -An -tx1 | tr -d ' ')" in fffe | feff) ;; *) continue ;; esac; elif [ "$(wc -c < "$file")" -le ${FILE_MAX} ]; then printf '${FILE_MARK}%s\\t%s\\n' "$name" "$(base64 -w0 < "$file")"; continue; fi; fi`,
    `printf '${UNREAD_MARK}%s\\n' "$name"`,
    "done",
    "done",
].join("; ")

/** A configuração final do Compose traz os valores das variáveis: só roda pelo executor SSH, que não guarda a saída. */
const configSteps = (plan: EnvironmentPlan) => `echo "${DIR_MARK}$(pwd)" && ${linksCommand} && errors=$(mktemp) && if config=$(${compose(plan, "config --format json")} 2>"$errors"); then ${FILE_CONTENTS}; ${MOUNT_CONTENTS}; printf '%s\\n' "$config"; else echo "${ERROR_MARK}"; tail -n 3 "$errors"; fi; rm -f "$errors"`

/** Lê a configuração do commit numa pasta temporária, sem tocar no worktree da versão no ar. */
export const reviewConfigCommand = (plan: EnvironmentPlan, sha: string) =>
    `( tmp=$(mktemp -d) && trap 'rm -rf "$tmp"' EXIT && git -C ${shellQuote(plan.directory)} archive ${sha} | tar -x -C "$tmp" && cd "$tmp" && git init -q . && ${withEnvFile("[ -e .env ] || [ -L .env ]", plan)} )`

/** Grava o `.env` no worktree, onde pode haver o de uma tentativa anterior, e lê a configuração que vai subir. */
export const worktreeConfigCommand = (plan: EnvironmentPlan) =>
    `( cd ${shellQuote(plan.worktreePath)} && ${withEnvFile('[ -n "$(git ls-files -- .env)" ]', plan)} )`

/** O `.env` completo e o do build de uma tentativa com telemetria, fora da pasta que o build copia. */
const envCopies = (secretDir: string, attempt: string) => ({ full: shellQuote(`${secretDir}/env-${attempt}`), build: shellQuote(`${secretDir}/env-${attempt}.build`) })

/**
 * Tira a credencial da telemetria da pasta antes do build (OPE-293): um `COPY . .` levaria o `.env` para a imagem, e ignorá-lo no Git
 * não o tira do contexto do Docker. A entrada padrão traz o `.env` sem as variáveis da telemetria.
 */
export function withholdTelemetryCommand(plan: Pick<EnvironmentPlan, "worktreePath">, secretDir: string, attempt: string): string {
    const { full, build } = envCopies(secretDir, attempt)
    return `( umask 077 && mkdir -p ${shellQuote(secretDir)} && cd ${shellQuote(plan.worktreePath)} && mv -fT -- .env ${full} && ${WRITE_ENV} && cp -fT -- .env ${build} )`
}

export const dropEnvCopiesCommand = (secretDir: string, attempt: string) => {
    const { full, build } = envCopies(secretDir, attempt)
    return `rm -f ${full} ${build}`
}

export interface ConfigRead {
    dir: string
    envFile: "written" | keyof typeof ENV_FILE_PROBLEM
    links: WorktreeLinks
    /** Texto dos arquivos de `secrets`, `configs` e binds, pelo caminho. Sem o que não é texto. */
    files: Record<string, string>
    /** O que cada bind tem e não deu para ler. */
    mounts: Record<string, string[]>
    /** Links dentro dos binds, com o destino como está escrito. */
    mountLinks: Record<string, string>
    config: IsolationConfig | null
    /** Texto do Compose quando a configuração não vale. */
    error: string | null
}

const parseLinks = (lines: readonly string[]): WorktreeLinks =>
    Object.fromEntries(
        lines.flatMap((line) => {
            if (!line.startsWith(LINK_MARK)) return []
            const [link = "", target = ""] = line.slice(LINK_MARK.length).split("\t")
            return [[link, target.replace(/^\//, "") || (target ? "" : null)]]
        }),
    )

const parseFiles = (lines: readonly string[]): Record<string, string> =>
    Object.fromEntries(
        lines.flatMap((line) => {
            if (!line.startsWith(FILE_MARK)) return []
            const [file = "", content = ""] = line.slice(FILE_MARK.length).split("\t")
            try {
                const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(content, "base64"))
                return text.includes("\0") ? [] : [[file, text]]
            } catch {
                return []
            }
        }),
    )

const parseMounts = (lines: readonly string[], files: Readonly<Record<string, string>>): Record<string, string[]> => {
    const marked = (mark: string) => lines.flatMap((line) => (line.startsWith(mark) ? [line.slice(mark.length).split("\t")[0]!] : []))
    // O que veio, mas não é texto, também não foi conferido.
    const unread = [...new Set([...marked(UNREAD_MARK), ...marked(FILE_MARK).filter((path) => !Object.hasOwn(files, path))])]
    return Object.fromEntries(marked(MOUNT_MARK).map((source) => [source, unread.filter((path) => path === source || path.startsWith(`${source}/`))]))
}

const parseMountLinks = (lines: readonly string[]): Record<string, string> =>
    Object.fromEntries(
        lines.flatMap((line) => {
            if (!line.startsWith(INNER_LINK_MARK)) return []
            const [link = "", target = ""] = line.slice(INNER_LINK_MARK.length).split("\t")
            return [[link, target]]
        }),
    )

export function parseConfigOutput(output: string): ConfigRead {
    const lines = output.split(/\r?\n/)
    const after = (mark: string) => lines.find((line) => line.startsWith(mark))?.slice(mark.length).trim() ?? ""
    const state = after(ENV_MARK)
    const envFile: ConfigRead["envFile"] = state === "written" || state === "committed" ? state : "exposed"
    const files = parseFiles(lines)
    const read = { dir: after(DIR_MARK), envFile, links: parseLinks(lines), files, mounts: parseMounts(lines, files), mountLinks: parseMountLinks(lines) }
    if (envFile !== "written") return { ...read, config: null, error: null }
    const failed = lines.indexOf(ERROR_MARK)
    if (failed >= 0) return { ...read, config: null, error: lines.slice(failed + 1).join(" ").trim() || "erro sem detalhes" }
    const start = lines.findIndex((line) => line.startsWith("{"))
    try {
        return { ...read, config: JSON.parse(lines.slice(start).join("\n")) as IsolationConfig, error: null }
    } catch {
        return { ...read, config: null, error: "a configuração não pôde ser lida" }
    }
}

/**
 * Constrói tudo antes de trocar o container: a falha do build deixa a versão no ar como está. Com `withheld`, o build vê o `.env` sem
 * a credencial da telemetria, e o completo só volta para subir o serviço. Os valores de enfeite vão no ambiente do comando, só no
 * build: ali o Compose resolve as variáveis, e nada deles fica na pasta.
 */
export function localBuildCommand(plan: EnvironmentPlan, withheld: { secretDir: string; attempt: string } | null = null): { command: string; run: string } {
    const builder = plan.dockerBuilder ? `BUILDX_BUILDER=${shellQuote(plan.dockerBuilder)} ` : ""
    const build = `${builder}${compose(plan, `build${servicesArg(plan)}`)}`
    const up = compose(plan, `up -d --no-build${servicesArg(plan)}`)
    const copies = withheld && envCopies(withheld.secretDir, withheld.attempt)
    const placeholders = withheld ? BUILD_PLACEHOLDERS.map(({ key, value }) => `${key}=${shellQuote(value)} `).join("") : ""
    const place = (copy: string | undefined) => (copy ? `cp -fT -- ${copy} .env && ` : "")
    return { command: `${build} && ${up}`, run: `cd ${shellQuote(plan.worktreePath)} && ${place(copies?.build)}BUILDKIT_PROGRESS=plain ${placeholders}${build} && ${place(copies?.full)}${up}` }
}

/** O job destacado do SSH não passa pelo perfil da conta, onde o Node costuma entrar no PATH (nvm). */
const LOGIN_PATH = `{ command -v npx > /dev/null || PATH="$PATH:$("\${SHELL:-/bin/bash}" -lic 'printf "\\n@@path %s\\n" "$PATH"' 2> /dev/null < /dev/null | sed -n 's/^@@path //p' | tail -n 1)"; export PATH; }`

export function remoteBuildCommand(plan: Pick<EnvironmentPlan, "worktreePath">, statePath: string, attempt: string): { command: string; run: string } {
    const command = `npx --yes tsx scripts/preview-github.ts ${shellQuote(statePath)} ${shellQuote(attempt)}`
    return { command, run: `cd ${shellQuote(plan.worktreePath)} && ${LOGIN_PATH} && ${command}` }
}

const projectLabel = (project: string) => `--filter ${shellQuote(`label=com.docker.compose.project=${project}`)}`

export const containersCreatedCommand = (project: string) => `ids=$(docker ps -aq ${projectLabel(project)}) && { [ -z "$ids" ] || docker inspect --format '{{.Created}}' $ids; }`

/** O container trocou nesta tentativa? Sem nenhum container, a versão anterior também não está no ar. */
export function containersSwapped(output: string, startedAt: Date): boolean {
    const created = output.split(/\r?\n/).map((line) => Date.parse(line.trim())).filter(Number.isFinite)
    return !created.length || created.some((at) => at >= startedAt.getTime())
}

/**
 * Só alcança o que tem o nome de projeto deste ambiente: containers, redes e, se pedido, volumes. Tudo pela etiqueta do
 * projeto, sem o `docker compose`: ele leria o arquivo e as variáveis da pasta em que o SSH abre, e a do ambiente pode já
 * ter saído numa tentativa anterior. Cada passo pode ser repetido.
 */
export function teardownCommands(input: { composeProject: string; directory: string; worktreePaths: readonly string[]; helperBranch: string; removeVolumes: boolean }): string[] {
    const label = projectLabel(input.composeProject)
    const git = `git -C ${shellQuote(input.directory)}`
    return [
        `ids=$(docker ps -aq ${label}) && { [ -z "$ids" ] || { docker stop $ids > /dev/null && docker rm -f $ids > /dev/null; }; }`,
        `ids=$(docker ps -aq ${label}) && [ -z "$ids" ]`,
        `networks=$(docker network ls -q ${label}) && { [ -z "$networks" ] || docker network rm $networks > /dev/null; }`,
        ...(input.removeVolumes ? [`volumes=$(docker volume ls -q ${label}) && { [ -z "$volumes" ] || docker volume rm $volumes; }`] : []),
        `images=$(docker image ls -q ${label} | sort -u); [ -z "$images" ] || docker image rm $images >/dev/null 2>&1 || true`,
        ...input.worktreePaths.map((path) => removeWorktree(input.directory, path)),
        `if ${git} show-ref --verify --quiet ${shellQuote(`refs/heads/${input.helperBranch}`)}; then ${git} branch -D ${shellQuote(input.helperBranch)}; fi`,
    ]
}
