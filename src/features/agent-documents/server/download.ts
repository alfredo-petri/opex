import { DomainError } from "@/lib/api/route"
import { agentFileDownloadUrl, auditAgentFileRead, finalizePending, getAgentFile, urlTtl } from "./store"

/**
 * Download do cartão de arquivo do chat (OPE-222): a URL assinada (Endpoint público da Storage S3) é gerada na
 * hora do clique, então o cartão continua funcionando depois que a URL do turno venceu. Só o dono (as rotas
 * ficam em `/api/agent-files`, fora do portal).
 */

/** Ferramenta registrada na auditoria de leitura do download pelo cartão. */
export const CHAT_DOWNLOAD_TOOL = "chat-download"

export async function agentFileDownload(id: string, actorId: string): Promise<{ url: string; expiraEm: string }> {
    const doc = await finalizePending(await getAgentFile(id))
    if (doc.status !== "ready") throw new DomainError(409, "O arquivo ainda não foi enviado: tente de novo em instantes", "AGENT_FILE_PENDING")
    const ttl = await urlTtl()
    const url = await agentFileDownloadUrl(doc, ttl.seconds)
    await auditAgentFileRead(actorId, [doc], CHAT_DOWNLOAD_TOOL)
    return { url, expiraEm: ttl.expiresAt.toISOString() }
}

/** URL assinada da miniatura: só PNG pronto (a prévia do currículo ou do `gerar_pdf`); o resto é 404. */
export async function agentFileThumbnailUrl(id: string): Promise<{ url: string; maxAgeSeconds: number }> {
    const doc = await getAgentFile(id)
    if (doc.status !== "ready" || doc.mimeType !== "image/png") throw new DomainError(404, "Miniatura não encontrada", "AGENT_FILE_NOT_FOUND")
    const ttl = await urlTtl()
    return { url: await agentFileDownloadUrl(doc, ttl.seconds), maxAgeSeconds: Math.max(0, Math.min(300, ttl.seconds - 60)) }
}
