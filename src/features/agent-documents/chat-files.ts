/**
 * Cartão de arquivo no chat dos agentes (OPE-222, porte do ZC-30 do Zaturno CRM). Módulo PURO.
 *
 * As ferramentas de documentos devolvem o envelope `arquivo { id, nome, tamanho, paginas, tipo, previaId }` (no
 * topo do resultado ou em cada item de uma lista). No chat (Agente Opex e conversa com um rotineiro), o runtime
 * guarda a referência na parte da ferramenta e entrega ao modelo o resultado sem as URLs assinadas, com a
 * instrução de não escrever link. Fora do chat (execuções dos rotineiros, MCP do dono) o resultado segue inteiro.
 */

/** Arquivo entregue na conversa: só o necessário para o cartão (nunca a chave do storage nem a URL assinada). */
export interface AgentFileCardRef {
    id: string
    nome: string
    tamanho: number | null
    paginas: number | null
    tipo: string
    /** Prévia PNG (currículo ou `gerar_pdf` com prévia), para a miniatura do cartão. */
    previaId: string | null
}

export const CHAT_FILE_INSTRUCTION = "O arquivo já aparece para a pessoa como cartão na conversa, com o botão de baixar. Não escreva link, URL nem caminho do arquivo; só comente o conteúdo."
export const CHAT_FILES_INSTRUCTION = "Os arquivos já aparecem para a pessoa como cartões na conversa, com o botão de baixar. Não escreva link, URL nem caminho dos arquivos; só comente o conteúdo."

/** Texto no lugar de uma URL assinada que escapou num campo qualquer. */
export const OMITTED_LINK = "[link omitido]"

const OBJECT_ID = /^[a-f0-9]{24}$/
const SIGNED_URL = /X-Amz-(Signature|Credential)=/i
/** Campos de download removidos da saída enviada ao modelo. */
const URL_KEYS = new Set(["url", "expiraEm"])

/** Envelope de arquivo a partir dos campos do catálogo (resultado das ferramentas). */
export function fileEnvelopeOf(file: { id: string; nome: string; tamanho?: number | null; paginas?: number | null; tipo?: string | null; previaId?: string | null }): AgentFileCardRef {
    return { id: file.id, nome: file.nome, tamanho: file.tamanho ?? null, paginas: file.paginas ?? null, tipo: file.tipo ?? "application/pdf", previaId: file.previaId ?? null }
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value)
const numberOrNull = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null)

/** Cartão a partir de um envelope (`data.arquivo`); id fora do catálogo (não ObjectId) ou sem nome → `null`. */
export function cardOf(data: unknown): AgentFileCardRef | null {
    if (!isRecord(data)) return null
    const arquivo = data.arquivo
    if (!isRecord(arquivo) || typeof arquivo.id !== "string" || !OBJECT_ID.test(arquivo.id) || typeof arquivo.nome !== "string" || !arquivo.nome) return null
    return {
        id: arquivo.id,
        nome: arquivo.nome,
        tamanho: numberOrNull(arquivo.tamanho),
        paginas: numberOrNull(arquivo.paginas),
        tipo: typeof arquivo.tipo === "string" && arquivo.tipo ? arquivo.tipo : "application/pdf",
        previaId: typeof arquivo.previaId === "string" && OBJECT_ID.test(arquivo.previaId) ? arquivo.previaId : null,
    }
}

/** Cartões do resultado: o envelope do topo e o de cada item das listas do topo (um cartão por arquivo, sem repetir). */
export function fileCardsOf(output: unknown): AgentFileCardRef[] {
    if (!isRecord(output)) return []
    const cards: AgentFileCardRef[] = []
    const push = (card: AgentFileCardRef | null) => {
        if (card && !cards.some((item) => item.id === card.id)) cards.push(card)
    }
    push(cardOf(output))
    for (const value of Object.values(output)) if (Array.isArray(value)) value.forEach((item) => push(cardOf(item)))
    return cards
}

/** Resultado sem `url`/`expiraEm` em qualquer nível; texto com cara de URL assinada vira `[link omitido]`. */
export function withoutDownloadUrls(value: unknown): unknown {
    if (typeof value === "string") return SIGNED_URL.test(value) ? OMITTED_LINK : value
    if (Array.isArray(value)) return value.map(withoutDownloadUrls)
    if (!isRecord(value)) return value
    return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => (URL_KEYS.has(key) ? [] : [[key, withoutDownloadUrls(item)]])))
}

/** Teto padrão do texto enviado ao modelo (o mesmo `MAX_TOOL_OUTPUT_CHARS` do runtime do chat). */
export const CHAT_FILE_OUTPUT_MAX = 30_000
export const CHAT_FILE_CLIPPED_NOTE = "[resultado cortado: peça menos itens ou um item por id]"

/**
 * Texto enviado ao modelo quando há arquivo: o cartão já aparece na conversa, então sem URL nem caminho. Como no
 * ZC-30, o JSON é cortado ANTES de a instrução entrar: ela fica sempre no fim, fora do trecho sujeito ao corte, e o
 * texto inteiro cabe em `max`.
 */
export function chatFileModelOutput(output: unknown, cards: readonly AgentFileCardRef[], max = CHAT_FILE_OUTPUT_MAX): string {
    const instruction = cards.length > 1 ? CHAT_FILES_INSTRUCTION : CHAT_FILE_INSTRUCTION
    const json = JSON.stringify(withoutDownloadUrls(output), null, 2) ?? "null"
    const budget = Math.max(0, max - instruction.length - 2)
    const body = json.length > budget ? `${json.slice(0, Math.max(0, budget - CHAT_FILE_CLIPPED_NOTE.length - 1))}\n${CHAT_FILE_CLIPPED_NOTE}` : json
    return `${body}\n\n${instruction}`
}

/** Saída da ferramenta para o chat: com cartões, o texto sem URL; sem cartões, `null` (o runtime segue igual). */
export function chatFileResult(output: unknown, max = CHAT_FILE_OUTPUT_MAX): { cards: AgentFileCardRef[]; modelOutput: string } | null {
    const cards = fileCardsOf(output)
    return cards.length ? { cards, modelOutput: chatFileModelOutput(output, cards, max) } : null
}

/** Tamanho do arquivo em pt-BR (KB/MB). */
export function fileSizeLabel(bytes: number | null): string {
    if (!bytes) return ""
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
    return `${(bytes / (1024 * 1024)).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`
}

/** Linha de detalhes do cartão: "tamanho · páginas · PDF". */
export function fileCardDetails(file: Pick<AgentFileCardRef, "tamanho" | "paginas" | "tipo">): string {
    const kind = file.tipo === "application/pdf" ? "PDF" : (file.tipo.split("/").at(-1) ?? "").toUpperCase()
    return [fileSizeLabel(file.tamanho), file.paginas ? `${file.paginas} ${file.paginas === 1 ? "página" : "páginas"}` : null, kind || null].filter(Boolean).join(" · ")
}
