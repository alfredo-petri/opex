import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Turnos por papel, origem do modelo e resultado (OPE-292): só valores fechados, nada quando a coleta está desligada. */

const mocks = vi.hoisted(() => ({ enabled: true, rate: 1, counts: [] as [string, Record<string, string>, number][] }))
vi.mock('@/lib/telemetry/server', () => ({
  telemetry: {
    settings: () => ({ enabled: mocks.enabled, sampleRate: mocks.rate }),
    counter: (name: string) => (labels: Record<string, string>, value = 1) => void mocks.counts.push([name, labels, value]),
  },
}))

import { measureModelTurn } from '@/lib/telemetry/model-turns'

type Outcome = { outcome: 'succeeded' | 'failed' | 'interrupted'; unattached?: boolean }
const turn = (value: Outcome) => measureModelTurn({ role: 'planning', origin: 'epic' }, async () => value, (result) => result)
const counted = () => mocks.counts.filter(([name, , value]) => name === 'opex_model_turns_total' && value === 1).map(([, labels]) => labels)

beforeEach(() => {
  mocks.enabled = true
  mocks.rate = 1
  mocks.counts.length = 0
})
afterEach(() => vi.restoreAllMocks())

describe('measureModelTurn', () => {
  it('amostragem zero não emite; uma decisão vale para contagem e duração', async () => {
    mocks.rate = 0
    await turn({ outcome: 'succeeded' })
    expect(mocks.counts).toEqual([])
    mocks.rate = 0.5
    const random = vi.spyOn(Math, 'random').mockReturnValueOnce(0.1).mockReturnValue(0.9)
    await turn({ outcome: 'succeeded' })
    expect(random).toHaveBeenCalledOnce()
    expect(counted()).toHaveLength(1)
    expect(mocks.counts.at(-1)?.[0]).toBe('opex_model_turn_duration_ms_total')
  })
  it.each([['succeeded', 'ok'], ['failed', 'error'], ['interrupted', 'cancelled']] as const)('%s conta como %s, com a duração em ms', async (outcome, result) => {
    vi.spyOn(performance, 'now').mockReturnValueOnce(100).mockReturnValueOnce(350)
    await turn({ outcome })
    expect(counted()).toEqual([{ role: 'planning', origin: 'epic', result }])
    expect(mocks.counts.at(-1)).toEqual(['opex_model_turn_duration_ms_total', { role: 'planning', origin: 'epic', result }, 250])
  })

  it('exceção conta como erro e segue para quem chamou', async () => {
    await expect(measureModelTurn({ role: 'pr', origin: 'central' }, () => Promise.reject(new Error('caiu')), () => ({ outcome: 'succeeded' }))).rejects.toThrow('caiu')
    expect(counted()).toEqual([{ role: 'pr', origin: 'central', result: 'error' }])
  })

  it('reconexão que não acompanhou a execução e coleta desligada não contam', async () => {
    await turn({ outcome: 'failed', unattached: true })
    mocks.enabled = false
    await turn({ outcome: 'succeeded' })
    expect(mocks.counts).toEqual([])
  })
})
