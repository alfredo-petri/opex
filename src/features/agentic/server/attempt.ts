import { randomUUID } from "node:crypto"
import { isMessageNotFoundError, isSessionNotFoundError } from "@opencode/client"
import { getOpencodeClient } from "@nandobfer/integracoes/modules/integrations/ia/ai/opencode-client"
import { BACKGROUND_REQUEST_TIMEOUT_MS } from "@/lib/ai/opencode-background"
import { probeReconnect, type ReconnectProbe } from "./reconnect"

export const attemptId = (since: number | null) => since === null ? `msg_${randomUUID().replaceAll("-", "")}` : null

/** O chat ao vivo pode acrescentar orientações depois da mensagem que iniciou a tentativa. */
export async function probeAttempt(sessionID: string, id: string | null | undefined, save: (since: number) => Promise<boolean>): Promise<ReconnectProbe> {
    const missing: ReconnectProbe = { outcome: "nothing", follow: false, message: "Não foi possível confirmar o envio desta tentativa. Use Tentar novamente" }
    if (!id) return missing
    let since: number
    try {
        const client = await getOpencodeClient()
        const message = await client.session.message.get({ sessionID, messageID: id }, { signal: AbortSignal.timeout(BACKGROUND_REQUEST_TIMEOUT_MS) })
        if (message?.type !== "user" || message.id !== id || !(message.time.created > 0)) return missing
        since = message.time.created
    } catch (error) {
        return isMessageNotFoundError(error) || isSessionNotFoundError(error) ? missing : { outcome: "transient", follow: false, message: null }
    }
    const probe = await probeReconnect(sessionID, since)
    if (probe.outcome === "nothing") return { ...probe, message: "A mensagem chegou ao OpenCode, mas não há execução ou resultado confirmado. Use Tentar novamente" }
    if (probe.follow && !await save(since)) return { outcome: "transient", follow: false, message: null }
    return probe
}
