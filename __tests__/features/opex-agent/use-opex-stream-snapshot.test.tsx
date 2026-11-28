/** @vitest-environment happy-dom */

import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useOpexStream } from '@/features/opex-agent/hooks/useOpexStream'

/**
 * OPE-188: o retrato da sessão vem também em JSON (`?snapshot=1`), em paralelo ao stream. Com o stream preso
 * (inspeção de rede), a resposta em andamento aparece pelo JSON; se o stream entregar antes, o JSON é descartado.
 */

const live = (id: string) => ({ id, parts: [], thinking: false, background: null })
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
const stuck = () => new Response(new ReadableStream<Uint8Array>({ start: () => undefined }), { status: 200 })
const snapshotJson = (id: string) => new Response(JSON.stringify({ success: true, data: { lines: [{ type: 'snapshot', status: 'running', live: live(id) }] } }), { status: 200 })

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('useOpexStream', () => {
  it('regressão: o stream preso não segura o retrato — a resposta em andamento aparece pelo JSON', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => (String(input).includes('snapshot=1') ? snapshotJson('m1') : stuck()))
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useOpexStream('s1'), { wrapper })
    await waitFor(() => expect(result.current.status).toBe('running'))
    expect(result.current.live?.id).toBe('m1')
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual(expect.arrayContaining([expect.stringContaining('/sessions/s1/stream?snapshot=1')]))
  })

  it('o stream entregou primeiro: o retrato em JSON que chega depois é descartado', async () => {
    let releaseJson!: () => void
    const encoder = new TextEncoder()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('snapshot=1')) {
        await new Promise<void>((resolve) => (releaseJson = resolve))
        return snapshotJson('antigo')
      }
      return new Response(
        new ReadableStream<Uint8Array>({
          start: (controller) => controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'snapshot', status: 'running', live: live('novo') })}\n`)),
        }),
        { status: 200 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useOpexStream('s1'), { wrapper })
    await waitFor(() => expect(result.current.live?.id).toBe('novo'))
    releaseJson()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(result.current.live?.id).toBe('novo')
  })
})
