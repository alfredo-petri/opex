import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * OPE-188: o stream da sessão do Agente Opex também entrega o retrato em JSON (`?snapshot=1`) — inspeções
 * de rede seguram o stream por segundos e o JSON passa na hora. O retrato é a mesma primeira linha do stream.
 */

const mocks = vi.hoisted(() => ({
  live: null as unknown,
  loadSession: vi.fn(async () => ({ status: 'running' })),
  subscribe: vi.fn(() => () => undefined),
}))

vi.mock('@/features/opex-agent/server/hub', () => ({ liveMessageOf: () => mocks.live, subscribeSession: mocks.subscribe }))
vi.mock('@/features/opex-agent/server/sessions', () => ({ loadSession: mocks.loadSession }))

import { sessionStreamResponse } from '@/features/opex-agent/server/stream'
import { OWNER_SCOPE } from '@/features/opex-agent/server/scope'

const request = (query: string) => ({ url: `http://opex.test/api/opex/sessions/s1/stream${query}`, signal: new AbortController().signal })

beforeEach(() => {
  mocks.live = null
  vi.clearAllMocks()
})

describe('sessionStreamResponse', () => {
  it('snapshot=1: o retrato em JSON, sem abrir o stream nem assinar o barramento', async () => {
    mocks.live = { id: 'm1', parts: [], thinking: false, background: null }
    const response = await sessionStreamResponse(request('?snapshot=1'), 's1')
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(await response.json()).toEqual({ success: true, data: { lines: [{ type: 'snapshot', status: 'running', live: mocks.live }] } })
    expect(mocks.subscribe).not.toHaveBeenCalled()
    expect(mocks.loadSession).toHaveBeenCalledWith('s1', OWNER_SCOPE)
  })

  it('snapshot=1 sem turno vivo neste processo: a sessão "running" aparece como idle (igual ao stream)', async () => {
    const response = await sessionStreamResponse(request('?snapshot=1'), 's1')
    expect(((await response.json()) as { data: { lines: unknown[] } }).data.lines).toEqual([{ type: 'snapshot', status: 'idle', live: null }])
  })

  it('sem parâmetro: o NDJSON de sempre; history/after não se aplicam (400)', async () => {
    const response = await sessionStreamResponse(request(''), 's1')
    expect(response.headers.get('content-type')).toContain('application/x-ndjson')
    expect(mocks.subscribe).toHaveBeenCalled()
    await response.body?.cancel()
    await expect(sessionStreamResponse(request('?history=1'), 's1')).rejects.toMatchObject({ status: 400 })
    await expect(sessionStreamResponse(request('?after=3'), 's1')).rejects.toMatchObject({ status: 400 })
  })
})
