/** @vitest-environment happy-dom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useEventStream } from '@/features/agentic/hooks/useEventStream'
import { clearTimelineCache, readTimelineCache } from '@/features/agentic/timeline-cache'
import type { WorkbenchEvent, WorkbenchStreamLine } from '@/features/agentic/types'

/**
 * OPE-188: cada conexão busca o histórico em JSON (`?history=1`) e depois abre o stream só com o ao vivo
 * (`?after=lastSeq`). A saída aparece com o histórico mesmo que o stream fique preso (inspeção de rede); a já
 * vista aparece na hora ao voltar e troca quando o histórico novo chega; a reconexão não pisca o vazio.
 * `fetch` mockado por URL (sem rede).
 */

const ts = '2026-11-26T12:00:00.000Z'
const notice = (message: string, seq: number): WorkbenchEvent => ({ type: 'notice', level: 'info', message, seq, ts }) as WorkbenchEvent
const URL_A = '/api/agentic/workbenches/w1/events'

interface Stream {
  url: string
  push: (...lines: WorkbenchStreamLine[]) => void
  close: () => void
}
interface History {
  url: string
  resolve: (events: WorkbenchEvent[], lastSeq: number) => void
  fail: (status: number) => void
}

let streams: Stream[] = []
let histories: History[] = []

function mockFetch() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('history=1')) {
      return new Promise<Response>((resolve) => {
        histories.push({
          url,
          resolve: (events, lastSeq) => resolve(new Response(JSON.stringify({ success: true, data: { events, lastSeq } }), { status: 200 })),
          fail: (status) => resolve(new Response(JSON.stringify({ success: false, error: 'falhou' }), { status })),
        })
      })
    }
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start: (value) => void (controller = value) })
    const encoder = new TextEncoder()
    streams.push({
      url,
      push: (...lines) => controller.enqueue(encoder.encode(lines.map((line) => `${JSON.stringify(line)}\n`).join(''))),
      close: () => controller.close(),
    })
    return new Response(body, { status: 200 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const messages = (timeline: { items: { kind: string }[] }) => timeline.items.map((item) => (item as { message?: string }).message)

beforeEach(() => {
  streams = []
  histories = []
  clearTimelineCache()
  mockFetch()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('useEventStream', () => {
  it('regressão: o stream preso (inspeção de rede) não segura a saída — ela aparece só com o histórico', async () => {
    const { result } = renderHook(() => useEventStream('w1', URL_A))
    expect(result.current.timeline.loaded).toBe(false)
    await waitFor(() => expect(histories).toHaveLength(1))
    expect(histories[0]!.url).toBe(`${URL_A}?history=1`)
    act(() => histories[0]!.resolve([notice('a', 1), notice('b', 2)], 2))
    // O stream abre mas nunca entrega nada.
    await waitFor(() => expect(messages(result.current.timeline)).toEqual(['a', 'b']))
    expect(result.current.timeline.loaded).toBe(true)
  })

  it('primeira visita: aplica o histórico e depois o ao vivo de after=lastSeq', async () => {
    const { result } = renderHook(() => useEventStream('w1', URL_A))
    await waitFor(() => expect(histories).toHaveLength(1))
    act(() => histories[0]!.resolve([notice('a', 1)], 7))
    await waitFor(() => expect(streams).toHaveLength(1))
    expect(streams[0]!.url).toBe(`${URL_A}?after=7`)
    await waitFor(() => expect(result.current.connected).toBe(true))
    act(() => streams[0]!.push(notice('b', 8), { type: 'ready' }))
    await waitFor(() => expect(messages(result.current.timeline)).toEqual(['a', 'b']))
  })

  it('regressão: voltar à mesa mostra a saída guardada na hora e troca quando o histórico novo chega', async () => {
    const first = renderHook(() => useEventStream('w1', URL_A))
    await waitFor(() => expect(histories).toHaveLength(1))
    act(() => histories[0]!.resolve([notice('a', 1)], 1))
    await waitFor(() => expect(messages(first.result.current.timeline)).toEqual(['a']))
    first.unmount()
    expect(readTimelineCache(URL_A)).not.toBeNull()

    // Remonta (troca de mesa e volta): nada de "Carregando a saída…".
    const second = renderHook(() => useEventStream('w1', URL_A))
    expect(second.result.current.timeline.loaded).toBe(true)
    expect(messages(second.result.current.timeline)).toEqual(['a'])
    await waitFor(() => expect(histories).toHaveLength(2))
    await new Promise((resolve) => setTimeout(resolve, 40))
    // O histórico ainda não chegou: a tela continua com a saída guardada (não apaga).
    expect(messages(second.result.current.timeline)).toEqual(['a'])
    act(() => histories[1]!.resolve([notice('a', 1), notice('b', 2)], 2))
    await waitFor(() => expect(messages(second.result.current.timeline)).toEqual(['a', 'b']))
  })

  it('reconexão: refaz o histórico, não pisca o vazio e continua do lastSeq do histórico (não do último seq ao vivo)', async () => {
    const { result } = renderHook(() => useEventStream('w1', URL_A))
    await waitFor(() => expect(histories).toHaveLength(1))
    act(() => histories[0]!.resolve([notice('a', 1)], 1))
    await waitFor(() => expect(streams).toHaveLength(1))
    act(() => streams[0]!.push(notice('b', 5)))
    await waitFor(() => expect(messages(result.current.timeline)).toEqual(['a', 'b']))
    act(() => streams[0]!.close())
    // Reconecta depois de 3 s pelo histórico.
    await waitFor(() => expect(histories).toHaveLength(2), { timeout: 5000 })
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(messages(result.current.timeline)).toEqual(['a', 'b'])
    act(() => histories[1]!.resolve([notice('a', 1), notice('b', 3), notice('c', 4)], 4))
    await waitFor(() => expect(streams).toHaveLength(2))
    expect(streams[1]!.url).toBe(`${URL_A}?after=4`)
    await waitFor(() => expect(messages(result.current.timeline)).toEqual(['a', 'b', 'c']))
  }, 10_000)

  it('falha do histórico: tenta de novo em 3 s sem apagar a saída exibida', async () => {
    const first = renderHook(() => useEventStream('w1', URL_A))
    await waitFor(() => expect(histories).toHaveLength(1))
    act(() => histories[0]!.resolve([notice('a', 1)], 1))
    await waitFor(() => expect(messages(first.result.current.timeline)).toEqual(['a']))
    first.unmount()

    const second = renderHook(() => useEventStream('w1', URL_A))
    await waitFor(() => expect(histories).toHaveLength(2))
    act(() => histories[1]!.fail(500))
    await waitFor(() => expect(histories).toHaveLength(3), { timeout: 5000 })
    expect(messages(second.result.current.timeline)).toEqual(['a'])
    expect(streams).toHaveLength(1)
    act(() => histories[2]!.resolve([notice('a', 1), notice('z', 2)], 2))
    await waitFor(() => expect(messages(second.result.current.timeline)).toEqual(['a', 'z']))
  }, 10_000)

  it('trocar de mesa no mesmo componente mostra a saída da outra (guardada ou carregando)', async () => {
    const { result, rerender } = renderHook(({ id }) => useEventStream(id, `/api/agentic/workbenches/${id}/events`), { initialProps: { id: 'w1' } })
    await waitFor(() => expect(histories).toHaveLength(1))
    act(() => histories[0]!.resolve([notice('a', 1)], 1))
    await waitFor(() => expect(messages(result.current.timeline)).toEqual(['a']))
    rerender({ id: 'w2' })
    expect(result.current.timeline.loaded).toBe(false)
    rerender({ id: 'w1' })
    expect(messages(result.current.timeline)).toEqual(['a'])
  })
})
