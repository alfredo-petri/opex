/** @vitest-environment happy-dom */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook, waitFor } from '@testing-library/react'

/** Aba Build (N): o stream do log usa o subcaminho público (NEXT_PUBLIC_BASE_PATH). */

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('useBuildLogStream', () => {
  it('pede o log com o basePath na frente (regressão: atrás de proxy com prefixo o log não carregava)', async () => {
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/opex')
    const fetchMock = vi.fn(async () => ({ ok: false, body: null, status: 404, json: async () => null }) as unknown as Response)
    vi.stubGlobal('fetch', fetchMock)
    const { useBuildLogStream } = await import('@/features/agentic/hooks/useBuilds')
    renderHook(() => useBuildLogStream('w1', 'b1', { reset: vi.fn(), write: vi.fn() } as never))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const urls = fetchMock.mock.calls.map((call) => (call as unknown[])[0])
    expect(urls).toContain('/opex/api/agentic/workbenches/w1/builds/b1/log')
    expect(urls).toContain('/opex/api/agentic/workbenches/w1/builds/b1/log?snapshot=1')
  })

  it('OPE-290: com outra origem, lê o log do ambiente de teste do épico', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, body: null, status: 404, json: async () => null }) as unknown as Response)
    vi.stubGlobal('fetch', fetchMock)
    const { useBuildLogStream } = await import('@/features/agentic/hooks/useBuilds')
    renderHook(() => useBuildLogStream('env1', 'b1', { reset: vi.fn(), write: vi.fn() } as never, '/epics/e1/branches/p1/environment/builds'))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(fetchMock.mock.calls.map((call) => (call as unknown[])[0])).toContain('/api/epics/e1/branches/p1/environment/builds/b1/log')
  })

  it('OPE-188: o retrato em JSON desenha o log enquanto o stream está preso (inspeção de rede)', async () => {
    const snapshot = { type: 'snapshot', offset: 0, text: 'linha 1\nlinha 2\n', status: 'running', message: null, runUrl: null }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('snapshot=1')) return new Response(JSON.stringify({ success: true, data: { lines: [snapshot] } }), { status: 200 })
      // O stream abre e nunca entrega nada.
      return new Response(new ReadableStream<Uint8Array>({ start: () => undefined }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { useBuildLogStream } = await import('@/features/agentic/hooks/useBuilds')
    const sink = { reset: vi.fn(), write: vi.fn() }
    const { result } = renderHook(() => useBuildLogStream('w1', 'b1', sink))
    await waitFor(() => expect(result.current.view.loaded).toBe(true))
    expect(sink.reset).toHaveBeenCalledWith('linha 1\nlinha 2\n')
    expect(result.current.view.status).toBe('running')
  })
})
