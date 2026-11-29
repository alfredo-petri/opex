import { describe, expect, it } from 'vitest'
import { HISTORY_PAGE_SIZE, historyUrl, liveOnlyUrl, liveUrl, parseStreamQuery, snapshotUrl } from '@/features/agentic/stream-query'

/** OPE-188: modos dos streams NDJSON (histórico e retrato em JSON, ao vivo depois do `seq`). */

const parse = (query: string) => parseStreamQuery(new URLSearchParams(query))

describe('parseStreamQuery', () => {
  it('sem parâmetro: o stream completo', () => {
    expect(parse('')).toEqual({ ok: true, query: { mode: 'full' } })
  })

  it('history=1 é uma página (after e limit opcionais); live=1 e snapshot=1', () => {
    expect(parse('history=1')).toEqual({ ok: true, query: { mode: 'history', after: 0, limit: HISTORY_PAGE_SIZE } })
    expect(parse('history=1&after=40&limit=50')).toEqual({ ok: true, query: { mode: 'history', after: 40, limit: 50 } })
    expect(parse('live=1')).toEqual({ ok: true, query: { mode: 'live' } })
    expect(parse('snapshot=1')).toEqual({ ok: true, query: { mode: 'snapshot' } })
  })

  it('after sozinho é o stream depois do seq', () => {
    expect(parse('after=0')).toEqual({ ok: true, query: { mode: 'after', after: 0 } })
    expect(parse('after=4821')).toEqual({ ok: true, query: { mode: 'after', after: 4821 } })
  })

  it('recusa limit fora de 1..1000 ou sem history', () => {
    for (const value of ['0', '1001', 'x']) expect(parse(`history=1&limit=${value}`).ok).toBe(false)
    expect(parse('limit=10').ok).toBe(false)
  })

  it('recusa after negativo, decimal ou não numérico', () => {
    for (const value of ['-1', '1.5', 'abc', '']) expect(parse(`after=${value}`).ok).toBe(false)
  })

  it('recusa history diferente de 1 e mais de um modo ao mesmo tempo', () => {
    expect(parse('history=true').ok).toBe(false)
    expect(parse('history=1&live=1')).toEqual({ ok: false, message: 'Use só um entre history, live e snapshot' })
    expect(parse('snapshot=1&history=1').ok).toBe(false)
    expect(parse('live=1&after=3').ok).toBe(false)
  })
})

describe('URLs dos modos', () => {
  it('acrescenta o parâmetro com ? ou &', () => {
    expect(historyUrl('/api/agentic/workbenches/w1/events')).toBe(`/api/agentic/workbenches/w1/events?history=1&after=0&limit=${HISTORY_PAGE_SIZE}`)
    expect(historyUrl('/api/x/events', 7, 20)).toBe('/api/x/events?history=1&after=7&limit=20')
    expect(liveOnlyUrl('/api/x/events')).toBe('/api/x/events?live=1')
    expect(liveUrl('/api/x/events', 12)).toBe('/api/x/events?after=12')
    expect(snapshotUrl('/api/x/stream?scope=a')).toBe('/api/x/stream?scope=a&snapshot=1')
  })
})
