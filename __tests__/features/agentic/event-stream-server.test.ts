import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchEvent, WorkbenchStreamLine } from '@/features/agentic/types'

/**
 * OPE-188: o stream da saída manda `reset`, escreve o histórico conforme o cursor lê, fecha com `ready` e
 * só então repassa o ao vivo. A mesa só tem a existência conferida (o DTO completo vem do `by-task`).
 */

type Listener = (event: WorkbenchEvent) => void

const mocks = vi.hoisted(() => ({
  listeners: [] as ((event: unknown) => void)[],
  history: [] as unknown[],
  stopped: { value: false },
  gate: { release: () => {}, wait: Promise.resolve() as Promise<void> },
  waitGate: false,
  exists: vi.fn(async () => undefined),
  getWorkbench: vi.fn(),
  calls: [] as string[],
  afters: [] as number[],
  currentSeq: 0,
}))

vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/features/agentic/server/hub', () => ({
  flushWorkbenchEvents: vi.fn(async () => {
    mocks.calls.push('flush')
  }),
  listWorkbenchEventsPage: vi.fn(async (_id: string, after: number, limit: number) => {
    mocks.calls.push(`list:${after}:${limit}`)
    return mocks.history.filter((item) => ((item as WorkbenchEvent).seq ?? 0) > after).slice(0, limit)
  }),
  currentWorkbenchSeq: vi.fn(async () => {
    mocks.calls.push('seq')
    return mocks.currentSeq
  }),
  subscribeWorkbench: (_id: string, listener: Listener) => {
    mocks.listeners.push(listener as (event: unknown) => void)
    return () => {
      mocks.listeners = mocks.listeners.filter((item) => item !== listener)
    }
  },
  streamWorkbenchEvents: async function* (_id: string, isOpen: () => boolean, after = 0) {
    mocks.afters.push(after)
    for (const [index, event] of mocks.history.filter((item) => ((item as WorkbenchEvent).seq ?? 0) > after).entries()) {
      if (!isOpen()) {
        mocks.stopped.value = true
        return
      }
      if (index === 1 && mocks.waitGate) await mocks.gate.wait
      yield event
    }
  },
}))
vi.mock('@/features/agentic/server/workflow', () => ({ assertWorkbenchExists: mocks.exists, getWorkbench: mocks.getWorkbench }))

import { DomainError } from '@/lib/api/route'
import { openWorkbenchStream, workbenchEventsResponse } from '@/features/agentic/server/stream'

const ts = '2026-11-26T12:00:00.000Z'
const notice = (seq: number): WorkbenchEvent => ({ type: 'notice', level: 'info', message: `n${seq}`, seq, ts })
const emit = (event: WorkbenchEvent) => mocks.listeners.forEach((listener) => listener(event))

async function readLines(response: Response, count: number): Promise<WorkbenchStreamLine[]> {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  const lines: WorkbenchStreamLine[] = []
  let buffer = ''
  while (lines.length < count) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const parts = buffer.split('\n')
    buffer = parts.pop() ?? ''
    for (const part of parts) if (part.trim()) lines.push(JSON.parse(part) as WorkbenchStreamLine)
  }
  reader.releaseLock()
  return lines
}

beforeEach(() => {
  mocks.listeners = []
  mocks.history = []
  mocks.stopped.value = false
  mocks.waitGate = false
  mocks.calls = []
  mocks.afters = []
  mocks.currentSeq = 0
  mocks.gate.wait = new Promise<void>((resolve) => (mocks.gate.release = resolve))
  vi.clearAllMocks()
})

describe('openWorkbenchStream', () => {
  it('reset → histórico → ao vivo da espera → ready → ao vivo, sem seq repetido', async () => {
    mocks.history = [notice(1), notice(2)]
    mocks.waitGate = true
    const controller = new AbortController()
    const response = await openWorkbenchStream('w1', controller.signal)
    // Enquanto o histórico é lido, um evento ao vivo chega (repetido e novo): fica na espera.
    await vi.waitFor(() => expect(mocks.listeners).toHaveLength(1))
    emit(notice(2))
    emit(notice(3))
    mocks.gate.release()
    const lines = await readLines(response, 5)
    expect(lines.map((line) => (line.type === 'notice' ? line.seq : line.type))).toEqual(['reset', 1, 2, 3, 'ready'])
    emit(notice(4))
    emit(notice(3))
    const live = await readLines(response, 1)
    expect(live).toMatchObject([{ type: 'notice', seq: 4 }])
    controller.abort()
  })

  it('o reset sai antes de o histórico terminar (primeiro conteúdo sem esperar a mesa inteira)', async () => {
    mocks.history = [notice(1), notice(2)]
    mocks.waitGate = true
    const controller = new AbortController()
    const response = await openWorkbenchStream('w1', controller.signal)
    const first = await readLines(response, 2)
    expect(first.map((line) => line.type)).toEqual(['reset', 'notice'])
    mocks.gate.release()
    controller.abort()
  })

  it('abortar no meio do histórico para a leitura e não escreve o ready', async () => {
    mocks.history = [notice(1), notice(2), notice(3)]
    mocks.waitGate = true
    const controller = new AbortController()
    const response = await openWorkbenchStream('w1', controller.signal)
    await readLines(response, 2)
    controller.abort()
    mocks.gate.release()
    await vi.waitFor(() => expect(mocks.stopped.value).toBe(true))
    expect(mocks.listeners).toHaveLength(0)
  })

  it('confere só a existência da mesa (sem montar o DTO) e devolve o 404', async () => {
    await openWorkbenchStream('w1', new AbortController().signal)
    expect(mocks.exists).toHaveBeenCalledWith('w1')
    expect(mocks.getWorkbench).not.toHaveBeenCalled()
    mocks.exists.mockRejectedValueOnce(new DomainError(404, 'Mesa de trabalho não encontrada', 'WORKBENCH_NOT_FOUND'))
    await expect(openWorkbenchStream('nada', new AbortController().signal)).rejects.toMatchObject({ status: 404 })
  })
})

const request = (query: string, signal = new AbortController().signal) => ({ url: `http://opex.test/api/agentic/workbenches/w1/events${query}`, signal })

describe('workbenchEventsResponse (OPE-188: histórico em JSON e ao vivo depois do seq)', () => {
  type Page = { success: boolean; data: { events: WorkbenchEvent[]; lastSeq: number; more: boolean } }

  it('history=1: grava o pendente antes de ler e devolve uma página { events, lastSeq, more } em JSON', async () => {
    mocks.history = [notice(1), notice(2), notice(3), notice(4), notice(5)]
    const response = await workbenchEventsResponse(request('?history=1&after=1&limit=2'), 'w1')
    expect(response.headers.get('content-type')).toContain('application/json')
    // Lê um a mais que o limite só para saber se há mais.
    expect(mocks.calls).toEqual(['flush', 'list:1:3'])
    const body = (await response.json()) as Page
    expect(body.success).toBe(true)
    expect(body.data.events.map((event) => event.seq)).toEqual([2, 3])
    expect(body.data).toMatchObject({ lastSeq: 3, more: true })
  })

  it('history=1 na última página: more falso; sem eventos depois de after, lastSeq = after', async () => {
    mocks.history = [notice(1), notice(2)]
    const last = (await (await workbenchEventsResponse(request('?history=1&after=1'), 'w1')).json()) as Page
    expect(last.data).toMatchObject({ lastSeq: 2, more: false })
    const empty = (await (await workbenchEventsResponse(request('?history=1&after=9'), 'w1')).json()) as Page
    expect(empty.data).toEqual({ events: [], lastSeq: 9, more: false })
  })

  it('live=1: assina antes de ler o seq, manda live-from e repassa o ao vivo, inclusive os transitórios', async () => {
    mocks.history = [notice(1), notice(2)]
    mocks.currentSeq = 2
    const controller = new AbortController()
    const response = await workbenchEventsResponse(request('?live=1', controller.signal), 'w1')
    expect(response.headers.get('content-type')).toContain('application/x-ndjson')
    const first = await readLines(response, 1)
    expect(first).toEqual([{ type: 'live-from', seq: 2 }])
    expect(mocks.listeners).toHaveLength(1)
    // Não lê o banco nem grava o pendente.
    expect(mocks.calls).toEqual(['seq'])
    expect(mocks.afters).toEqual([])
    emit({ type: 'reasoning', ts } as WorkbenchEvent)
    emit({ type: 'tool-progress', id: 't1', output: 'x', ts } as WorkbenchEvent)
    emit({ type: 'pr-watch-step', checkId: 'c1', prNumber: 1, level: 'info', text: 'passo', ts } as WorkbenchEvent)
    emit(notice(3))
    const live = await readLines(response, 4)
    expect(live.map((line) => line.type)).toEqual(['reasoning', 'tool-progress', 'pr-watch-step', 'notice'])
    controller.abort()
  })

  it('after=N: sem reset, só seq > N do banco, depois a espera ao vivo, ready e ao vivo, sem repetir seq', async () => {
    mocks.history = [notice(1), notice(2), notice(3), notice(4)]
    const controller = new AbortController()
    const response = await workbenchEventsResponse(request('?after=2', controller.signal), 'w1')
    expect(response.headers.get('content-type')).toContain('application/x-ndjson')
    await vi.waitFor(() => expect(mocks.listeners).toHaveLength(1))
    const lines = await readLines(response, 3)
    expect(mocks.afters).toEqual([2])
    expect(lines.map((line) => (line.type === 'notice' ? line.seq : line.type))).toEqual([3, 4, 'ready'])
    emit(notice(2))
    emit(notice(4))
    emit(notice(5))
    expect(await readLines(response, 1)).toMatchObject([{ type: 'notice', seq: 5 }])
    controller.abort()
  })

  it('sem parâmetro: o stream completo de sempre (reset + histórico + ready)', async () => {
    mocks.history = [notice(1)]
    const controller = new AbortController()
    const response = await workbenchEventsResponse(request('', controller.signal), 'w1')
    const lines = await readLines(response, 3)
    expect(lines.map((line) => line.type)).toEqual(['reset', 'notice', 'ready'])
    expect(mocks.afters).toEqual([0])
    controller.abort()
  })

  it('parâmetros inválidos dão 400 e mesa inexistente dá 404 nos dois modos', async () => {
    await expect(workbenchEventsResponse(request('?after=-1'), 'w1')).rejects.toMatchObject({ status: 400 })
    await expect(workbenchEventsResponse(request('?history=1&live=1'), 'w1')).rejects.toMatchObject({ status: 400 })
    await expect(workbenchEventsResponse(request('?history=1&limit=0'), 'w1')).rejects.toMatchObject({ status: 400 })
    await expect(workbenchEventsResponse(request('?snapshot=1'), 'w1')).rejects.toMatchObject({ status: 400 })
    const missing = () => new DomainError(404, 'Mesa de trabalho não encontrada', 'WORKBENCH_NOT_FOUND')
    mocks.exists.mockRejectedValueOnce(missing()).mockRejectedValueOnce(missing())
    await expect(workbenchEventsResponse(request('?history=1'), 'nada')).rejects.toMatchObject({ status: 404 })
    await expect(workbenchEventsResponse(request('?after=3'), 'nada')).rejects.toMatchObject({ status: 404 })
    expect(mocks.calls).toEqual([])
  })
})
