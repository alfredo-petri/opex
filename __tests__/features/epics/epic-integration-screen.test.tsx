/** @vitest-environment happy-dom */

import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Telas da branch de integração (OPE-289): configuração por repositório, prévia com aceite e a rota antes de abrir a mesa. */

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), success: vi.fn(), warning: vi.fn() }))

vi.mock('framer-motion', async () => (await import('../../helpers/framer-motion')).framerMotionMock())
vi.mock('sonner', () => ({ toast: { success: mocks.success, warning: mocks.warning, error: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api: { get: mocks.get, post: mocks.post, put: mocks.put } }))

import { CloseEpicDialog } from '@/features/epics/components/dialogs/CloseEpicDialog'
import { EpicRouteList } from '@/features/epics/components/integration/CodeRoute'
import { EpicIntegrationSection } from '@/features/epics/components/integration/EpicIntegrationSection'
import type { EpicIntegrationsDto, EpicRepoIntegrationDto, IntegrationPreviewDto } from '@/features/epics/integration/types'
import type { EpicSummaryDto } from '@/features/epics/types'

const EPIC = 'e1'
const BRANCH = 'epic/ope-1-campanhas'
const inherited = { mode: 'inherited' as const, base: 'main', target: 'main', finalTarget: 'main' }
const isolated = { mode: 'isolated' as const, base: BRANCH, target: BRANCH, finalTarget: 'main' }

const repo = (patch: Partial<EpicRepoIntegrationDto> = {}): EpicRepoIntegrationDto => ({
  projectId: 'p1', projectName: 'Loja', repo: 'o/loja', central: { base: 'main', target: 'main' }, integration: null, route: inherited, impediment: null, notice: null, suggestion: BRANCH, tasks: 2, ...patch,
})
const configured = (patch: Partial<EpicRepoIntegrationDto> = {}) =>
  repo({ route: isolated, integration: { id: 'i1', branch: BRANCH, finalBranch: 'main', origin: 'created', createdFrom: null, state: 'active', by: 'local', at: '2026-12-01T10:00:00.000Z', check: { status: 'ok', message: null, checkedAt: '2026-12-01T10:00:00.000Z' }, unresolved: false }, ...patch })
const data = (repos: EpicRepoIntegrationDto[], editable = true): EpicIntegrationsDto => ({ epicId: EPIC, editable, repos })
const preview = (patch: Partial<IntegrationPreviewDto> = {}): IntegrationPreviewDto => ({ route: isolated, from: { ref: 'main', sha: 'a'.repeat(40) }, consequences: ['A branch será criada no GitHub.'], confirmations: [], blockers: [], ...patch })
const reply = (body: unknown) => Promise.resolve({ data: { success: true, data: body } })

const mount = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>)
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const openDialog = async () => fireEvent.click(await screen.findByRole('button', { name: 'Alterar a branch de Loja' }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.get.mockImplementation(() => reply(data([repo()])))
  mocks.post.mockImplementation(() => reply(preview()))
  mocks.put.mockImplementation(() => reply(data([configured()])))
})

describe('configuração por repositório', () => {
  it('cria a branch sugerida: prévia primeiro, gravação só na confirmação', async () => {
    mount(<EpicIntegrationSection epicId={EPIC} />)
    expect(await screen.findByText('Herda da central')).toBeTruthy()
    await openDialog()
    fireEvent.click(screen.getByRole('radio', { name: 'Criar branch' }))
    expect((screen.getByLabelText('Nome da branch') as HTMLInputElement).value).toBe(BRANCH)
    fireEvent.click(button('Continuar'))
    expect(await screen.findByText('A branch será criada no GitHub.')).toBeTruthy()
    const choice = { mode: 'create', branch: BRANCH }
    expect(mocks.post).toHaveBeenCalledWith(`/epics/${EPIC}/integrations/p1`, { action: 'preview', choice, current: null })
    expect(mocks.put).not.toHaveBeenCalled()
    fireEvent.click(button('Criar branch'))
    await waitFor(() => expect(mocks.put).toHaveBeenCalledWith(`/epics/${EPIC}/integrations/p1`, { choice, current: null, confirmations: [] }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('aviso exige aceite antes de confirmar', async () => {
    mocks.post.mockImplementation(() => reply(preview({ confirmations: [{ id: 'shared', message: 'A branch já é usada pelo épico OPE-9.' }] })))
    mount(<EpicIntegrationSection epicId={EPIC} />)
    await openDialog()
    fireEvent.click(screen.getByRole('radio', { name: 'Criar branch' }))
    fireEvent.click(button('Continuar'))
    const accept = await screen.findByRole('checkbox')
    expect(button('Criar branch').disabled).toBe(true)
    fireEvent.click(accept)
    fireEvent.click(button('Criar branch'))
    await waitFor(() => expect(mocks.put.mock.calls[0]![1]).toMatchObject({ confirmations: ['shared'] }))
  })

  it('impedimento aparece com o motivo e não deixa confirmar', async () => {
    mocks.get.mockImplementation(() => reply(data([configured()])))
    mocks.post.mockImplementation(() => reply(preview({ route: inherited, blockers: ['A mesa da OPE-2 está aberta nesta branch.'] })))
    mount(<EpicIntegrationSection epicId={EPIC} />)
    await openDialog()
    fireEvent.click(screen.getByRole('radio', { name: 'Herdar da central' }))
    fireEvent.click(button('Continuar'))
    expect(await screen.findByText('A mesa da OPE-2 está aberta nesta branch.')).toBeTruthy()
    expect(button('Confirmar').disabled).toBe(true)
  })

  it('nome inválido não chega ao servidor', async () => {
    mount(<EpicIntegrationSection epicId={EPIC} />)
    await openDialog()
    fireEvent.click(screen.getByRole('radio', { name: 'Criar branch' }))
    fireEvent.change(screen.getByLabelText('Nome da branch'), { target: { value: 'epic/x; rm -rf' } })
    fireEvent.click(button('Continuar'))
    await waitFor(() => expect(screen.getByLabelText('Nome da branch').getAttribute('aria-invalid')).toBe('true'))
    expect(mocks.post).not.toHaveBeenCalled()
  })

  it('branch fora do ar: mostra o que houve e confere de novo a pedido', async () => {
    const message = 'A branch não existe mais no GitHub.'
    mocks.get.mockImplementation(() => reply(data([configured({ impediment: message })])))
    mocks.post.mockImplementation(() => reply(data([configured()])))
    mount(<EpicIntegrationSection epicId={EPIC} />)
    expect((await screen.findByRole('alert')).textContent).toBe(message)
    fireEvent.click(button('Conferir a branch de Loja'))
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('Branch conferida no GitHub'))
    expect(mocks.post).toHaveBeenCalledWith(`/epics/${EPIC}/integrations/p1`, { action: 'check' })
  })

  it('falha ao carregar oferece tentar de novo', async () => {
    mocks.get.mockImplementationOnce(() => Promise.reject(new Error('rede')))
    mount(<EpicIntegrationSection epicId={EPIC} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByText('Herda da central')).toBeTruthy()
  })
})

describe('rota fora das configurações', () => {
  it('antes de iniciar, lista só os repositórios que vão abrir mesa', async () => {
    mocks.get.mockImplementation(() => reply(data([configured(), repo({ projectId: 'p2', projectName: 'Painel' })])))
    mount(<EpicRouteList epicId={EPIC} projectIds={['p1']} />)
    const list = await screen.findByRole('list', { name: 'Branches usadas' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(1)
    expect(list.textContent).toContain(BRANCH)
    expect(list.textContent).toContain('final: main')
  })

  it('concluir o épico avisa o que ainda não chegou ao destino final', () => {
    const epic = { id: EPIC, code: 'OPE-1', title: 'Campanhas', columnName: 'Campanhas', awaitingFinal: 2, progress: { total: 2 } } as unknown as EpicSummaryDto
    mount(<CloseEpicDialog epic={epic} mode="conclude" columns={[]} remaining={0} pending={false} onConfirm={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText(/2 entregas estão só na branch do épico/)).toBeTruthy()
  })
})
