import { describe, expect, it } from 'vitest'
import { EXECUTION_BUSY_REASON, executionActions, NOTHING_ELIGIBLE_REASON, splitExecutionActions } from '@/features/epics/execution/actions'
import type { EpicExecutionDto } from '@/features/epics/execution/types'

/** Ações da execução: o que cada estado oferece e qual fica à vista no celular. */

type Input = Pick<EpicExecutionDto, 'mode' | 'state' | 'active' | 'eligible'>
const input = (change: Partial<Input> = {}): Input => ({ mode: 'automatic', state: 'idle', active: true, eligible: ['a', 'b'], ...change })
const split = (change: Partial<Input>, busy = false) => {
  const { primary, rest } = splitExecutionActions(executionActions(input(change), busy), busy)
  return [primary?.label ?? null, rest.map(({ label }) => label)]
}

describe('ação à vista no celular', () => {
  it.each<[string, Partial<Input>, string | null, string[]]>([
    ['encerrado', { active: false, state: 'idle' }, 'Retomar desenvolvimento', []],
    ['automático não iniciado', {}, 'Iniciar épico', ['Iniciar disponíveis (2)']],
    ['automático pausado', { state: 'paused' }, 'Retomar', ['Iniciar disponíveis (2)']],
    ['automático em execução, com disponíveis', { state: 'running' }, 'Iniciar disponíveis (2)', ['Pausar']],
    ['automático em execução, sem disponíveis', { state: 'running', eligible: [] }, 'Pausar', ['Iniciar disponíveis']],
    ['assistido com disponíveis', { mode: 'assisted' }, 'Iniciar disponíveis (2)', []],
    ['assistido sem disponíveis', { mode: 'assisted', eligible: [] }, null, ['Iniciar disponíveis']],
    ['manual', { mode: 'manual' }, null, []],
    ['manual ainda em execução', { mode: 'manual', state: 'running' }, 'Pausar', []],
  ])('%s', (_name, change, primary, rest) => {
    expect(split(change)).toEqual([primary, rest])
  })

  it('durante a edição ou a escolha nenhuma fica à vista: todas vão para a folha, e só Pausar continua livre', () => {
    const actions = executionActions(input({ state: 'running' }), true)
    expect(splitExecutionActions(actions, true)).toEqual({ primary: null, rest: actions })
    expect(actions.map(({ id, blocked }) => [id, blocked])).toEqual([['start-available', EXECUTION_BUSY_REASON], ['pause-epic', null]])
  })

  it('em qualquer estado, a bloqueada nunca é a principal e nenhuma ação se perde', () => {
    for (const mode of ['manual', 'assisted', 'automatic'] as const)
      for (const state of ['idle', 'running', 'paused'] as const)
        for (const active of [true, false])
          for (const eligible of [[], ['a']])
            for (const busy of [true, false]) {
              const actions = executionActions({ mode, state, active, eligible }, busy)
              const { primary, rest } = splitExecutionActions(actions, busy)
              expect(primary?.blocked ?? null).toBeNull()
              expect(new Set([...rest, ...(primary ? [primary] : [])])).toEqual(new Set(actions))
            }
  })
})

it('sem entregas disponíveis, iniciar explica o motivo', () => {
  expect(executionActions(input({ mode: 'assisted', eligible: [] }), false)[0]!.blocked).toBe(NOTHING_ELIGIBLE_REASON)
})
