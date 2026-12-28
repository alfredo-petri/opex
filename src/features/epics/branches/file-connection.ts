import { parseAllDocuments } from "yaml"

/**
 * O arquivo que o Compose entrega por `secrets` ou `configs` escolhe um banco da produção (OPE-290)? Módulo puro. As URIs
 * conhecidas são lidas em `isolation.ts`; aqui entram os campos dos formatos reconhecidos (JSON, YAML, `CHAVE=valor`, INI,
 * TOML e configuração de proxy). Nos demais, não dá para saber o que o nome significa, e basta ele aparecer.
 */

export interface ProductionNames {
    /** Nomes de banco, em minúsculas. */
    databases: ReadonlySet<string>
    redisIndexes: ReadonlySet<string>
    /** Variáveis que o dono marcou como banco. */
    marked: readonly string[]
}

interface Field {
    key: string
    value: string
}

/** Campos do mesmo objeto (ou da mesma seção), com o caminho até ele. */
interface Group {
    path: readonly string[]
    fields: readonly Field[]
}

const DATABASE_WORD = /^(?:bd|pg|dsn)$|^db|db$|database|banco|mongo|postgres|sql|datasource|catalog/
const REDIS_WORD = /redis|valkey/
const USER_WORD = /^(?:pg|db)?user(?:name)?$|^(?:usuario|login)$/
const PART_WORD = /^(?:pg|db)?(?:hosts?|hostname|hostaddr|port|pass|password)$|^(?:servers?|addr|address|endpoint|porta|pass|passwd|pwd|senha)$/
const TUNING_WORD = /^(?:max|min|timeout|size|limit|version|ttl|retry|retries|interval|pool|ssl|tls)$/
/** Opções da conexão que citam nomes sem escolher o banco. */
const OPTION = /app(?:lication)?name$|^(?:authsource|replicaset)$/
/** Listas de um proxy: `{ name, host }` ali é um serviço, a menos que tenha usuário ou senha. */
const SERVICES = /^(?:http|services|routers|routes|upstreams|backends|proxies)$/i
/** Sem estes, a conexão sem nome de banco usa o que tem o nome do usuário (libpq). */
const NOT_LIBPQ = /mongo|mysql|maria|sqlserver|mssql/

/** O que não diz o banco: usuário e servidor da conexão e endereços da web. */
const NOT_A_NAME = /(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|mariadb|sqlserver|rediss?|valkeys?):\/\/[^\s"'`<>/?;]*|(?:https?|wss?):\/\/[^\s"'`<>,;]+|(?<![^\s"'`])[^\s"'`]*@(?:tcp|unix)\([^)\s]*\)/gi
/** As que `isolation.ts` já compara. */
const KNOWN_URI = /(?<![\w+.-])(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|mariadb|sqlserver|rediss?|valkeys?):\/\/[^\s"'`<>]*/gi
/** Conexão de esquema que o Opex não lê (menos os que não são de banco), do JDBC ou do driver de MySQL do Go. */
const CONNECTION = /(?<![\w+.-])(?!(?:https?|wss?|amqps?|smtps?|tcp|udp|unix|file|s3|s?ftp|ssh|git|ldaps?|kafka|nats|fastcgi|h2c):)[a-z][\w+.-]*:\/\/|\bjdbc:|@(?:tcp|unix)\(/i
const AUTHORITY = /(?<![\w+.-])[a-z][\w+.-]*:\/\/[^\s"'`<>/?;]*/gi
/** Igual, menos o do Postgres: lá o usuário pode ser o banco. */
const OTHER_AUTHORITY = /(?<![\w+.-])(?!postgres|cockroach)[a-z][\w+.-]*:\/\/[^\s"'`<>/?;]*/gi
/** `--database app` */
const FLAG = /(?<!\S)(--?[\w-]+)\s+(?=[^\s-])/g
/** `dbname=x`, `Database=x;` ou `"database": "x"` dentro de um valor. */
const PAIR = /(?<![\p{L}\p{N}_$.-])([\p{L}\p{N}_$.-]+)["'\\]*\s*[=:]\s*["'\\]*([^\s"'\\;,&?}]+)/gu

/** `databaseName`, `DATABASE_NAME` e `database.name` têm as mesmas palavras. */
const wordsOf = (key: string) =>
    key
        .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean)

function cites(text: string, names: ReadonlySet<string>): boolean {
    if (names.has(text.trim().toLowerCase())) return true
    const words = text.replace(NOT_A_NAME, " ").toLowerCase().split(/[^\p{L}\p{N}_$.-]+/u)
    return words.some((word) => names.has(word) || names.has(word.replace(/^[.-]+|[.-]+$/g, "")))
}

/** Servidor, usuário ou senha: a palavra que decide é a última (`dbHost`), ou a anterior a `name` (`db_user_name`). */
function partOf(key: string): "user" | "other" | null {
    const words = wordsOf(key)
    if (OPTION.test(words.join(""))) return "other"
    const last = (words.at(-1) === "name" ? words.at(-2) : words.at(-1)) ?? ""
    if (USER_WORD.test(last)) return "user"
    return PART_WORD.test(last) ? "other" : null
}

/** Nomes da produção com que o valor deste campo se compara; `null` se o campo não escolhe banco. */
function comparedWith({ path, fields }: Group, key: string, names: ProductionNames): ReadonlySet<string> | null {
    const isDatabase = (item: string) => names.marked.includes(item) || wordsOf(item).some((word) => DATABASE_WORD.test(word))
    const words = wordsOf(key)
    const last = words.at(-1) ?? ""
    if ([...path, key].some((item) => REDIS_WORD.test(item.toLowerCase()))) return /^(?:db|database|index|indice)$/.test(last) ? names.redisIndexes : null

    const ofDatabase = [...path, key].some(isDatabase)
    const part = partOf(key)
    if (part === "user" && ofDatabase && ![...path, key].some((item) => NOT_LIBPQ.test(item.toLowerCase()))) {
        const named = fields.some((field) => CONNECTION.test(field.value) || (!partOf(field.key) && (DATABASE_WORD.test(wordsOf(field.key).at(-1) ?? "") || (/^(?:name|nome)$/.test(wordsOf(field.key).at(-1) ?? "") && [...path, field.key].some(isDatabase)))))
        return named ? null : names.databases
    }
    if (part) return null
    if (DATABASE_WORD.test(last)) return names.databases
    if (words.some((word) => TUNING_WORD.test(word))) return null
    if (ofDatabase) return names.databases
    // `{ host, name }`: pode ser a conexão de um banco, e nada diz que não é.
    if (!/^(?:name|nome)$/.test(last)) return null
    const prefix = words.slice(0, -1).join(" ")
    const beside = fields.filter((field) => partOf(field.key) && wordsOf(field.key).slice(0, -1).join(" ") === prefix).map((field) => wordsOf(field.key).at(-1) ?? "")
    const signed = beside.some((word) => USER_WORD.test(word) || /^(?:pass|senha|pwd)/.test(word))
    return signed || (beside.some((word) => !/^(?:port|porta)$/.test(word)) && !path.some((item) => SERVICES.test(item))) ? names.databases : null
}

function fieldSelects(group: Group, { key, value }: Field, names: ProductionNames): boolean {
    const selects = (compared: ReadonlySet<string> | null, text: string) => compared !== null && cites(text, compared)
    if (selects(comparedWith(group, key, names), value)) return true
    const unread = value.replace(KNOWN_URI, " ")
    if (CONNECTION.test(unread) && cites(unread.replace(OTHER_AUTHORITY, " "), names.databases)) return true
    // O nome também pode ser a chave: `databases: { producao: { … } }`.
    const trail = [...group.path, key]
    if (trail.some((item, index) => names.databases.has(item.toLowerCase()) && trail.slice(0, index).some((before) => wordsOf(before).some((word) => DATABASE_WORD.test(word))))) return true

    const pairsOf = (text: string) => [...text.replace(AUTHORITY, " ").replace(FLAG, "$1=").matchAll(PAIR)].map((match) => ({ key: match[1]!, value: match[2]! }))
    const pairs = pairsOf(value)
    // `host=h user=app`, sem mais nada, é uma conexão do libpq.
    const parts = pairs.length ? pairsOf(`${key}=${value}`).map((pair) => partOf(pair.key)) : []
    const inline = { path: [...trail, ...(parts.includes("user") && parts.includes("other") ? ["dsn"] : [])], fields: pairs }
    if (pairs.some((pair) => selects(comparedWith(inline, pair.key, names), pair.value))) return true
    // Arquivo dentro do arquivo, como num ConfigMap.
    const inner = value.trim()
    return inner.includes("\n") ? selectsProduction(inner, names) : /^[{[]/.test(inner) && groupsSelect(jsonGroups(inner) ?? [], names)
}

function groupsOf(value: object, path: readonly string[]): Group[] {
    // A posição na lista não é nome de campo.
    const entries: [string, unknown][] = Array.isArray(value) ? value.map((item) => ["", item]) : Object.entries(value)
    const fields = entries.flatMap(([key, item]) => (item === null || typeof item === "object" ? [] : [{ key, value: String(item) }]))
    // `["--database", "app"]`: o valor está no item seguinte.
    if (Array.isArray(value) && fields.length > 1) fields.push({ key: "", value: fields.map((field) => field.value).join(" ") })
    const at = (name: string) => fields.find((field) => field.key === name)?.value
    const named = at("name") ?? at("key")
    const assigned = at("value")
    if (named !== undefined && assigned !== undefined) fields.push({ key: named, value: assigned })
    return [{ path, fields }, ...entries.flatMap(([key, item]) => (item !== null && typeof item === "object" ? groupsOf(item, key ? [...path, key] : path) : []))]
}

function jsonGroups(text: string): Group[] | null {
    try {
        const value: unknown = JSON.parse(text)
        return value !== null && typeof value === "object" ? groupsOf(value, []) : null
    } catch {
        return null
    }
}

const YAML_KEY = /^(?:<<|[\p{L}\p{N}_.$/@*:~+-]*)$/u

function yamlGroups(text: string): Group[] | null {
    try {
        // Só texto: `0123` e `1e3` são nomes, não números.
        const documents = parseAllDocuments(text, { schema: "failsafe", logLevel: "silent" })
        if (!Array.isArray(documents) || documents.some((item) => item.errors.length)) return null
        const values = documents.map((item): unknown => item.toJS())
        if (!values.length || !values.every((item) => item !== null && typeof item === "object")) return null
        const groups = values.flatMap((item) => groupsOf(item as object, []))
        // Chave que não parece nome é texto de outro formato que o YAML aceitou por acaso.
        return groups.every((group) => [...group.path, ...group.fields.map((field) => field.key)].every((key) => YAML_KEY.test(key))) ? groups : null
    } catch {
        return null
    }
}

/** `.env`, INI e TOML. Uma linha fora do formato tira o arquivo dele. */
function assignmentGroups(text: string): Group[] | null {
    const groups: { path: string[]; fields: Field[] }[] = [{ path: [], fields: [] }]
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim()
        if (!line || /^[#;]/.test(line)) continue
        const section = /^\[+([^[\]]+)\]+$/.exec(line)?.[1]
        if (section) {
            groups.push({ path: section.split("."), fields: [] })
            continue
        }
        const match = /^(?:export\s+)?([\p{L}\p{N}_.$-]+)\s*=\s*(.*)$/u.exec(line)
        if (!match) return null
        groups.at(-1)!.fields.push({ key: match[1]!, value: match[2]!.replace(/^(["'])(.*)\1$/, "$2") })
    }
    return groups.some((group) => group.fields.length) ? groups : null
}

const PROXY = /(?:^|[;{}])\s*(?:server_name|proxy_pass|reverse_proxy|ProxyPass|<VirtualHost|use_backend|default_backend)\s+\S/im
/** Diretivas que passam uma variável adiante: o nome dela vem antes do valor. */
const SETTER = /^(?:set|env|setenv|\w+_param)$/i

/** Nginx, Caddy, Apache e HAProxy: `diretiva argumentos`. */
function proxyGroups(text: string): Group[] | null {
    const lines = text.replace(/(^|\s)#.*$/gm, "$1")
    if (!PROXY.test(lines)) return null
    const fields = lines.split(/[;{}\r\n]+/).flatMap((statement): Field[] => {
        const [directive = "", ...args] = statement.trim().split(/\s+/)
        // A linha inteira também: num bloco de script, os campos são `banco="x"`.
        const fields = [{ key: "", value: statement.trim() }, { key: directive, value: args.join(" ") }]
        return SETTER.test(directive) && args.length > 1 ? [...fields, { key: args[0]!, value: args.slice(1).join(" ") }] : fields
    })
    return [{ path: [], fields }]
}

const groupsSelect = (groups: readonly Group[], names: ProductionNames): boolean => groups.some((group) => group.fields.some((field) => fieldSelects(group, field, names)))

export function selectsProduction(text: string, names: ProductionNames): boolean {
    const content = text.replace(/^\uFEFF/, "")
    const groups = jsonGroups(content) ?? assignmentGroups(content) ?? yamlGroups(content) ?? proxyGroups(content)
    return groups ? groupsSelect(groups, names) : cites(content, names.databases)
}
