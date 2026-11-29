/** @vitest-environment happy-dom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useEventStream } from '@/features/agentic/hooks/useEventStream'
import { clearTimelineCache, readTimelineCache } from '@/features/agentic/timeline-cache'
import type { TimelineItem } from '@/features/agentic/timeline'
import type { WorkbenchEvent, WorkbenchStreamLine } from '@/features/agentic/types'

/**
 * OPE-188: a cada conexão o stream só ao vivo (`?live=1`) abre na hora e o histórico vem em páginas JSON
 * (`?history=1&after=N&limit=L`). A primeira página pinta a tela sem esperar a mesa inteira; o ao vivo fica na
 * fila até o histórico acabar (nada se perde, nem os eventos transitórios); a saída aparece mesmo com o stream
 * preso (inspeção de rede); a já vista aparece na hora ao voltar; a reconexão não pisca o vazio.
 * `fetch` mockado por URL (sem rede).
 */

const ts = '2026-11-26T12:00:00.000Z'
const notice = (message: string, seq: number): WorkbenchEvent => ({ type: 'notice', level: 'info', message, seq, ts }) as WorkbenchEvent
const URL_A = '/api/agentic/workbenches/w1/events'
const page = (after: number) => `${URL_A}?history=1&after=${after}&limit=300`

interface Stream {
  url: string
  push: (...lines: WorkbenchStreamLine[]) => void
  close: () => void
}
interface History {
  url: string
  resolve: (events: WorkbenchEvent[], lastSeq: number, more?: boolean) => void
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
          resolve: (events, lastSeq, more = false) => resolve(new Response(JSON.stringify({ success: true, data: { events, lastSeq, more } }), { status: 200 })),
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

const messages = (timeline: { items: { kind: string }[] }) => timeline.items.filter((item) => item.kind === 'notice').map((item) => (item as { message?: string }).message)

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
  it('abre o ao vivo e a primeira página do histórico em paralelo', async () => {
    renderHook(() => useEventStream('w1', URL_A))
    await waitFor(() => expect(histories).toHaveLength(1))
    await waitFor(() => expect(streams).toHaveLength(1))
    expect(histories[0]!.url).toBe(page(0))
    expect(streams[0]!.url).toBe(`${URL_A}?live=1`)
  })

  it('regressão: o stream preso (inspeção de rede) não segura a saída — ela aparece só com o histórico', async () => {
    const { result } = renderHook(() => useEventStream('w1', URL_A))
    expect(result.current.timeline.loaded).toBe(false)
    await waitFor(() => expect(histories).toHaveLength(1))
    act(() => histories[0]!.resolve([notice('a', 1), notice('b', 2)], 2))
    // O stream abre mas nunca entrega nada.
    await waitFor(() => expect(messages(result.current.timeline)).toEqual(['a', 'b']))
    expect(result.current.timeline.loaded).toBe(true)
  })

  it('F1 regressão: a primeira página pinta a tela antes de o resto do histórico chegar', async () => {
    const { result } = renderHook(() => useEventStream('w1', URL_A))
    await waitFor(() => expect(histories).toHaveLength(1))
    act(() => histories[0]!.resolve([notice('a', 1), notice('b', 2)], 2, true))
    await waitFor(() => expect(histories).toHaveLength(2))
    // A segunda página continua de onde a primeira parou e ainda não voltou: o começo já está na tela.
    expect(histories[1]!.url).toBe(page(2))
    await waitFor(() => expect(messages(result.current.timeline)).toEqual(['a', 'b']))
    expect(result.current.timeline.loaded).toBe(true)
    act(() => histories[1]!.resolve([notice('c', 3)], 3))
    await waitFor(() => expect(messages(result.current.timeline)).toEqual(['a', 'b', 'c']))
  })

  it('F2 regressão: o ao vivo publicado enquanto o histórico carrega (inclusive transitórios) chega, sem repetir o gravado', async () => {
    const { result } = renderHook(() => useEventStream('w1', URL_A))
    await waitFor(() => expect(streams).toHaveLength(1))
    await waitFor(() => expect(histories).toHaveLength(1))
    const tool: WorkbenchEvent = { type: 'tool', id: 't1', name: 'bash', state: 'running', input: 'ls', seq: 2, ts } as WorkbenchEvent
    act(() =>
      streams[0]!.push(
        { type: 'live-from', seq: 2 },
        { type: 'tool-progress', id: 't1', output: 'parcial', ts } as WorkbenchStreamLine,
        { type: 'pr-watch-step', checkId: 'c1', prNumber: 7, level: 'info', text: 'Lendo o PR', ts } as WorkbenchStreamLine,
        notice('b', 2),
        notice('c', 3),
        { type: 'reasoning', ts } as WorkbenchStreamLine,
      ),
    )
    await new Promise((resolve) => setTimeout(resolve, 40))
    act(() => histories[0]!.resolve([notice('a', 1), tool, notice('b', 2)], 2))
    await waitFor(() => expect(messages(result.current.timeline)).toEqual(['a', 'b', 'c']))
    const toolItem = result.current.timeline.items.find((item): item is Extract<TimelineItem, { kind: 'tool' }> => item.kind === 'tool')
    expect(toolItem?.output).toBe('parcial')
    expect(result.current.timeline.items.some((item) => item.kind === 'pr-watch')).toBe(true)
    expect(result.current.timeline.reasoning).toBe(true)
    // Depois de soltar a fila, o ao vivo segue direto.
    act(() => streams[0]!.push(notice('d', 4)))
    await waitFor(() => expect(messages(result.current.timeline)).toEqual(['a', 'b', 'c', 'd']))
  })

  it('F2: o histórico ficou antes do live-from — lê as páginas que faltam antes de soltar a fila', async () => {
    const { result } = renderHook(() => useEventStream('w1', URL_A))
    await waitFor(() => expect(histories).toHaveLength(1))
    act(() => histories[0]!.resolve([notice('a', 1)], 1))
    await waitFor(() => expect(messages(result.current.timeline)).toEqual(['a']))
    act(() => streams[0]!.push({ type: 'live-from', seq: 3 }, notice('d', 4)))
    await waitFor(() => expect(histories).toHaveLength(2))
    expect(histories[1]!.url).toBe(page(1))
    act(() => histories[1]!.resolve([notice('b', 2), notice('c', 3)], 3))
    await waitFor(() => expect(messages(result.current.timeline)).toEqual(['a', 'b', 'c', 'd']))
  })

  it('F3 regressão: com saída guardada e o histórico antes do live-from, a guardada fica até o buraco ser lido (não retrocede)', async () => {
    const first = renderHook(() => useEventStream('w1', URL_A))
    await waitFor(() => expect(histories).toHaveLength(1))
    act(() => histories[0]!.resolve([notice('a', 1), notice('b', 2), notice('c', 3)], 3))
    await waitFor(() => expect(messages(first.result.current.timeline)).toEqual(['a', 'b', 'c']))
    first.unmount()

    const second = renderHook(() => useEventStream('w1', URL_A))
    await waitFor(() => expect(streams).toHaveLength(2))
    await waitFor(() => expect(histories).toHaveLength(2))
    // O ao vivo já disse de onde começa (seq 3); a primeira leitura parou no 1.
    act(() => streams[1]!.push({ type: 'live-from', seq: 3 }, notice('d', 4)))
    await new Promise((resolve) => setTimeout(resolve, 20))
    act(() => histories[1]!.resolve([notice('a', 1)], 1))
    await waitFor(() => expect(histories).toHaveLength(3))
    expect(histories[2]!.url).toBe(page(1))
    await new Promise((resolve) => setTimeout(resolve, 40))
    // A página do buraco está pendente: a saída guardada continua inteira na tela.
    expect(messages(second.result.current.timeline)).toEqual(['a', 'b', 'c'])
    act(() => histories[2]!.resolve([notice('b', 2), notice('c', 3)], 3))
    await waitFor(() => expect(messages(second.result.current.timeline)).toEqual(['a', 'b', 'c', 'd']))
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
    // Uma página chegou e há mais: a tela continua com a saída guardada (troca só no fim do histórico).
    act(() => histories[1]!.resolve([notice('a', 1)], 1, true))
    await waitFor(() => expect(histories).toHaveLength(3))
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(messages(second.result.current.timeline)).toEqual(['a'])
    act(() => histories[2]!.resolve([notice('b', 2)], 2))
    await waitFor(() => expect(messages(second.result.current.timeline)).toEqual(['a', 'b']))
  })

  it('reconexão: refaz o histórico e o ao vivo sem piscar o vazio', async () => {
    const { result } = renderHook(() => useEventStream('w1', URL_A))
    await waitFor(() => expect(histories).toHaveLength(1))
    act(() => histories[0]!.resolve([notice('a', 1)], 1))
    await waitFor(() => expect(streams).toHaveLength(1))
    act(() => streams[0]!.push({ type: 'live-from', seq: 1 }, notice('b', 2)))
    await waitFor(() => expect(messages(result.current.timeline)).toEqual(['a', 'b']))
    act(() => streams[0]!.close())
    // Reconecta depois de 3 s.
    await waitFor(() => expect(histories).toHaveLength(2), { timeout: 5000 })
    await waitFor(() => expect(streams).toHaveLength(2))
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(messages(result.current.timeline)).toEqual(['a', 'b'])
    act(() => histories[1]!.resolve([notice('a', 1), notice('b', 2), notice('c', 3)], 3))
    await waitFor(() => expect(messages(result.current.timeline)).toEqual(['a', 'b', 'c']))
  }, 10_000)

  it('falha de uma página: tenta de novo em 3 s sem apagar a saída exibida', async () => {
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
