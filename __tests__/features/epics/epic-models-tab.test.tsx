/** @vitest-environment happy-dom */

import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Aba "Modelos por etapa" do épico: troca na hora, reversão, somente leitura e centrais diferentes (OPE-292). */

const mocks = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), success: vi.fn() }))
const channel = vi.hoisted(() => ({ bind: vi.fn(), unbind: vi.fn() }))
vi.mock('@/lib/pusher/client', () => ({ acquireChannel: () => channel, releaseChannel: vi.fn(), isPusherClientAvailable: () => true }))
const MODELS = [
  { id: 'anthropic/opus', name: 'Claude Opus', group: 'Anthropic', variants: [] },
  { id: 'openai/gpt-5', name: 'GPT-5', group: 'OpenAI', variants: [] },
]

vi.mock('framer-motion', async () => (await import('../../helpers/framer-motion')).framerMotionMock())
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: vi.fn() } }))
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api: { get: mocks.get, put: mocks.put } }))
vi.mock('@nandobfer/integracoes/modules/integrations/ia/features/ai/hooks/useAi', async (original) => ({ ...(await original<Record<string, unknown>>()), useAiModels: () => ({ data: MODELS, isLoading: false, isError: false, error: null }) }))
/** Campos simplificados: um botão por modelo (a busca tem testes próprios). */
vi.mock('@nandobfer/integracoes/modules/integrations/ia/features/ai/components/model-picker/ModelVariantFields', () => ({
  ModelVariantFields: ({ value, disabled, onChange }: { value: { model: string | null }; disabled?: boolean; onChange: (value: { model: string; variant: null }) => void }) => (
    <div>
      <span>atual {value.model}</span>
      {MODELS.map((model) => (
        <button key={model.id} type="button" disabled={disabled} onClick={() => onChange({ model: model.id, variant: null })}>
          escolher {model.name}
        </button>
      ))}
    </div>
  ),
}))

import { EpicModelsTab } from '@/features/epics/components/fields/EpicModelsTab'
import { useEpicsRealtime } from '@/features/epics/hooks/useEpics'
import type { EpicModelsDto, EpicRoleModelDto } from '@/features/epics/types'

const OPUS = { model: 'anthropic/opus', variant: null }
const role = (name: EpicRoleModelDto['role'], own: string | null = null, byCentral: EpicRoleModelDto['byCentral'] = null): EpicRoleModelDto => ({
  role: name,
  choice: { ...(own ? { model: own, variant: null } : OPUS), overridden: Boolean(own), inherited: OPUS, source: own ? 'epic' : 'central', inheritedSource: 'central' },
  byCentral,
})
const dto = (patch: Partial<EpicModelsDto> = {}): EpicModelsDto => ({ epicId: 'e1', code: 'OPE-1', editable: true, roles: [role('planning'), role('build')], ...patch }) as EpicModelsDto
const reply = (data: unknown) => ({ data: { success: true, data } })
const section = (name: string) => within(screen.getByRole('region', { name }))
const customize = (name: string) => fireEvent.click(section(name).getByRole('radio', { name: 'Personalizar neste épico' }))

function Editor() {
  useEpicsRealtime()
  return <EpicModelsTab epicId="e1" />
}

async function show(data = dto()) {
  mocks.get.mockResolvedValue(reply(data))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <Editor />
    </QueryClientProvider>,
  )
  await screen.findByRole('region', { name: 'Planejamento' })
}

beforeEach(() => vi.clearAllMocks())

describe('EpicModelsTab', () => {
  it('acompanha a central e a volta ao padrão global sem fechar a aba', async () => {
    await show()
    const notify = channel.bind.mock.calls.find(([event]) => event === 'agentic-updated')![1]
    const item = role('planning')
    const base = { model: 'openai/gpt-5', variant: null }
    mocks.get.mockResolvedValue(reply(dto({ roles: [{ ...item, choice: { ...item.choice, ...base, inherited: base } }] })))
    act(() => notify({ centralId: 'c1' }))
    await screen.findByText('GPT-5 · da central')
    mocks.get.mockResolvedValue(reply(dto({ roles: [{ ...item, choice: { ...item.choice, source: 'global', inheritedSource: 'global' } }] })))
    act(() => notify({ scope: 'settings' }))
    await screen.findByText('Claude Opus · do padrão global')
  })

  it('mantém a escolha confirmada se falhar o GET seguinte', async () => {
    await show()
    mocks.put.mockResolvedValue(reply({ role: 'planning', model: 'openai/gpt-5', variant: null }))
    mocks.get.mockRejectedValue(new Error('leitura'))
    customize('Planejamento')
    fireEvent.click(section('Planejamento').getByRole('button', { name: 'escolher GPT-5' }))
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2))
    expect(mocks.success).toHaveBeenCalledOnce()
    expect(section('Planejamento').getByText('atual openai/gpt-5')).toBeTruthy()
    expect(await screen.findByText('Não foi possível atualizar a herança')).toBeTruthy()
  })

  it('avisa sobre a base antiga após remover e refaz só a leitura', async () => {
    await show(dto({ roles: [role('planning', 'openai/gpt-5')] }))
    mocks.put.mockResolvedValue(reply({ role: 'planning', model: null, variant: null }))
    mocks.get.mockRejectedValue(new Error('leitura'))
    fireEvent.click(section('Planejamento').getByRole('radio', { name: 'Padrão da central' }))
    await screen.findByText('Não foi possível atualizar a herança')
    expect(mocks.success).toHaveBeenCalledOnce()
    expect(screen.getByText('Claude Opus · da central')).toBeTruthy()
    const item = role('planning')
    const base = { model: 'openai/gpt-5', variant: null }
    mocks.get.mockResolvedValue(reply(dto({ roles: [{ ...item, choice: { ...item.choice, ...base, inherited: base } }] })))
    fireEvent.click(screen.getByRole('button', { name: /tentar novamente/i }))
    await screen.findByText('GPT-5 · da central')
    expect(screen.queryByText('Não foi possível atualizar a herança')).toBeNull()
    expect(mocks.put).toHaveBeenCalledOnce()
  })
  it('mostra o valor herdado com a origem e avisa quando a troca passa a valer', async () => {
    await show()
    expect(section('Planejamento').getByText('Claude Opus · da central')).toBeTruthy()
    expect(section('Planejamento').getByRole('radio', { name: 'Padrão da central' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText(/vale a partir do próximo turno das mesas que herdam do épico/)).toBeTruthy()
  })

  it('a troca aparece antes da resposta e grava só aquela etapa', async () => {
    await show()
    let answer = (_value: unknown) => {}
    mocks.put.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    customize('Planejamento')
    fireEvent.click(section('Planejamento').getByRole('button', { name: 'escolher GPT-5' }))
    await waitFor(() => expect(section('Planejamento').getByText('atual openai/gpt-5')).toBeTruthy())
    expect(section('Planejamento').getByText('Alterando')).toBeTruthy()
    expect(mocks.put).toHaveBeenCalledWith('/epics/e1/models', { role: 'planning', model: 'openai/gpt-5', variant: null })
    expect(section('Build e ambiente').queryByText('Alterando')).toBeNull()

    const saved = dto({ roles: [role('planning', 'openai/gpt-5'), role('build')] })
    mocks.get.mockResolvedValue(reply(saved))
    await act(async () => answer(reply({ role: 'planning', model: 'openai/gpt-5', variant: null })))
    await waitFor(() => expect(mocks.success).toHaveBeenCalled())
    expect(section('Planejamento').getByText('atual openai/gpt-5')).toBeTruthy()
  })

  it('na falha, a etapa volta ao valor anterior e mostra o motivo; as outras não mudam', async () => {
    await show(dto({ roles: [role('planning', 'openai/gpt-5'), role('build', 'openai/gpt-5')] }))
    mocks.put.mockRejectedValue(new Error('modelo indisponível'))
    fireEvent.click(section('Planejamento').getByRole('button', { name: 'escolher Claude Opus' }))
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect(section('Planejamento').getByText('atual openai/gpt-5')).toBeTruthy()
    expect(section('Build e ambiente').getByText('atual openai/gpt-5')).toBeTruthy()
    expect(mocks.success).not.toHaveBeenCalled()
  })

  it('voltar ao padrão envia model null e mostra o herdado na hora', async () => {
    await show(dto({ roles: [role('planning', 'openai/gpt-5')] }))
    mocks.put.mockReturnValue(new Promise(() => undefined))
    fireEvent.click(section('Planejamento').getByRole('radio', { name: 'Padrão da central' }))
    await waitFor(() => expect(section('Planejamento').getByText('Claude Opus · da central')).toBeTruthy())
    expect(mocks.put).toHaveBeenCalledWith('/epics/e1/models', { role: 'planning', model: null, variant: null })
  })

  it('épico encerrado: só consulta, com o motivo', async () => {
    await show(dto({ editable: false, roles: [role('planning', 'openai/gpt-5')] }))
    expect(screen.getByText(/O épico não está ativo/)).toBeTruthy()
    fireEvent.click(section('Planejamento').getByRole('radio', { name: 'Padrão da central' }))
    fireEvent.click(section('Planejamento').getByRole('button', { name: 'escolher Claude Opus' }))
    expect(mocks.put).not.toHaveBeenCalled()
  })

  it('centrais com valores diferentes: uma linha por projeto, com a origem', async () => {
    await show(dto({ roles: [role('planning', null, [{ project: 'Api', ...OPUS, source: 'central' }, { project: 'Web', model: 'openai/gpt-5', variant: null, source: 'global' }])] }))
    expect(section('Planejamento').getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Api: Claude Opus · da central', 'Web: GPT-5 · do padrão global'])
  })
})
