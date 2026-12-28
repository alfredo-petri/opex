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
import { useStartRoute } from '@/features/epics/hooks/useEpicIntegrations'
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
const preview = (patch: Partial<IntegrationPreviewDto> = {}): IntegrationPreviewDto => ({ repo: 'o/loja', current: { id: null, label: 'herda da central' }, token: 'visto', route: isolated, from: { ref: 'main', sha: 'a'.repeat(40) }, consequences: ['A branch será criada no GitHub.'], confirmations: [], blockers: [], ...patch })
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
  it('explica a restrição da prévia compartilhada e desabilita a criação', async () => {
    const reason = 'A prévia compartilha o banco com o Opex original. Use a branch do épico no original após atualizar os executores.'
    mocks.post.mockImplementation(() => reply(preview({ blockers: [reason] })))
    mount(<EpicIntegrationSection epicId={EPIC} />)
    await screen.findByText('Herda da central')
    await openDialog()
    fireEvent.click(screen.getByRole('radio', { name: 'Criar branch' }))
    fireEvent.click(button('Continuar'))
    expect(await screen.findByText(reason)).toBeTruthy()
    expect(button('Criar branch').disabled).toBe(true)
    expect(mocks.put).not.toHaveBeenCalled()
  })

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
    expect(button('Criar branch').disabled).toBe(false)
    fireEvent.click(button('Criar branch'))
    await waitFor(() => expect(mocks.put).toHaveBeenCalledWith(`/epics/${EPIC}/integrations/p1`, { choice, current: null, confirmations: [], preview: 'visto' }))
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

  it('se algo mudou depois da prévia, mostra de novo e pede o aceite outra vez', async () => {
    mocks.post.mockImplementationOnce(() => reply(preview())).mockImplementation(() => reply(preview({ token: 'novo', confirmations: [{ id: 'shared', message: 'A branch já é usada pelo épico OPE-9.' }] })))
    mocks.put.mockImplementationOnce(() => Promise.reject(Object.assign(new Error('409'), { isAxiosError: true, response: { status: 409, data: { success: false, error: 'Mudou', code: 'EPIC_INTEGRATION_CHANGED' } } })))
    mount(<EpicIntegrationSection epicId={EPIC} />)
    await openDialog()
    fireEvent.click(screen.getByRole('radio', { name: 'Criar branch' }))
    fireEvent.click(button('Continuar'))
    await screen.findByText('A branch será criada no GitHub.')
    fireEvent.click(button('Criar branch'))
    fireEvent.click(await screen.findByRole('checkbox'))
    fireEvent.click(button('Criar branch'))
    await waitFor(() => expect(mocks.put.mock.calls[1]?.[1]).toMatchObject({ confirmations: ['shared'], preview: 'novo' }))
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
  function Start({ epicId, projectIds }: { epicId: string | null; projectIds: string[] }) {
    const { block } = useStartRoute(epicId, projectIds)
    return (
      <>
        {epicId && <EpicRouteList epicId={epicId} projectIds={projectIds} />}
        <button disabled={Boolean(block)}>Iniciar</button>
      </>
    )
  }

  it('sem a rota na tela não dá para iniciar: carregando, com falha e depois de tentar de novo', async () => {
    let fail: (error: Error) => void = () => undefined
    mocks.get.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
    mount(<Start epicId={EPIC} projectIds={['p1']} />)
    expect(screen.getByRole('status', { name: 'Carregando de onde sai o código' })).toBeTruthy()
    expect(button('Iniciar').disabled).toBe(true)
    fail(new Error('rede'))
    expect((await screen.findByRole('alert')).textContent).toContain('Não foi possível carregar de onde sai o código')
    expect(button('Iniciar').disabled).toBe(true)
    fireEvent.click(button('Tentar novamente'))
    await screen.findByRole('list', { name: 'Branches usadas' })
    expect(button('Iniciar').disabled).toBe(false)
  })

  it('a rota em cache não habilita o início durante a recarga nem após erro', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><Start epicId={EPIC} projectIds={['p1']} /></QueryClientProvider>)
    await waitFor(() => expect(button('Iniciar').disabled).toBe(false))
    let fail!: (reason: Error) => void
    mocks.get.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    void client.invalidateQueries()
    await waitFor(() => expect(button('Iniciar').disabled).toBe(true))
    fail(new Error('rede'))
    await screen.findByRole('alert')
    expect(button('Iniciar').disabled).toBe(true)
  })

  it('sem épico não há rota a esperar', () => {
    mount(<Start epicId={null} projectIds={['p1']} />)
    expect(button('Iniciar').disabled).toBe(false)
    expect(mocks.get).not.toHaveBeenCalled()
  })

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

  it('remoção da coluna interrompida: arquivar de novo ainda oferece removê-la, só enquanto ela está no quadro', () => {
    const epic = { id: EPIC, code: 'OPE-1', title: 'Campanhas', columnName: 'Campanhas', columnKey: null, removingColumnKey: 'col-1', progress: { total: 2 } } as unknown as EpicSummaryDto
    const onConfirm = vi.fn()
    const dialog = (columns: string[]) => <CloseEpicDialog epic={epic} mode="archive" columns={columns.map((key) => ({ key, label: key, accent: '#808080', column: { key, name: key, icon: 'inbox' } })) as never} remaining={0} pending={false} onConfirm={onConfirm} onClose={vi.fn()} />
    const { unmount } = mount(dialog(['done', 'col-1']))
    fireEvent.click(screen.getByLabelText('Remover a coluna "Campanhas" do quadro'))
    fireEvent.click(button('Arquivar épico'))
    expect(onConfirm).toHaveBeenCalledWith('archive', { removeColumn: true, moveRemainingTo: null })
    unmount()
    mount(dialog(['done']))
    expect(screen.queryByLabelText('Remover a coluna "Campanhas" do quadro')).toBeNull()
  })
})
