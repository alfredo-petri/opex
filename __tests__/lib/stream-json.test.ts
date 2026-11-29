import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchStreamJson } from '@/lib/stream-json'

/** OPE-188: o JSON inicial de um stream (página do histórico ou retrato) tem prazo e respeita o cancelamento. */

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** `fetch` que nunca responde, mas rejeita quando o sinal aborta (como o do navegador). */
const hanging = () =>
  vi.fn(
    (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('abortado', 'AbortError')))),
  )

describe('fetchStreamJson', () => {
  it('devolve os dados da resposta ApiResponse', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: { lines: [1] } }), { status: 200 })))
    await expect(fetchStreamJson<{ lines: number[] }>('/x')).resolves.toEqual({ lines: [1] })
  })

  it('erro do servidor vira Error com a mensagem', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: false, error: 'Mesa de trabalho não encontrada' }), { status: 404 })))
    await expect(fetchStreamJson('/x')).rejects.toThrow('Mesa de trabalho não encontrada')
  })

  it('prazo: a página que não responde é abortada no tempo limite (o cliente tenta de novo)', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', hanging())
    const result = fetchStreamJson('/x', { timeoutMs: 20_000 })
    const settled = expect(result).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(20_000)
    await settled
  })

  it('cancelamento de quem pediu aborta a busca', async () => {
    vi.stubGlobal('fetch', hanging())
    const controller = new AbortController()
    const result = fetchStreamJson('/x', { signal: controller.signal })
    controller.abort()
    await expect(result).rejects.toThrow()
  })
})
