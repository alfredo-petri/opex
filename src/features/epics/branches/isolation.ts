import { posix } from "node:path"
import { parseEnvText } from "@/features/environments/env-import"
import { fileProblem, fileUris, type FileProblem, type ProductionNames } from "./file-connection"

/**
 * Isolamento do ambiente de teste do épico (OPE-290): compara a configuração final do Compose com a produção. Módulo
 * puro. As mensagens levam nomes de variáveis, serviços e volumes, nunca valores.
 */

type Env = Record<string, string>

interface ComposeVolume {
    type?: string
    source?: string
    target?: string
}

/** Referência de um serviço a um `secrets` ou `configs` do Compose. */
interface ComposeFileRef {
    source?: string
    target?: string
}

/** De onde vem o que o Compose entrega como arquivo dentro do container. O externo não traz `file`, `environment` nem `content`. */
interface ComposeFile {
    file?: string
    environment?: string
    content?: string
    driver?: string
    template_driver?: string
}

export interface IsolationConfig {
    services?: Record<string, { secrets?: ComposeFileRef[] | null; configs?: ComposeFileRef[] | null; container_name?: string; network_mode?: string; environment?: Record<string, unknown> | null; build?: { args?: Record<string, unknown> | null; secrets?: ComposeFileRef[] | null } | null; ports?: { published?: string | number }[]; volumes?: ComposeVolume[]; volumes_from?: string[] }>
    volumes?: Record<string, { name?: string; external?: unknown; driver?: string; driver_opts?: Record<string, unknown> | null } | null>
    secrets?: Record<string, ComposeFile | null>
    configs?: Record<string, ComposeFile | null>
}

/** Link simbólico do commit: caminho no worktree → destino final, também relativo a ele. `null` = sai do worktree. */
export type WorktreeLinks = Readonly<Record<string, string | null>>

export interface ProductionContainer {
    /** Serviço e stack (projeto do Compose no checkout, ou Ambiente), como aparece na mensagem. */
    name: string
    env: Env
}

export interface IsolationInput {
    config: IsolationConfig
    /** O `.env` do ambiente: a imagem pode lê-lo sem passar pelo `environment` do Compose. */
    fileEnv: Env
    composeProject: string
    worktreePath: string
    links: WorktreeLinks
    /** Texto dos arquivos do worktree que o Compose entrega por `secrets` e `configs`, pelo caminho. Fora daqui = não deu para ler. */
    files: Readonly<Record<string, string>>
    /** Pastas e arquivos do worktree montados por bind, com o que não deu para ler em cada um. O texto do resto está em `files`. Fora daqui = não conferido. */
    mounts: Readonly<Record<string, readonly string[]>>
    /** Links simbólicos dentro das pastas montadas, com o destino como está escrito: é o container que o resolve. */
    mountLinks: Readonly<Record<string, string>>
    port: number
    /** Containers da produção. Cada um mostra o próprio banco ou declara que não usa: o de um não vale pelo outro. Vazio = produção não encontrada. */
    production: readonly ProductionContainer[]
    /** O que os arquivos da produção declaram, inclusive `build.args`: entra na comparação, mas não diz qual banco ela usa em execução. */
    productionFiles: readonly Env[]
    databaseKeys: readonly string[]
    noDatabase: boolean
    noProduction: boolean
}

/** Por que o `.env` do ambiente não pôde ser gravado: nada é escrito nem lido do Compose nesses casos. */
export const ENV_FILE_PROBLEM = {
    committed: "O projeto tem um .env (arquivo, pasta ou link) no Git: remova-o do repositório antes de publicar. O Opex não grava por cima dele.",
    exposed: "O .env não está no .gitignore do projeto: adicione-o antes de publicar, para as variáveis não irem para o Git.",
} as const

export interface IsolationReport {
    blockers: string[]
    /** Nomes das variáveis de serviço com o mesmo valor da produção. */
    shared: string[]
}

interface Database {
    key: string
    kind: "redis" | "other"
    name: string
    /** O banco muda conforme o cliente que lê a URL. */
    ambiguous?: boolean
    /** O banco vem do arquivo de serviços do libpq, que o Opex não lê. */
    service?: boolean
}

const URI = /^(mongodb(?:\+srv)?|postgres(?:ql)?|mysql|mariadb|sqlserver|rediss?|valkeys?):\/\//i
const NAME_KEY = /^(?:.*_)?(?:DB|DATABASE)(?:_NAME)?$|^(?:.*_)?(?:POSTGRES|MYSQL|MARIADB|MONGO|MONGODB|PG)_?(?:DB|DATABASE)(?:_NAME)?$|^PGDATABASE$/i
const SERVICE_KEY = /S3|MINIO|BUCKET|SMTP|MAIL|PUSHER|SOKETI|WEBHOOK|TOKEN|SECRET|PASSWORD|PASS$|KEY|ENDPOINT|URL|URI|HOST$|DSN/i

const decode = (value: string) => {
    try {
        return decodeURIComponent(value)
    } catch {
        return value
    }
}

/** Como os clientes leem um índice: `00`, `0/` e o ilegível são o 0, o padrão. O redis-py tira as barras; outros param nelas. */
function redisIndexes(text: string): string[] {
    const index = text.split("#")[0]!
    const joined = index.replaceAll("/", "")
    return [Number.parseInt(index, 10) || 0, /^\d+$/.test(joined) ? Number(joined) : 0].map(String)
}

const readings = (key: string, kind: Database["kind"], items: string[]): Database[] => {
    const names = [...new Set(items)]
    return names.map((name) => ({ key, kind, name, ambiguous: names.length > 1 }))
}

/** Todo índice que algum cliente usaria: com caminho e `?db=`, uns seguem o caminho, outros a query, e há os que nem leem a query. */
function redisDatabases(key: string, path: string, query: string): Database[] {
    const params = new URLSearchParams(query)
    return readings(key, "redis", [path, ...params.getAll("db"), ...params.getAll("database")].flatMap(redisIndexes))
}

/** No libpq, `dbname` da query vale mais que o caminho, e sem nome nenhum o banco é o do usuário. Outros clientes só leem o caminho. */
function sqlDatabases(key: string, scheme: string, authority: string, path: string, query: string): Database[] {
    const params = new URLSearchParams(query)
    // O serviço preenche o que a URL não traz: só o nome escrito nela vale mais que o dele.
    if (scheme.startsWith("postgres") && params.get("service") && !path && !params.get("dbname")) return [{ key, kind: "other", name: "", service: true }]
    const user = params.get("user") ?? decode(authority.slice(0, Math.max(authority.lastIndexOf("@"), 0)).split(":")[0]!)
    const fallback = scheme.startsWith("postgres") ? user : ""
    return readings(key, "other", [path || fallback, ...params.getAll("dbname"), ...params.getAll("database")].map((name) => name.toLowerCase()))
}

/** Banco de uma URI. A lista de hosts do Mongo não cabe em `new URL`, daí a leitura manual. */
function fromUri(key: string, value: string): Database[] | null {
    const scheme = URI.exec(value)?.[1]?.toLowerCase()
    if (!scheme) return null
    const rest = value.slice(value.indexOf("://") + 3)
    const [location = "", query = ""] = rest.split("?", 2)
    const slash = location.indexOf("/", location.lastIndexOf("@") + 1)
    const path = slash < 0 ? "" : decode(location.slice(slash + 1)).toLowerCase()
    if (/^(redis|valkey)/.test(scheme)) return redisDatabases(key, path, query)
    if (scheme === "sqlserver") return [{ key, kind: "other", name: (/;\s*database=([^;]+)/i.exec(rest)?.[1] ?? path).toLowerCase() }]
    // Sem nome na URI, o driver do Mongo usa `test`.
    if (scheme.startsWith("mongodb")) return [{ key, kind: "other", name: path || "test" }]
    return sqlDatabases(key, scheme, slash < 0 ? location : location.slice(0, slash), path, query)
}

/** Conexão do libpq só por variáveis: sem `PGDATABASE`, o banco tem o nome do usuário. O serviço vale mais que as duas. */
function libpqDefault(env: Env): Database[] {
    const value = (key: string) => env[key]?.trim() ?? ""
    if (value("PGSERVICE")) return [{ key: "PGSERVICE", kind: "other", name: "", service: true }]
    return (value("PGHOST") || value("PGHOSTADDR")) && value("PGUSER") && !value("PGDATABASE") ? [{ key: "PGUSER", kind: "other", name: value("PGUSER").toLowerCase() }] : []
}

/** `OPEX_SEM_BANCO=1`: o serviço declara que não usa banco. Variável própria, porque qualquer texto em `DATABASE_NAME` é um nome válido. */
const declaresNoDatabase = (env: Env) => env.OPEX_SEM_BANCO?.trim() === "1"

export function databasesOf(env: Env, marked: readonly string[]): Database[] {
    const named = Object.entries(env).flatMap(([key, raw]): Database[] => {
        const value = raw.trim()
        if (!value) return []
        const uri = fromUri(key, value)
        if (uri) return uri
        return marked.includes(key) || NAME_KEY.test(key) ? [{ key, kind: "other", name: value.toLowerCase() }] : []
    })
    return [...named, ...libpqDefault(env)]
}

/** O nome (no Redis, o índice) decide mesmo com outro endereço: dois nomes de host ou portas podem levar ao mesmo servidor. */
const sameDatabase = (a: Database, b: Database) => a.kind === b.kind && a.name === b.name

const textEnv = (environment: Record<string, unknown> | null | undefined): Env => Object.fromEntries(Object.entries(environment ?? {}).flatMap(([key, value]) => (value === null || value === undefined ? [] : [[key, String(value)]])))

/**
 * O caminho termina dentro do worktree? Anda parte por parte, como o servidor: um link de dentro pode levar a uma pasta que
 * tem outro link para fora, e o `..` vale a partir do destino do link.
 */
function staysInside(path: string, root: string, links: WorktreeLinks): boolean {
    if (path !== root && !path.startsWith(`${root}/`)) return false
    if (Object.hasOwn(links, "")) return false
    let current: string[] = []
    for (const part of path.slice(root.length).split("/")) {
        if (!part || part === ".") continue
        if (part === "..") {
            if (!current.length) return false
            current = current.slice(0, -1)
            continue
        }
        current = [...current, part]
        const key = current.join("/")
        if (!Object.hasOwn(links, key)) continue
        const target = links[key]
        if (target === null || target === undefined) return false
        current = target.split("/").filter(Boolean)
    }
    return true
}

/** Onde o volume guarda os dados de fato: o nome exclusivo não basta se o driver aponta para uma pasta ou servidor. */
function volumeProblem(key: string, volume: NonNullable<NonNullable<IsolationConfig["volumes"]>[string]>, composeProject: string): string | null {
    if (volume.external) return `O volume ${key} é externo e pode ser o da produção.`
    if (volume.name && volume.name !== `${composeProject}_${key}`) return `O volume ${key} tem nome fixo e pode ser o da produção.`
    if (volume.driver && volume.driver !== "local") return `O volume ${key} usa um driver próprio, e não dá para garantir que os dados são só do teste.`
    if (!Object.keys(volume.driver_opts ?? {}).length) return null
    // O `type` não garante nada: com `o: bind`, o Linux o ignora e monta a pasta do `device`, mesmo num volume "tmpfs". Nem a
    // pasta do próprio ambiente serve: cada versão tem a sua, apagada ao atualizar e ao encerrar.
    return `O volume ${key} tem opções de montagem (driver_opts), que podem levar a uma pasta ou servidor: ele poderia usar os dados da produção, ou perder os do teste quando a pasta da versão sair. Use um volume comum do Docker ou, para dados em memória, o tmpfs do serviço.`
}

const CONTENT_URI = /[a-z][a-z+]*:\/\/[^\s"'`<>]+/gi

interface FileText {
    /** Página, estilo ou documentação: contam os campos e as conexões; o nome solto (`<div id="app">`) é texto. */
    page?: boolean
    /** No container o nome não é o de uma página: o nome solto também conta. */
    plain?: boolean
    label: string
    text: string
    /** Como está no arquivo: só o leitor do formato desfaz os escapes sem estragar as aspas. */
    raw: string
}

/** O JSON pode escrever `/` como `\/` e qualquer letra como `\uXXXX`. */
const plainText = (text: string) => text.replace(/\\u([0-9a-f]{4})/gi, (_, code: string) => String.fromCharCode(Number.parseInt(code, 16))).replaceAll("\\/", "/")

/** Conexões do arquivo: as linhas `CHAVE=valor` e as URIs, no texto de qualquer formato e nos valores dos que o Opex lê. */
const fileEnvs = ({ text, raw, page }: FileText): Env[] => [Object.fromEntries(parseEnvText(text).entries.map((item) => [item.key, item.value])), ...[...(text.match(CONTENT_URI) ?? []), ...fileUris(raw, page)].map((uri) => ({ uri }))]

/** `secrets` e `configs` dos serviços: a conexão pode vir do arquivo, com a variável de banco apontando para o teste. */
function composeFiles({ config, fileEnv, links, files }: IsolationInput, root: string): { blockers: string[]; texts: FileText[] } {
    const refs = Object.entries(config.services ?? {}).flatMap(([service, value]) => [
        ...[...(value.secrets ?? []), ...(value.build?.secrets ?? [])].map(({ source = "" }) => ({ service, label: `secret ${source}`, origin: config.secrets?.[source] })),
        ...(value.configs ?? []).map(({ source = "" }) => ({ service, label: `config ${source}`, origin: config.configs?.[source] })),
    ])
    const problemOf = (origin: ComposeFile | null | undefined) => {
        if (origin && !origin.driver && !origin.template_driver) {
            if (origin.file && staysInside(origin.file, root, links)) return Object.hasOwn(files, origin.file) ? null : "não pôde ser lido para conferir a conexão (pasta, arquivo binário, maior que 64 KB ou que não está no Git): use um arquivo de texto do repositório ou uma variável do ambiente de teste"
            if (origin.file) return "vem de um arquivo do servidor fora do ambiente de teste e pode ter a conexão da produção: use um arquivo do repositório ou uma variável do ambiente de teste"
            if (origin.environment) return fileEnv[origin.environment] === undefined ? `vem da variável ${origin.environment}, que não está nas variáveis do ambiente de teste: adicione-a` : null
            if (origin.content !== undefined) return null
        }
        return "tem uma origem que o Opex não confere (externo ou com driver) e pode ter a conexão da produção: use um arquivo do repositório ou uma variável do ambiente de teste"
    }
    return {
        blockers: refs.flatMap(({ service, label, origin }) => {
            const problem = problemOf(origin)
            return problem ? [`O ${label} do serviço ${service} ${problem}.`] : []
        }),
        texts: refs.flatMap(({ label, origin }) => {
            const text = origin?.content ?? (origin?.file && Object.hasOwn(files, origin.file) ? files[origin.file] : undefined)
            return text === undefined ? [] : [{ label, text: plainText(text), raw: text }]
        }),
    }
}

type ComposeService = NonNullable<IsolationConfig["services"]>[string]

const LINK_HOPS = 40

/**
 * O arquivo do servidor em que o caminho, visto de dentro do container, termina (vazio num secret ou config); `null` se o
 * Opex não o conferiu. Os links são seguidos um a um: o destino pode ser um arquivo da imagem, que ninguém leu, mesmo que no
 * servidor o link leve a um do projeto.
 */
function checkedFile(path: string, service: ComposeService, links: Readonly<Record<string, string>>): string | null {
    const mounts = [
        ...(service.volumes ?? []).map(({ type, source = "", target = "" }) => ({ source: type === "bind" ? source : null, target })),
        ...[...(service.secrets ?? []), ...(service.configs ?? [])].map(({ target = "" }) => ({ source: "", target })),
    ].flatMap((mount) => (mount.target.startsWith("/") ? [{ ...mount, target: mount.target.replace(/\/+$/, "") }] : []))
    // Vale a montagem mais específica: ela cobre o que a de fora tem naquele caminho.
    const mountOf = (at: string) => mounts.filter(({ target }) => at === target || at.startsWith(`${target}/`)).sort((a, b) => b.target.length - a.target.length)[0]
    let at = "/"
    let hops = 0
    const pending = path.split("/")
    while (pending.length) {
        const part = pending.shift()!
        if (!part || part === ".") continue
        if (part === "..") {
            at = posix.dirname(at)
            // Fora da montagem, a pasta de cima é a da imagem, e pode não ser a do caminho escrito no Compose.
            if (!mountOf(at)) return null
            continue
        }
        const next = posix.join(at, part)
        const mount = mountOf(next)
        const link = mount?.source && next !== mount.target ? `${mount.source}${next.slice(mount.target.length)}` : ""
        if (!Object.hasOwn(links, link)) {
            at = next
            continue
        }
        if (++hops > LINK_HOPS) return null
        const target = links[link]!
        if (target.startsWith("/")) at = "/"
        pending.unshift(...target.split("/"))
    }
    const mount = mountOf(at)
    return mount?.source ? `${mount.source}${at.slice(mount.target.length)}` : (mount?.source ?? null)
}

const PAGE = /\.(?:html?|css|svg|md)$/i

/** O que os serviços montam do worktree por bind: a conexão pode estar num arquivo de lá, como a de um migrador. */
function mountedFiles({ config, links, files, mounts, mountLinks }: IsolationInput, root: string): { blockers: string[]; texts: FileText[] } {
    const shown = (path: string) => path.slice(root.length + 1) || "a raiz do projeto"
    const sources = Object.entries(config.services ?? {}).flatMap(([service, value]) => (value.volumes ?? []).flatMap(({ type, source = "", target = "" }) => (type === "bind" && staysInside(source, root, links) ? [{ service, value, source, target }] : [])))
    const paths = new Set(sources.flatMap(({ source }) => Object.keys(files).filter((path) => path === source || path.startsWith(`${source}/`))))
    const listed = (items: readonly string[]) => `${items.slice(0, 3).map(shown).join(", ")}${items.length > 3 ? ` e mais ${items.length - 3}` : ""}`
    const inner = sources.map((item) => ({
        ...item,
        links: Object.keys(mountLinks).filter((path) => path.startsWith(`${item.source}/`)).map((path) => ({ path, file: checkedFile(`${item.target}${path.slice(item.source.length)}`, item.value, mountLinks) })),
    }))
    // `./migration.md:/etc/app/migration.toml`, ou um link com outro nome: é pelo nome de lá que a aplicação escolhe como ler.
    const isPage = (path: string) => PAGE.test(path) && inner.every(({ source, target, links: found }) => (path !== source || PAGE.test(target)) && found.every((link) => link.file !== path || PAGE.test(link.path)))
    const lost = inner.flatMap(({ service, source, links: found }) => {
        const names = found.filter((link) => link.file === null).map((link) => link.path)
        return names.length ? [`O serviço ${service} monta ${shown(source)}, e dentro do container estes links levam a um lugar que o Opex não confere e que pode ter a conexão da produção: ${listed(names)}. Troque cada link pelo arquivo ou aponte-o para dentro do que é montado.`] : []
    })
    return {
        blockers: [...lost, ...sources.flatMap(({ service, source }) => {
            const unread = Object.hasOwn(mounts, source) ? mounts[source]! : [source]
            if (!unread.length) return []
            return [`O serviço ${service} monta ${shown(source)}, e não foi possível conferir a conexão em ${listed(unread)} (arquivo binário, maior que 64 KB, sem permissão ou pasta com mais de 500 arquivos). Monte só os arquivos de texto necessários e entregue a conexão por uma variável do ambiente de teste ou por secrets ou configs.`]
        })],
        texts: [...paths].map((path) => ({ label: `arquivo ${shown(path)}`, text: plainText(files[path]!), raw: files[path]!, page: PAGE.test(path), plain: !isPage(path) })),
    }
}

/** Variáveis de cada serviço ao rodar e ao construir: o Dockerfile pode usar o banco já no build, como numa migração. */
export const composeEnvs = (config: IsolationConfig) => {
    const services = Object.values(config.services ?? {})
    return { runtime: services.map((service) => textEnv(service.environment)), build: services.map((service) => textEnv(service.build?.args)) }
}

const unique = (items: string[]) => [...new Set(items)].sort()

export function checkIsolation(input: IsolationInput): IsolationReport {
    const { config, production, productionFiles, databaseKeys } = input
    const blockers: string[] = []
    const services = Object.entries(config.services ?? {})
    if (!services.length) blockers.push("A configuração do Compose não tem serviços para publicar.")

    const root = posix.normalize(input.worktreePath)

    for (const [name, service] of services) {
        if (service.container_name) blockers.push(`O serviço ${name} usa container_name fixo: remova-o do Compose para o ambiente não disputar o container com outro.`)
        if (service.network_mode === "host") blockers.push(`O serviço ${name} usa a rede do host e abriria portas fora da reservada.`)
        for (const port of service.ports ?? []) {
            if (port.published !== undefined && String(port.published) !== "" && String(port.published) !== String(input.port)) blockers.push(`O serviço ${name} publica a porta ${port.published}, diferente da reservada (${input.port}). Use a variável de porta da central.`)
        }
        for (const volume of service.volumes ?? []) {
            if (volume.type === "bind" && !staysInside(volume.source ?? "", root, input.links)) blockers.push(`O serviço ${name} monta uma pasta do servidor fora do ambiente de teste.`)
        }
        if (service.volumes_from?.some((from) => from.startsWith("container:"))) blockers.push(`O serviço ${name} usa os volumes de um container de fora do ambiente de teste.`)
    }
    for (const [key, volume] of Object.entries(config.volumes ?? {})) {
        const problem = volume && volumeProblem(key, volume, input.composeProject)
        if (problem) blockers.push(problem)
    }

    const delivered = composeFiles(input, root)
    const mounted = mountedFiles(input, root)
    blockers.push(...delivered.blockers, ...mounted.blockers)
    const texts = [...delivered.texts, ...mounted.texts]

    const { runtime, build: buildArgs } = composeEnvs(config)
    const environments = [input.fileEnv, ...runtime]
    const inTexts = (items: readonly FileText[]) => items.flatMap((item) => fileEnvs(item).flatMap((env) => databasesOf(env, databaseKeys)).map((database) => ({ ...database, key: item.label })))
    const declared = [...environments.flatMap((env) => databasesOf(env, databaseKeys)), ...inTexts(delivered.texts)]
    const databases = [...declared, ...inTexts(mounted.texts)]
    const buildDatabases = buildArgs.flatMap((env) => databasesOf(env, databaseKeys))
    const productionEnvs = [...production.map((container) => container.env), ...productionFiles]
    const known = productionEnvs.flatMap((env) => databasesOf(env, databaseKeys))
    const unconfirmed = unique(production.filter(({ env }) => !declaresNoDatabase(env) && !databasesOf(env, databaseKeys).length).map((container) => container.name))
    const isLive = (item: Database) => !item.service && known.some((other) => !other.service && sameDatabase(item, other))
    const keysWhere = (test: (item: Database) => boolean) => unique([...databases.filter(test).map((item) => item.key), ...buildDatabases.filter(test).map((item) => `${item.key} (build.args do Compose)`)])
    const service = keysWhere((item) => item.service === true)
    if (service.length) blockers.push(`O banco em ${service.join(", ")} vem do arquivo de serviços do Postgres, que o Opex não lê: informe o nome dele na URL ou em PGDATABASE, sem PGSERVICE nem ?service=.`)
    const liveService = unique(known.filter((item) => item.service).map((item) => item.key))
    if (liveService.length && (databases.length || buildDatabases.length)) blockers.push(`O banco da produção em ${liveService.join(", ")} vem do arquivo de serviços do Postgres, que o Opex não lê, e não dá para garantir que o de teste é outro. Na produção, informe o nome dele na URL ou em PGDATABASE, sem PGSERVICE nem ?service=.`)
    const unclearName = keysWhere((item) => item.ambiguous === true && item.kind === "other")
    if (unclearName.length) blockers.push(`O nome do banco em ${unclearName.join(", ")} depende do cliente que lê a URL: informe-o só no caminho, como em postgresql://servidor/teste, sem ?dbname= nem ?database=.`)
    const unclear = keysWhere((item) => item.ambiguous === true && item.kind === "redis")
    if (unclear.length) blockers.push(`O índice do Redis em ${unclear.join(", ")} depende do cliente que lê a URL: informe-o só no caminho, como em redis://servidor:6379/1, sem ?db=.`)
    const same = keysWhere((item) => !item.ambiguous && isLive(item))
    if (same.length) blockers.push(`Banco igual ao da produção em ${same.join(", ")}: informe um banco de teste com outro nome (no Redis, outro índice).`)
    const ofRedis = (item: Database) => item.kind === "redis" || /redis|valkey/i.test(item.key)
    const names: ProductionNames = { databases: new Set(known.filter((item) => item.name && !ofRedis(item)).map((item) => item.name)), redisIndexes: new Set(known.filter(ofRedis).map((item) => item.name)), marked: databaseKeys }
    const problemIn = (text: string, { page, plain }: FileText) => (page ? fileProblem(text, names, true) : null) ?? (page && !plain ? null : fileProblem(text, names))
    const found = texts.filter(({ label }) => !same.includes(label)).map((item) => ({ label: item.label, problem: problemIn(item.text, item) ?? (item.raw === item.text ? null : problemIn(item.raw, item)) }))
    const filesWith = (problem: FileProblem) => unique(found.filter((item) => item.problem === problem).map((item) => item.label))
    const cited = filesWith("name")
    if (cited.length) blockers.push(`O conteúdo de ${cited.join(", ")} cita o nome do banco da produção: troque-o pelo do banco de teste. Se não for a conexão, use um arquivo em JSON, YAML ou CHAVE=valor, em que o Opex distingue o campo do banco, ou uma variável do ambiente de teste.`)
    const byUser = filesWith("user")
    if (byUser.length) blockers.push(`O conteúdo de ${byUser.join(", ")} tem uma conexão sem o nome do banco, e nela o Postgres usa o nome do usuário, que é igual ao do banco da produção: informe o banco de teste no arquivo, em database (ou PGDATABASE). Só name não basta: pode ser o rótulo da conexão.`)
    const open = filesWith("reference")
    if (open.length) blockers.push(`O banco em ${open.join(", ")} depende de uma referência (como \${VARIAVEL}) ou de uma etiqueta do YAML, que o Opex não resolve e pode levar ao da produção: escreva no arquivo o nome do banco de teste, em database (ou PGDATABASE) ou na URL.`)
    // Uma URI num arquivo montado pode ser só um exemplo: não diz qual banco o serviço usa.
    if (!declared.length && !input.noDatabase) blockers.push('Nenhuma variável de banco foi reconhecida: marque qual delas aponta para o banco ou a opção "Este projeto não usa banco".')
    if (!production.length) {
        // Os arquivos não bastam: podem ter mudado depois que a produção subiu.
        if (!input.noProduction) blockers.push('Nenhum container da produção foi encontrado, e não dá para confirmar o banco que ela usa: vincule a produção em Ambientes ou marque "Este projeto não tem produção".')
    } else if ((databases.length || buildDatabases.length) && unconfirmed.length) blockers.push(`O banco que a produção usa em execução não foi reconhecido em ${unconfirmed.join(", ")}, e não dá para garantir que o de teste é outro. Marque a variável que aponta para o banco ou, no Compose de lá, declare em cada um desses serviços o nome do banco em DATABASE_NAME (OPEX_SEM_BANCO=1 nos que não usam banco, como um proxy) e recrie os containers.`)

    const databaseNames = new Set([...databases, ...buildDatabases].map((item) => item.key))
    const shared = unique(
        [...environments, ...buildArgs].flatMap((env) =>
            Object.entries(env)
                .filter(([key, value]) => value.trim() && !databaseNames.has(key) && SERVICE_KEY.test(key) && productionEnvs.some((other) => other[key] === value))
                .map(([key]) => key),
        ),
    )
    return { blockers: [...new Set(blockers)], shared }
}
