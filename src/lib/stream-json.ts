import { unwrapApi } from "@/lib/api"
import type { ApiResponse } from "@/lib/types/api"

/** Prazo padrão do JSON inicial de um stream (histórico ou retrato). */
export const STREAM_JSON_TIMEOUT_MS = 20_000

/**
 * Busca o JSON inicial de um stream NDJSON (`?history=1` ou `?snapshot=1`, OPE-188), com prazo e com o
 * cancelamento de quem pediu. É uma resposta comum, de tamanho definido: inspeções de rede que seguram
 * streams (FortiGate, VPN) a entregam assim que termina. `url` já vem com o base path.
 */
export async function fetchStreamJson<T>(url: string, options: { signal?: AbortSignal; timeoutMs?: number; method?: "GET" | "POST" } = {}): Promise<T> {
    const controller = new AbortController()
    const abort = () => controller.abort()
    if (options.signal?.aborted) abort()
    options.signal?.addEventListener("abort", abort, { once: true })
    const timer = setTimeout(abort, options.timeoutMs ?? STREAM_JSON_TIMEOUT_MS)
    try {
        const res = await fetch(url, { method: options.method ?? "GET", signal: controller.signal, cache: "no-store" })
        const payload = (await res.json().catch(() => null)) as ApiResponse<T> | null
        if (!res.ok || !payload) throw new Error(payload?.error ?? `HTTP ${res.status}`)
        return unwrapApi(payload)
    } finally {
        clearTimeout(timer)
        options.signal?.removeEventListener("abort", abort)
    }
}
