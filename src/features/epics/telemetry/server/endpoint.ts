import { isLoopbackHost } from "@/features/agentic/preview-host"
import { BASE_PATH } from "@/lib/base-path"

/** Endereço público de uma rota do Opex para o servidor de uma aplicação; `null` = não configurado (ou só acessível desta máquina). */
export function publicEndpoint(path: string, env: Record<string, string | undefined> = process.env): string | null {
    for (const key of ["APP_URL", "NEXT_PUBLIC_APP_URL"]) {
        try {
            const url = new URL(env[key]?.trim() ?? "")
            if (/^https?:$/.test(url.protocol) && !isLoopbackHost(url.hostname)) return `${url.origin}${BASE_PATH}${path}`
        } catch {
            // Sem valor ou fora do formato: tenta a próxima.
        }
    }
    return null
}
