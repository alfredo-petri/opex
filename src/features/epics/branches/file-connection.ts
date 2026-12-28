import { parse as parseToml } from "smol-toml"
import { type Document, isCollection, isMap, isNode, isPair, isScalar, isSeq, type Node, parseAllDocuments, Scalar, visit } from "yaml"

/**
 * O arquivo que o Compose entrega por `secrets` ou `configs` escolhe um banco da produção (OPE-290)? Módulo puro. As URIs
 * conhecidas são lidas em `isolation.ts`; aqui entram os campos dos formatos reconhecidos (JSON, YAML, `CHAVE=valor`, INI,
 * TOML e configuração de proxy). Nos demais, não dá para saber o que o nome significa, e basta ele aparecer. Referência a
 * outro valor não é resolvida: num campo que escolhe banco, ela também impede a publicação.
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
    /** Os do grupo e, em `credentials` e afins, os do objeto de fora, que completam a conexão. */
    near?: readonly Field[]
    /** Diretivas de um proxy: `user` ali é o do processo. */
    proxy?: boolean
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

const DATABASE_NAME = /^(?:bd|banco)$|db(?:name)?$|database(?:name)?$|catalog$/
const ADDRESS_WITH_NAME = /:\/\/[^/\s?]*\/[^?\s]/
const POSTGRES_WITH_NAME = /(?:postgres|cockroach)[\w+.-]*:\/\/[^/\s?]*\/[^?\s]/i
const POSTGRES_ADDRESS = /(?:postgres|cockroach)[\w+.-]*:\/\//i
const EMPTY = /^\s*(?:~|null|nil|none|undefined|""|''|#.*)?\s*$/i
const SECRET_WORD = /^(?:pg|db)?(?:pass|passwd|password|pwd|senha)$/
const CREDENTIALS = /^(?:auth|authentication|credentials?|credenciais|login)$/i
/** Serviços com servidor e usuário que não são banco. */
const OTHER_SERVICE = /^(?:e?mail|mailer|smtp|imap|pop3?|s?ftp|ssh|ldap|amqp|rabbit|rabbitmq|mqtt|kafka|nats|proxy|s3|minio|elastic|elasticsearch)$/
const ADDRESS_WORD = /^(?:url|uri|dsn|connection|conexao)$/

/** Valor que só se conhece ao executar: variável, modelo, comando ou leitura do ambiente. */
const REFERENCE_BLOCK = /\$\{[^{}\n]{0,200}\}|\$\([^()\n]{0,200}\)|\{\{[^{}\n]{0,200}\}\}|<%[^%\n]{0,200}%>|#\{[^{}\n]{0,200}\}|%\([^()\n]{0,200}\)s?|\{\$[^{}\n]{0,200}\}|\{env\.[^{}\n]{0,200}\}/g
const REFERENCE = /\$[\w{(]|\{\{|<%|#\{|%[a-z_]\w{0,100}%|`[\w./-]{1,100}\s|process\.env|os\.environ|getenv|^\s*@\w+@\s*$/i
const BASED_ADDRESS = /^\s*\$\w+\/([^\s/?;]+)\/?(?:[?;]|\s*$)/

/** O que não diz o banco: usuário e servidor da conexão e endereços da web. */
const NOT_A_NAME = /(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|mariadb|sqlserver|rediss?|valkeys?):\/\/[^\s"'`<>/?;]*|(?:https?|wss?):\/\/[^\s"'`<>,;]+|(?<![^\s"'`])[^\s"'`]*@(?:tcp|unix)\([^)\s]*\)/gi
/** As que `isolation.ts` já compara, no texto do arquivo e nos valores lidos (`fileUris`). */
const KNOWN_URI = /(?<![\w+.-])(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|mariadb|sqlserver|rediss?|valkeys?):\/\/[^\s"'`<>]*/gi
/** Conexão de esquema que o Opex não lê (menos os que não são de banco), do JDBC ou do driver de MySQL do Go. */
const CONNECTION = /(?<![\w+.-])(?!(?:https?|wss?|amqps?|smtps?|tcp|udp|unix|file|s3|s?ftp|ssh|git|ldaps?|kafka|nats|fastcgi|h2c):)[a-z][\w+.-]*:\/\/|\bjdbc:|@(?:tcp|unix)\(/i
const DATABASE_URI = new RegExp(`${CONNECTION.source.split("|\\bjdbc:")[0]}[^\\s"'\`<>]*`, "gi")
/** Endereço do driver de MySQL do Go, com o banco no fim. */
const GO_ADDRESS = /(?<![^\s"'`=])[^\s"'`=]*@(?:tcp|unix)\([^)\s]*\)\/?([^\s"'`?]*)/gi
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

/** De quem é o campo quando o objeto mistura conexões: `REPORTS_DB_USER` é de `reports`; `DB_USER` e `PGDATABASE`, da principal. */
function ownerOf(key: string): string {
    const words = wordsOf(key)
    const rest = words.slice(0, words.at(-1) === "name" && USER_WORD.test(words.at(-2) ?? "") ? -2 : -1)
    return rest.filter((word) => !DATABASE_WORD.test(word)).join(" ")
}

const mentionsDatabase = (items: readonly string[], names: ProductionNames) => items.some((item) => names.marked.includes(item) || wordsOf(item).some((word) => DATABASE_WORD.test(word)))

/** `database`, `dbname`, `DB_NAME`. Só `name`, mesmo em `postgres`, pode ser o rótulo da conexão, que o cliente ignora. */
function namesDatabase(key: string): boolean {
    const words = wordsOf(key.split(".").at(-1) ?? "")
    const last = words.at(-1) ?? ""
    return DATABASE_NAME.test(last) || (/^(?:name|nome)$/.test(last) && DATABASE_WORD.test(words.at(-2) ?? ""))
}

/** Sem o nome do banco, os clientes do Postgres usam o do usuário, e a seção pode não dizer que é um Postgres. */
function defaultsToUser(group: Group, key: string, names: ProductionNames): boolean {
    const { path, proxy } = group
    const trail = [...path, key]
    if (trail.some((item) => NOT_LIBPQ.test(item.toLowerCase()))) return false
    const owner = ownerOf(key)
    const fields = (group.near ?? group.fields).filter((field) => ownerOf(field.key) === owner)
    if (fields.some(({ key: other, value }) => !EMPTY.test(value) && !partOf(other) && (names.marked.includes(other) || namesDatabase(other) || POSTGRES_WITH_NAME.test(value)))) return false
    if (mentionsDatabase(trail, names)) return true
    if (proxy) return false
    const section = path.filter((item) => !CREDENTIALS.test(item)).at(-1) ?? ""
    if ([...wordsOf(section), ...owner.split(" ")].some((word) => OTHER_SERVICE.test(word)) && !fields.some((field) => /postgres|^5432$/i.test(field.value))) return false
    // `APP_USER` e `APP_PASSWORD` são um login qualquer; só com o servidor é que formam uma conexão.
    return fields.some((field) => POSTGRES_ADDRESS.test(field.value) || (partOf(field.key) === "other" && !OPTION.test(wordsOf(field.key).join("")) && (!owner || !SECRET_WORD.test(wordsOf(field.key).at(-1) ?? ""))))
}

interface Target {
    /** Nomes da produção com que o valor se compara. */
    names: ReadonlySet<string>
    /** O campo é o usuário de uma conexão sem o nome do banco. */
    user?: boolean
}

/** Por grupo e chave: um HTML minificado tem milhares de campos na mesma linha, e cada um olharia todos os outros. */
const targets = new WeakMap<Group, Map<string, Target | null>>()

/** Com o que o valor deste campo se compara; `null` se ele não escolhe banco. */
function targetOf(group: Group, key: string, names: ProductionNames): Target | null {
    const known = targets.get(group) ?? new Map<string, Target | null>()
    targets.set(group, known)
    if (!known.has(key)) known.set(key, findTarget(group, key, names))
    return known.get(key)!
}

function findTarget(group: Group, key: string, names: ProductionNames): Target | null {
    const { path, fields } = group
    const words = wordsOf(key)
    const last = words.at(-1) ?? ""
    const ofDatabases = { names: names.databases }
    if ([...path, key].some((item) => REDIS_WORD.test(item.toLowerCase()))) return /^(?:db|database|index|indice)$/.test(last) ? { names: names.redisIndexes } : null

    const part = partOf(key)
    if (part === "user" && defaultsToUser(group, key, names)) return { names: names.databases, user: true }
    if (part) return null
    if (DATABASE_WORD.test(last)) return ofDatabases
    if (words.some((word) => TUNING_WORD.test(word))) return null
    if (mentionsDatabase([...path, key], names)) return ofDatabases
    // `{ host, name }`: pode ser a conexão de um banco, e nada diz que não é.
    if (!/^(?:name|nome)$/.test(last)) return null
    const prefix = words.slice(0, -1).join(" ")
    const beside = fields.filter((field) => partOf(field.key) && wordsOf(field.key).slice(0, -1).join(" ") === prefix).map((field) => wordsOf(field.key).at(-1) ?? "")
    const signed = beside.some((word) => USER_WORD.test(word) || SECRET_WORD.test(word))
    return signed || (beside.some((word) => !/^(?:port|porta)$/.test(word)) && !path.some((item) => SERVICES.test(item))) ? ofDatabases : null
}

/** Toda referência vira `$x`: o que há dentro dela (espaços, `/`, `}`) não atrapalha a leitura do resto. */
const markReferences = (text: string) => text.replace(REFERENCE_BLOCK, "$$x").replace(REFERENCE_BLOCK, "$$x")

/** O banco do endereço vem de uma referência? Usuário, senha e servidor podem vir. */
function addressIsOpen(text: string, names: ProductionNames): boolean {
    const uris = text.match(DATABASE_URI) ?? []
    const open = uris.some((uri) => {
        const known = /^(?:redis|valkey)/i.test(uri) ? names.redisIndexes : names.databases
        const [location = ""] = uri.slice(uri.indexOf("://") + 3).split(/[?;]/, 1)
        const at = location.lastIndexOf("@")
        const slash = location.indexOf("/", at + 1)
        const path = slash < 0 ? "" : location.slice(slash + 1)
        if (!known.size) return false
        const server = location.slice(at + 1)
        if (!/^(?:postgres|cockroach)/i.test(uri)) return REFERENCE.test(path || server)
        // No Postgres, a query também escolhe: `?dbname=`, o usuário no lugar do nome ou os parâmetros que uma referência trouxer.
        const params = new URLSearchParams(uri.split("?").slice(1).join("&"))
        if ([...params.keys()].some((key) => REFERENCE.test(key))) return true
        const name = path || params.get("dbname") || params.get("database")
        const user = at > 0 ? location.slice(0, at).split(":")[0]! : ""
        return REFERENCE.test(name || [user, server, ...["user", "host", "service"].flatMap((key) => params.getAll(key))].join(" "))
    })
    return open || (names.databases.size > 0 && [...text.matchAll(GO_ADDRESS)].some((match) => REFERENCE.test(match[1] ?? "")))
}

const pairsOf = (text: string): Field[] => [...text.replace(AUTHORITY, " ").replace(FLAG, "$1=").matchAll(PAIR)].map((match) => ({ key: match[1]!, value: match[2]! }))

/** Os campos `chave=valor` dentro de um texto. */
function inlineGroup(group: Group, key: string, text: string): Group {
    const fields = pairsOf(text)
    // `host=h user=app`, sem mais nada, é uma conexão do libpq.
    const parts = fields.length ? pairsOf(`${key}=${text}`).map((pair) => partOf(pair.key)) : []
    return { path: [...group.path, key, ...(parts.includes("user") && parts.includes("other") ? ["dsn"] : [])], fields, proxy: group.proxy }
}

/** Por que o conteúdo pode levar ao banco da produção: o nome dele, o usuário no lugar do nome ou um valor que o Opex não conhece. */
export type FileProblem = "name" | "user" | "reference"

function pairProblems(group: Group, key: string, value: string, marked: string, names: ProductionNames): FileProblem[] {
    const inline = inlineGroup(group, key, value)
    const open = inlineGroup(group, key, marked)
    return [...inline.fields.flatMap((pair) => citedBy(inline, pair, names)), ...open.fields.flatMap((pair) => (isOpen(open, pair, names) ? (["reference"] as const) : []))]
}

/**
 * `postgresql://h/app;teste` numa diretiva: o `;` que sobrou é parte do nome (`;chave=valor` é outro campo). Partido em
 * palavras, ele viraria outro banco; `isolation.ts` já compara o nome inteiro (`fileUris`), então aqui ele sai.
 */
const withoutJoinedName = (value: string) => value.replace(KNOWN_URI, (uri) => uri.replace(/(?<=\/)[^/?;{}\\]*(?:\\?[;{}][^=/?;{}\\]+(?=\\?[;{}?]|$))+/g, " "))

function citedBy(group: Group, { key, value }: Field, names: ProductionNames): FileProblem[] {
    const target = targetOf(group, key, names)
    return target && cites(group.proxy ? withoutJoinedName(value) : value, target.names) ? [target.user ? "user" : "name"] : []
}

/** O valor (com as referências marcadas) deixa em aberto o banco que o campo escolhe. */
function isOpen(group: Group, { key, value }: Field, names: ProductionNames): boolean {
    const target = targetOf(group, key, names)
    // `$remote_user` num log do proxy não é a conexão de um banco.
    if (!target?.names.size || (target.user && group.proxy)) return false
    // Endereços e campos dentro do valor têm conferência própria: neles, senha e servidor podem ser referências.
    const rest = value.replace(DATABASE_URI, " ").replace(GO_ADDRESS, " ").replace(NOT_A_NAME, " ").replace(PAIR, " ")
    return REFERENCE.test(rest)
}

function fieldProblems(group: Group, field: Field, names: ProductionNames): FileProblem[] {
    const { key, value } = field
    const marked = markReferences(value)
    const problems = citedBy(group, field, names)
    const unread = value.replace(KNOWN_URI, " ")
    if (CONNECTION.test(unread) && cites(unread.replace(OTHER_AUTHORITY, " "), names.databases)) problems.push("name")
    // `url=${BASE}/producao`: a base pode ser o servidor do banco.
    const tail = ADDRESS_WORD.test(wordsOf(key).at(-1) ?? "") ? BASED_ADDRESS.exec(marked)?.[1]?.toLowerCase() : undefined
    if (tail !== undefined && ([...group.path, key].some((item) => REDIS_WORD.test(item.toLowerCase())) ? names.redisIndexes : names.databases).has(tail)) problems.push("name")
    // O nome também pode ser a chave: `databases: { producao: { … } }`.
    const trail = [...group.path, key]
    if (trail.some((item, index) => names.databases.has(item.toLowerCase()) && trail.slice(0, index).some((before) => wordsOf(before).some((word) => DATABASE_WORD.test(word))))) problems.push("name")
    if (isOpen(group, { key, value: marked }, names) || addressIsOpen(marked, names)) problems.push("reference")
    problems.push(...pairProblems(group, key, value, marked, names))
    // Arquivo dentro do arquivo, como num ConfigMap.
    const inner = value.trim()
    if (inner.includes("\n")) problems.push(...contentProblems(inner, names))
    else if (/^[{[]/.test(inner)) problems.push(...groupProblems(jsonGroups(inner) ?? [], names))
    return problems
}

/** `{ name: "PGDATABASE", value: "x" }` */
function assignmentOf(value: unknown): Field[] {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return []
    const item = value as Record<string, unknown>
    const key = item.name ?? item.key
    return typeof key === "string" && item.value !== undefined && item.value !== null && typeof item.value !== "object" ? [{ key, value: String(item.value) }] : []
}

function groupsOf(value: object, path: readonly string[], outer: readonly Field[] = [], listed = false): Group[] {
    // A posição na lista não é nome de campo.
    const entries: [string, unknown][] = Array.isArray(value) ? value.map((item) => ["", item]) : Object.entries(value)
    const fields = entries.flatMap(([key, item]) => (item === null || typeof item === "object" ? [] : [{ key, value: String(item) }]))
    // `["--database", "app"]`: o valor está no item seguinte.
    if (Array.isArray(value) && fields.length > 1) fields.push({ key: "", value: fields.map((field) => field.value).join(" ") })
    // Numa lista de variáveis, uma explica a outra (`PGHOST` ao lado de `PGUSER`).
    if (Array.isArray(value)) fields.push(...value.flatMap(assignmentOf))
    else if (!listed) fields.push(...assignmentOf(value))
    const near = CREDENTIALS.test(path.at(-1) ?? "") ? [...fields, ...outer] : fields
    return [{ path, fields, near }, ...entries.flatMap(([key, item]) => (item !== null && typeof item === "object" ? groupsOf(item, key ? [...path, key] : path, fields, Array.isArray(value)) : []))]
}

function jsonGroups(text: string): Group[] | null {
    try {
        const value: unknown = JSON.parse(text)
        return value !== null && typeof value === "object" ? groupsOf(value, []) : null
    } catch {
        return null
    }
}

const STANDARD_TAG = /^(?:!|tag:yaml\.org,2002:(?:str|int|float|bool|null|map|seq|set|omap|pairs|timestamp|merge))$/
const isCustom = (node: unknown): node is Node => isNode(node) && Boolean(node.tag) && !STANDARD_TAG.test(node.tag!)

/** Campos de uma conexão que não a levam a outro lugar. */
const DETAIL_WORD = /^(?:driver|dialect|adapter|client|engine|scheme|protocol|schema|charset|encoding|sslmode|options|params)$/

/**
 * O mapa etiquetado é uma conexão que diz o banco? Só com campos conhecidos de conexão: qualquer outro (`variable`, `docs`)
 * pode ser de onde a etiqueta tira o nome, e o resto seria só acompanhamento.
 */
function statesDatabase(value: unknown): boolean {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false
    const fields = Object.entries(value).map(([key, item]: [string, unknown]) => ({ key, item, last: wordsOf(key).at(-1) ?? "" }))
    const isPart = ({ key, item }: (typeof fields)[number]) => partOf(key) !== null && item !== null && typeof item !== "object"
    const known = fields.every((field) => {
        const detail = DETAIL_WORD.test(field.last) || wordsOf(field.key).some((word) => TUNING_WORD.test(word))
        return detail || ((field.item === null || typeof field.item !== "object") && (isPart(field) || namesDatabase(field.key) || ADDRESS_WORD.test(field.last) || field.item === null))
    })
    return (
        known &&
        fields.some(({ key, item, last }) => {
            if (item === null || typeof item === "object" || EMPTY.test(String(item))) return false
            if (namesDatabase(key)) return fields.some(isPart)
            return ADDRESS_WORD.test(last) && CONNECTION.test(String(item)) && ADDRESS_WITH_NAME.test(String(item))
        })
    )
}

/**
 * O que uma etiqueta própria (`!Connection`, `!Join`) pode esconder; os campos de dentro são lidos à parte, como os outros.
 * Num campo de banco, a lista e o mapa que não é claramente uma conexão com o nome do banco contam como referência.
 */
function taggedGroups(document: Document.Parsed): Group[] {
    const groups: Group[] = []
    visit(document, {
        Node: (_, node, ancestors) => {
            if (!isCustom(node)) return
            const value: unknown = node.toJS(document)
            // `!Postgres { … }`: a própria etiqueta diz que é um banco.
            if (wordsOf(node.tag!).some((word) => DATABASE_WORD.test(word))) groups.push(...groupsOf({ [node.tag!]: value }, []))
            if (!isCollection(node)) return
            // `!Connection [servidor, banco]`: a posição não diz qual é o banco.
            if (isSeq(node)) groups.push({ path: ["database"], fields: node.items.flatMap((item) => (isScalar(item) && !REFERENCE.test(String(item.value)) ? [{ key: "", value: String(item.value) }] : [])) })
            if (statesDatabase(value)) return
            const pairs = ancestors.filter(isPair)
            const parent = ancestors.filter(isMap).at(-1)
            const beside = (parent?.items ?? []).flatMap((pair) => (isScalar(pair.value) ? [{ key: String(pair.key), value: String(pair.value.value) }] : []))
            groups.push({ path: pairs.slice(0, -1).map((pair) => String(pair.key)), fields: [...beside, { key: String(pairs.at(-1)?.key ?? ""), value: "$x" }] })
        },
    })
    return groups
}

const YAML_KEY = /^(?:<<|[\p{L}\p{N}_.$/@*:~+-]*)$/u

function yamlGroups(text: string, anyKey = false): Group[] | null {
    try {
        // Só texto: `0123` e `1e3` são nomes, não números.
        const documents = parseAllDocuments(text, { schema: "failsafe", logLevel: "silent" })
        if (!Array.isArray(documents) || documents.some((item) => item.errors.length)) return null
        const tagged = documents.flatMap(taggedGroups)
        const literal = tagged.length || documents.some((item) => item.warnings.length) ? documents.map((item): unknown => item.toJS()) : []
        // `!env NOME`: a etiqueta própria diz de onde ler o valor, e o texto é só o endereço dele.
        const reference = (node: Node) => Object.assign(new Scalar("$x"), { anchor: isScalar(node) ? node.anchor : undefined })
        for (const item of documents) visit(item, { Node: (_, node) => (isCustom(node) && isScalar(node) ? reference(node) : undefined) })
        // O documento só com comentários, como o texto depois do cabeçalho, não tem campos.
        const values = [...literal, ...documents.map((item): unknown => item.toJS())].filter((item) => item !== "")
        if (!values.length || !values.every((item) => item !== null && typeof item === "object")) return null
        const groups = values.flatMap((item) => groupsOf(item as object, []))
        // Chave que não parece nome pode ser texto de outro formato que o YAML aceitou por acaso.
        return anyKey || groups.every((group) => [...group.path, ...group.fields.map((field) => field.key)].every((key) => YAML_KEY.test(key))) ? [...groups, ...tagged] : null
    } catch {
        return null
    }
}

/** Todos os textos do YAML, já sem os escapes. As chaves não importam: aqui só se procuram endereços. */
function yamlTexts(text: string): string[] {
    const texts: string[] = []
    try {
        const documents = parseAllDocuments(text, { schema: "failsafe", logLevel: "silent" })
        for (const item of Array.isArray(documents) ? documents : []) {
            visit(item, {
                Scalar: (_, node) => {
                    const value = String(node.value)
                    // Sem aspas não há escapes nem outro arquivo dentro: as quebras são só espaço, e reler custaria uma leitura por linha.
                    texts.push(node.type === "PLAIN" ? value.replaceAll("\n", " ") : value)
                },
            })
        }
    } catch {
        // O que não é YAML só é comparado como está no arquivo.
    }
    return texts
}

/** O valor pode ocupar várias linhas (`"""`), e só um leitor de TOML sabe a que campo ele pertence. */
function tomlGroups(text: string): Group[] | null {
    try {
        const groups = groupsOf(parseToml(text, { integersAsBigInt: "asNeeded" }), [])
        return groups.some((group) => group.fields.length) ? groups : null
    } catch {
        return null
    }
}

/** `.env`, INI e TOML simples. Uma linha fora do formato tira o arquivo dele. */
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

/** Os dois leitores: `nome=1e3` é o nome `1e3` num `.env` e o número 1000 em TOML. */
function keyValueGroups(text: string): Group[] | null {
    const groups = [...(tomlGroups(text) ?? []), ...(assignmentGroups(text) ?? [])]
    return groups.length ? groups : null
}

const PROXY = /(?:^|[;{}])\s*(?:server_name|proxy_pass|reverse_proxy|ProxyPass|<VirtualHost|use_backend|default_backend)\s+\S/im
/** Diretivas que passam uma variável adiante: o nome dela vem antes do valor. */
const SETTER = /^(?:set|env|setenv|\w+_param)$/i

/**
 * Uma diretiva: o `;` e as chaves entre aspas ou depois de `\` são do argumento. A aspa que abre no meio da palavra só vale
 * sem espaço até a que fecha, e nenhuma passa da linha: uma solta não pode esconder a diretiva seguinte.
 */
const STATEMENT = /(?:(?<![^\s;{}])(["'])(?:\\.|(?!\1)[^\\\r\n])*\1|(["'])(?:\\.|(?!\2)[^\\\s])*\2|\\.|[^;{}\r\n])+/g

/** Nginx, Caddy, Apache e HAProxy: `diretiva argumentos`. */
function proxyGroups(text: string): Group[] | null {
    // As chaves das referências não são blocos.
    const lines = markReferences(text.replace(/(^|\s)#.*$/gm, "$1"))
    if (!PROXY.test(lines)) return null
    const fields = (lines.match(STATEMENT) ?? []).flatMap((statement): Field[] => {
        const [directive = "", ...args] = statement.trim().split(/\s+/)
        // A linha inteira também: num bloco de script, os campos são `banco="x"`.
        const fields = [{ key: "", value: statement.trim() }, { key: directive, value: args.join(" ") }]
        return SETTER.test(directive) && args.length > 1 ? [...fields, { key: args[0]!, value: args.slice(1).join(" ") }] : fields
    })
    return [{ path: [], fields, proxy: true }]
}

const groupProblems = (groups: readonly Group[], names: ProductionNames): FileProblem[] => groups.flatMap((group) => group.fields.flatMap((field) => fieldProblems(group, field, names)))

/** Linha que separa o cabeçalho (YAML ou TOML) do texto de uma página. */
const RULER = /^(?:---|\+\+\+|\.\.\.)[ \t]*$/m
const FENCE = /^[ \t]*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)^[ \t]*\1[ \t]*$/gm
const ELEMENT = /<(script|pre|code)\b[^>]*>([\s\S]*?)<\/\1>|<!--([\s\S]*?)-->/gi
const XML_ELEMENT = /<([\w.:-]+)(?:\s[^<>]*)?>\s*([^<>\s][^<>]*)<\/\1>/g
const XML_TAG = /<[\w.:-]+\s[^<>]*>/g

/** `<database>x</database>` e `<property name="database" value="x">` */
function xmlFields(text: string): Field[] {
    const attribute = (tag: string, name: RegExp) => name.exec(tag)?.[1]
    return [
        ...[...text.matchAll(XML_ELEMENT)].map((match) => ({ key: match[1]!, value: match[2]! })),
        ...[...text.matchAll(XML_TAG)].flatMap(([tag]) => {
            const key = attribute(tag, /\s(?:name|key)=["']([^"']+)["']/)
            const value = attribute(tag, /\s(?:value|content)=["']([^"']+)["']/)
            return key && value ? [{ key, value }] : []
        }),
    ]
}

/** Os campos no meio do texto de uma página. Cada linha é um grupo: juntar as distantes faria de qualquer texto uma conexão. */
function looseGroups(text: string): Group[] {
    const lines = text.split("\n").map(pairsOf)
    return [...lines, xmlFields(text)].filter((fields) => fields.length).map((fields) => ({ path: [], fields }))
}

function looseProblems(text: string, names: ProductionNames): FileProblem[] {
    const cited = looseGroups(text).flatMap((group) => group.fields.flatMap((field) => citedBy(group, field, names)))
    const open = looseGroups(markReferences(text)).some((group) => group.fields.some((field) => isOpen(group, field, names)))
    const connections = text.replace(KNOWN_URI, " ").split(/[\s"'`<>]+/).filter((word) => CONNECTION.test(word))
    if (connections.some((word) => cites(word.replace(OTHER_AUTHORITY, " "), names.databases))) cited.push("name")
    return open ? [...cited, "reference"] : cited
}

/**
 * Página, estilo ou documentação: o nome solto é texto comum, mas a extensão não garante como a aplicação lê o arquivo, e
 * os campos contam onde estiverem: no conteúdo todo, no cabeçalho, num bloco de código ou no meio do texto.
 */
function pageProblems(content: string, names: ProductionNames): FileProblem[] {
    const { sections, parts } = pageParts(content)
    const header = !sections[0] && sections.length > 2 ? contentProblems(sections[1]!, names) : []
    return [...header, ...parts.flatMap((part) => contentProblems(part, names, true))]
}

function pageParts(content: string): { sections: string[]; parts: string[] } {
    const text = content.replace(/\r\n/g, "\n").trimStart()
    const sections = text.split(RULER)
    const parts = [...sections, ...text.split(/\n[ \t]*\n/), ...[...text.matchAll(FENCE)].map((match) => match[2]!), ...[...text.matchAll(ELEMENT)].map((match) => match[2] ?? match[3] ?? "")]
    return { sections, parts: [...new Set(parts)] }
}

const knownGroups = (content: string) => jsonGroups(content) ?? keyValueGroups(content) ?? yamlGroups(content) ?? proxyGroups(content)

function contentProblems(text: string, names: ProductionNames, page = false): FileProblem[] {
    const content = text.replace(/^\uFEFF/, "")
    const groups = knownGroups(content)
    if (groups) return groupProblems(groups, names)
    // `"log level": info` não parece nome, mas o documento pode ser YAML, e os outros campos dele contam.
    const fields = groupProblems(yamlGroups(content, true) ?? [], names)
    const marked = markReferences(content)
    if (page) return [...fields, ...looseProblems(content, names), ...(addressIsOpen(marked, names) ? (["reference"] as const) : [])]
    const open = addressIsOpen(marked, names) || pairProblems({ path: [], fields: [] }, "", content, marked, names).includes("reference")
    return [...fields, ...(cites(content, names.databases) ? (["name"] as const) : []), ...(open ? (["reference"] as const) : [])]
}

function contentUris(text: string): string[] {
    const valuesOf = (groups: readonly Group[]) => groups.flatMap((group) => group.fields.map((field) => field.value))
    const fields = jsonGroups(text) ?? keyValueGroups(text)
    // No proxy, o `;` que fecha a diretiva não faz parte do endereço.
    const values = fields ? valuesOf(fields) : [...yamlTexts(text), ...valuesOf(proxyGroups(text) ?? [])]
    return [...new Set(values)].flatMap((value) => {
        const inner = value.trim()
        return [...(value.match(KNOWN_URI) ?? []), ...(inner.includes("\n") || /^[{[]/.test(inner) ? contentUris(inner) : [])]
    })
}

/** As URIs como a aplicação as recebe: no texto do arquivo, a linha continuada (`\`) e os escapes escondem parte delas. */
export function fileUris(text: string, page = false): string[] {
    return [...new Set([text, ...(page ? pageParts(text).parts : [])].flatMap(contentUris))]
}

/** O problema mais concreto do conteúdo, ou `null`. Numa página (`page`), o nome do banco solto no texto não conta. */
export function fileProblem(text: string, names: ProductionNames, page = false): FileProblem | null {
    const found = page ? pageProblems(text, names) : contentProblems(text, names)
    return (["name", "user", "reference"] as const).find((problem) => found.includes(problem)) ?? null
}
