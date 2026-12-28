import { describe, expect, it } from 'vitest'
import { WORKBENCH_MODEL_ROLES, type WorkbenchModelRole } from '@/features/agentic/constants'
import { draftWorkbenchModels, inheritedRoleAgent, modelOverridesOf, optimisticModelChoice, type ModelOverrides } from '@/features/agentic/logic'
import { DEFAULT_AGENTIC_SETTINGS, defaultCentralConfig } from '@/features/agentic/schemas'
import { forkBaseAgent, forkModelChoice, workbenchModelChoice, workbenchTurnAgent } from '@/features/agentic/server/models'

/** Precedência dos modelos por etapa (OPE-292): fork > mesa > épico > central > global (ou aba do agente). */

const EPIC = { model: 'openai/gpt-5', variant: 'high' }
const WORKBENCH = { model: 'anthropic/opus', variant: null }
const FALLBACKS = [{ model: 'google/gemini', variant: null }]
const AGENT_TAB = { agent: 'review', model: 'anthropic/haiku', variant: 'low', fallbacks: FALLBACKS }

const roles = ['planning', 'implementation', 'build', 'pr', 'fork'] as const
const settings = { ...DEFAULT_AGENTIC_SETTINGS, agents: { ...DEFAULT_AGENTIC_SETTINGS.agents, ...Object.fromEntries(roles.map((role) => [role, { agent: 'build', model: `global/${role}`, variant: null, fallbacks: FALLBACKS }])) } }
const plain = defaultCentralConfig('/home/u/app')
const central = { agents: { ...plain.agents, ...Object.fromEntries(roles.map((role) => [role, { agent: null, model: `central/${role}`, variant: 'low' }])) } }

const choice = (role: WorkbenchModelRole, epic: ModelOverrides, workbench: ModelOverrides = {}) => workbenchModelChoice(settings, central, { modelOverrides: workbench }, role, epic, AGENT_TAB, AGENT_TAB)
const baseOf = (role: WorkbenchModelRole) => (role === 'refinement' ? { model: 'anthropic/haiku', source: 'refiner' } : role === 'adversarial' ? { model: 'anthropic/haiku', source: 'adversary' } : { model: `central/${role}`, source: 'central' })

describe('mesa > épico > central', () => {
  it.each(WORKBENCH_MODEL_ROLES)('%s: cada nível removido devolve o valor ao de baixo', (role) => {
    expect(choice(role, { [role]: EPIC }, { [role]: WORKBENCH })).toMatchObject({ ...WORKBENCH, overridden: true, source: 'workbench', inherited: EPIC, inheritedSource: 'epic' })
    expect(choice(role, { [role]: EPIC })).toMatchObject({ ...EPIC, overridden: false, source: 'epic' })
    expect(choice(role, {})).toMatchObject({ ...baseOf(role), overridden: false })
  })

  it('sem modelo na central, o épico vence o padrão global; sem o épico, volta ao global', () => {
    expect(inheritedRoleAgent(settings, plain, 'build', { build: EPIC })).toMatchObject({ agent: EPIC, source: 'epic' })
    expect(inheritedRoleAgent(settings, plain, 'build', {})).toMatchObject({ agent: { model: 'global/build' }, source: 'global' })
  })

  it('o modelo do épico numa etapa não muda as outras', () => {
    expect(choice('implementation', { planning: EPIC })).toMatchObject(baseOf('implementation'))
  })

  it('variante: o épico sem variante não herda a da central', () => {
    expect(choice('pr', { pr: { model: 'openai/gpt-5', variant: null } })).toMatchObject({ model: 'openai/gpt-5', variant: null })
  })
})

describe('turno', () => {
  it('usa o modelo do épico com o agente e os fallbacks do papel; a troca da mesa vence', () => {
    expect(workbenchTurnAgent(settings, plain, { modelOverrides: null }, 'implementation', { implementation: EPIC })).toEqual({ agent: 'build', ...EPIC, fallbacks: FALLBACKS })
    expect(workbenchTurnAgent(settings, plain, { modelOverrides: { implementation: WORKBENCH } }, 'implementation', { implementation: EPIC })).toEqual({ agent: 'build', ...WORKBENCH, fallbacks: FALLBACKS })
  })
})

describe('fork > Fork da mesa > Fork do épico > central', () => {
  const fork = (epic: ModelOverrides, workbench: ModelOverrides | null, own: typeof EPIC | null = null) => forkModelChoice(settings, central, workbench && { modelOverrides: workbench }, { modelOverride: own }, epic)

  it('cada nível removido devolve o valor ao de baixo', () => {
    const own = { model: 'openai/o3', variant: 'low' }
    expect(fork({ fork: EPIC }, { fork: WORKBENCH }, own)).toMatchObject({ ...own, source: 'fork', inherited: WORKBENCH, inheritedSource: 'workbench' })
    expect(fork({ fork: EPIC }, { fork: WORKBENCH })).toMatchObject({ ...WORKBENCH, source: 'workbench' })
    expect(fork({ fork: EPIC }, {})).toMatchObject({ ...EPIC, source: 'epic' })
    expect(fork({}, null)).toMatchObject({ model: 'central/fork', source: 'central' })
    expect(forkBaseAgent(settings, central, null, { fork: EPIC })).toMatchObject(EPIC)
  })
})

describe('telas', () => {
  it('a abertura da mesa mostra o modelo do épico e a troca local por cima', () => {
    const models = draftWorkbenchModels(settings, central, { pr: WORKBENCH }, { planning: EPIC, pr: EPIC, refinement: EPIC }, AGENT_TAB)
    expect(models.planning).toMatchObject({ ...EPIC, overridden: false, source: 'epic' })
    expect(models.pr).toMatchObject({ ...WORKBENCH, overridden: true, source: 'workbench', inherited: EPIC, inheritedSource: 'epic' })
    expect(models.refinement).toMatchObject({ ...EPIC, source: 'epic' })
    expect(models.build).toMatchObject({ model: 'central/build', source: 'central' })
  })

  it('voltar ao padrão na mesa mostra na hora o modelo do épico', () => {
    expect(optimisticModelChoice(choice('build', { build: EPIC }, { build: WORKBENCH }), { model: null, variant: null }, 'workbench')).toMatchObject({ ...EPIC, overridden: false, source: 'epic' })
  })
})

describe('mapa salvo', () => {
  it('ausente, nulo ou com papéis e valores inválidos só herda', () => {
    for (const raw of [undefined, null, 'x', {}]) expect(modelOverridesOf(raw)).toEqual({})
    expect(modelOverridesOf({ planning: EPIC, build: { model: '' }, pr: null, guide: EPIC })).toEqual({ planning: EPIC })
  })
})
