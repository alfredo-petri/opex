/** @vitest-environment happy-dom */

import type { ReactElement } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Aba Branch e ambiente de teste (OPE-290): comparação, sincronização, publicação e estados da tela. */

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), remove: vi.fn() }))
vi.mock('framer-motion', async () => (await import('../../helpers/framer-motion')).framerMotionMock())
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api: { get: mocks.get, post: mocks.post, put: mocks.put, delete: mocks.remove } }))
vi.mock('@/lib/pusher/client', () => ({ isPusherClientAvailable: () => false, acquireChannel: vi.fn(), releaseChannel: vi.fn() }))

import { BranchesSection } from '@/features/epics/components/branches/BranchesSection'
import { EpicBranchesCard } from '@/features/epics/components/branches/EpicBranchesCard'
import type { BranchComparisonDto, EnvironmentVersionDto, EpicBranchesDto, EpicBranchRepoDto, EpicEnvironmentDto, EpicSyncDto, PublishReviewDto, SyncReviewDto } from '@/features/epics/branches/types'

const AT = '2026-12-28T12:00:00.000Z'
const [OLD, NEW] = ['a'.repeat(40), 'b'.repeat(40)]
const delivery = (code: string) => ({ taskId: code, code, title: `Tarefa ${code}` })
const version = (sha: string): EnvironmentVersionDto => ({ publicationId: 'pub', sha, branch: 'epic/x', deliveries: [delivery('OPE-2')], pending: [delivery('OPE-3')], at: AT })
const environment = (fields: Partial<EpicEnvironmentDto> = {}): EpicEnvironmentDto => ({
  id: 'env1', revision: 'pub::t1', status: 'running', step: null, published: version(OLD), target: null, offline: false, outdated: false, latestSha: OLD, url: 'http://10.0.0.1:3170', port: 3170, method: 'local', warnings: [], message: null, updatedAt: AT, telemetry: false, ...fields,
})
const sync = (fields: Partial<EpicSyncDto> = {}): EpicSyncDto => ({ id: 's1', status: 'done', branch: 'epic/x', finalBranch: 'main', sourceSha: NEW, targetSha: OLD, pull: null, conflicts: null, resultSha: NEW, message: null, startedAt: AT, endedAt: AT, ...fields })
const repo = (fields: Partial<EpicBranchRepoDto> = {}): EpicBranchRepoDto => ({
  projectId: 'p1', projectName: 'App', repo: 'o/app', branch: 'epic/x', finalBranch: 'main', excluded: null, sync: null, environment: null,
  variables: { keys: ['MONGODB_URI'], revision: 'r1', databaseKeys: [], noDatabase: false, noProduction: false }, ...fields,
})
const dto = (repos: EpicBranchRepoDto[], fields: Partial<EpicBranchesDto> = {}): EpicBranchesDto => ({ epicId: 'e1', editable: true, blocked: null, repos, ...fields })
const difference = (...titles: string[]) => ({ total: titles.length, partial: false, commits: titles.map((title) => ({ sha: NEW, title, author: 'dono', at: AT, url: 'https://github.com/o/app/commit/b' })) })
const comparison: BranchComparisonDto = { repo: 'o/app', branch: 'epic/x', finalBranch: 'main', branchSha: OLD, finalSha: NEW, incoming: difference('corrige login'), outgoing: difference('tela nova', 'api nova'), comparedAt: AT }
const syncReview = (fields: Partial<SyncReviewDto> = {}): SyncReviewDto => ({ comparison, token: 'tk', upToDate: false, conflicts: [], openWorkbenches: [], blockers: [], ...fields })
const publishReview = (fields: Partial<PublishReviewDto['repos'][number]> = {}): PublishReviewDto => ({
  token: 'pk', excluded: [], repos: [{ projectId: 'p1', projectName: 'App', repo: 'o/app', branch: 'epic/x', sha: NEW, current: null, deliveries: [delivery('OPE-2')], pending: [], blockers: [], sharedVariables: [], telemetry: { enabled: false, blocked: null, delivered: null }, ...fields }],
})
const reply = (data: unknown) => ({ data: { success: true, data } })

let answers: Record<string, unknown> = {}
let client: QueryClient
const mount = (ui: ReactElement) => render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
const show = async (repos: EpicBranchRepoDto[], fields: Partial<EpicBranchesDto> = {}) => {
  mocks.get.mockResolvedValue(reply(dto(repos, fields)))
  mount(<BranchesSection epicId="e1" />)
  await waitFor(() => expect(screen.queryByRole('status', { name: 'Carregando a branch do épico e o ambiente de teste' })).toBeNull())
}
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const dialog = () => within(screen.getByRole('dialog'))
const alert = () => within(screen.getByRole('alertdialog'))
const sent = (action: string) => mocks.post.mock.calls.filter(([, body]) => (body as { action?: string }).action === action)

beforeEach(() => {
  vi.clearAllMocks()
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  answers = { compare: comparison, review: syncReview(), start: { outcome: 'synced', message: 'Sincronizada', sync: sync() }, publish: { publicationId: 'pub' } }
  mocks.post.mockImplementation(async (path: string, body: { action: string }) => reply(body.action === 'review' && path.endsWith('/branches') ? (answers.publishReview ?? publishReview()) : answers[body.action]))
  mocks.remove.mockResolvedValue(reply(dto([repo({ environment: environment({ status: 'stopping' }) })])))
})

describe('estados da seção', () => {
  it('carregando, erro com nova tentativa e vazio', async () => {
    mocks.get.mockRejectedValueOnce(new Error('rede'))
    mount(<BranchesSection epicId="e1" />)
    expect(screen.getByRole('status', { name: 'Carregando a branch do épico e o ambiente de teste' })).toBeTruthy()
    await screen.findByRole('alert')
    mocks.get.mockResolvedValue(reply(dto([repo({ branch: null, finalBranch: null, excluded: 'Usa a branch da central.' })])))
    fireEvent.click(button('Tentar novamente'))
    expect(await screen.findByText('Nenhum repositório usa uma branch do épico.')).toBeTruthy()
  })

  it('na página do épico, some quando não há branch nem ambiente', async () => {
    mocks.get.mockResolvedValue(reply(dto([])))
    const { container } = mount(<EpicBranchesCard epicId="e1" expected />)
    await waitFor(() => expect(container.textContent).toBe(''))
  })

  it('épico concluído: não publica nem sincroniza, mas ainda encerra', async () => {
    await show([repo({ environment: environment() })], { editable: false })
    expect(screen.getByText(/Ainda há um ambiente de teste deste épico/)).toBeTruthy()
    for (const name of ['Sincronizar', 'Atualizar']) fireEvent.click(button(name))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(button('Encerrar'))
    expect(screen.getByRole('alertdialog', { name: /Encerrar o ambiente de teste de App/ })).toBeTruthy()
  })
})

describe('sincronização', () => {
  it('mostra as diferenças nos dois sentidos', async () => {
    await show([repo()])
    expect(await screen.findByText(/A trazer de main/)).toBeTruthy()
    expect(screen.getByText(/Só na branch do épico/)).toBeTruthy()
  })

  it('GitHub fora do ar: explica e permite comparar de novo', async () => {
    mocks.post.mockRejectedValueOnce(new Error('rede'))
    await show([repo()])
    expect(await screen.findByText('Não foi possível comparar as branches.')).toBeTruthy()
    fireEvent.click(button(/Comparar agora/))
    expect(await screen.findByText(/A trazer de main/)).toBeTruthy()
  })

  it('só grava depois da confirmação, com o token da revisão', async () => {
    await show([repo()])
    fireEvent.click(button('Sincronizar'))
    await dialog().findByText(/main bbbbbbb → epic\/x aaaaaaa/)
    expect(sent('start')).toHaveLength(0)
    fireEvent.click(dialog().getByRole('button', { name: 'Sincronizar' }))
    await waitFor(() => expect(sent('start')).toEqual([['/epics/e1/branches/p1', { action: 'start', token: 'tk' }]]))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('já atualizada: diz isso e não deixa confirmar', async () => {
    answers.review = syncReview({ upToDate: true })
    await show([repo()])
    fireEvent.click(button('Sincronizar'))
    expect(await dialog().findByText('A branch do épico já está atualizada.')).toBeTruthy()
    expect(dialog().getByRole('button', { name: 'Sincronizar' }).hasAttribute('disabled')).toBe(true)
  })

  it('conflito: lista os arquivos e oferece o PR', async () => {
    answers.review = syncReview({ conflicts: ['src/a.ts'], openWorkbenches: ['OPE-5'] })
    await show([repo()])
    fireEvent.click(button('Sincronizar'))
    expect(await dialog().findByText('src/a.ts')).toBeTruthy()
    expect(dialog().getByText(/Mesas abertas nesta branch: OPE-5/)).toBeTruthy()
    expect(dialog().getByRole('button', { name: 'Abrir PR para resolver' })).toBeTruthy()
  })

  it('PR aberto: leva ao PR e oferece concluir ou cancelar', async () => {
    await show([repo({ sync: sync({ status: 'pull_open', pull: { number: 9, url: 'https://github.com/o/app/pull/9' }, conflicts: ['src/a.ts'], endedAt: null }) })])
    expect(screen.getByRole('link', { name: /Resolver no PR #9/ }).getAttribute('href')).toBe('https://github.com/o/app/pull/9')
    expect(screen.queryByRole('button', { name: 'Sincronizar' })).toBeNull()
    fireEvent.click(button('Cancelar sincronização'))
    expect(sent('cancel')).toHaveLength(0)
    fireEvent.click(alert().getByRole('button', { name: 'Fechar o PR' }))
    await waitFor(() => expect(sent('cancel')).toHaveLength(1))
  })
})

describe('ambiente de teste', () => {
  it('no ar: endereço, commit, entregas e o que ficou de fora', async () => {
    await show([repo({ environment: environment() })])
    const panel = within(screen.getByRole('region', { name: 'Ambiente de teste de App' }))
    expect(panel.getByRole('link', { name: /Abrir ambiente/ }).getAttribute('href')).toBe('http://10.0.0.1:3170')
    expect(panel.getByText('aaaaaaa')).toBeTruthy()
    expect(panel.getByText(/OPE-2/)).toBeTruthy()
    expect(panel.getByText(/OPE-3/)).toBeTruthy()
  })

  it('desatualizado: avisa e a versão mostrada continua a publicada', async () => {
    await show([repo({ environment: environment({ outdated: true, latestSha: NEW }) })])
    expect(screen.getByText('Desatualizado')).toBeTruthy()
    expect(screen.getByText(/avançou para bbbbbbb/)).toBeTruthy()
    expect(screen.getByText('aaaaaaa')).toBeTruthy()
  })

  it('publicando: mostra a etapa atual e não aceita outra publicação', async () => {
    await show([repo({ environment: environment({ status: 'building', target: version(NEW) }) })])
    const steps = within(screen.getByRole('list', { name: 'Etapas da publicação' })).getAllByRole('listitem')
    expect(steps.filter((step) => step.getAttribute('aria-current') === 'step')).toHaveLength(1)
    fireEvent.click(button('Atualizar'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('falha: mostra o motivo e publica de novo', async () => {
    await show([repo({ environment: environment({ status: 'failed', published: null, url: null, message: 'O build falhou.' }) })])
    expect(screen.getByRole('alert').textContent).toBe('O build falhou.')
    expect(button('Publicar de novo')).toBeTruthy()
    expect(button('Log')).toBeTruthy()
  })

  it('serviço da produção só publica com aceite', async () => {
    answers.publishReview = publishReview({ sharedVariables: ['S3_BUCKET'] })
    await show([repo()])
    fireEvent.click(button('Publicar'))
    const accept = await dialog().findByRole('checkbox', { name: /serviços da produção/ })
    const confirm = () => dialog().getByRole('button', { name: 'Publicar' })
    expect(confirm().hasAttribute('disabled')).toBe(true)
    fireEvent.click(accept)
    fireEvent.click(confirm())
    await waitFor(() => expect(sent('publish')).toEqual([['/epics/e1/branches', { action: 'publish', projectIds: ['p1'], token: 'pk', acceptShared: true, telemetry: [] }]]))
  })

  it('banco da produção impede a publicação, sem opção de aceite', async () => {
    answers.publishReview = publishReview({ blockers: ['MONGODB_URI usa o banco da produção.'], sharedVariables: ['S3_BUCKET'] })
    await show([repo()])
    fireEvent.click(button('Publicar'))
    expect(await dialog().findByText(/usa o banco da produção/)).toBeTruthy()
    expect(dialog().queryByRole('checkbox')).toBeNull()
    expect(dialog().getByRole('button', { name: 'Publicar' }).hasAttribute('disabled')).toBe(true)
  })

  it('encerrar confirma antes, e apagar volumes começa desmarcado', async () => {
    await show([repo({ environment: environment() })])
    fireEvent.click(button('Encerrar'))
    expect(mocks.remove).not.toHaveBeenCalled()
    fireEvent.click(alert().getByRole('button', { name: 'Encerrar ambiente' }))
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('/epics/e1/branches/p1/environment', { data: { removeVolumes: false, revision: 'pub::t1' } }))
  })

  it('encerrar mostra a versão que será derrubada; outra publicação no meio pede nova conferência', async () => {
    await show([repo({ environment: environment() })])
    fireEvent.click(button('Encerrar'))
    expect(alert().getByText(/No ar: aaaaaaa/)).toBeTruthy()
    fireEvent.click(alert().getByRole('checkbox'))
    mocks.get.mockResolvedValue(reply(dto([repo({ environment: environment({ revision: 'pub2::t2', published: version(NEW) }) })])))
    await act(async () => void (await client.invalidateQueries()))
    const confirm = () => alert().getByRole('button', { name: 'Encerrar ambiente' })
    await waitFor(() => expect(confirm().hasAttribute('disabled')).toBe(true))
    expect(alert().getByText(/No ar: aaaaaaa/)).toBeTruthy()
    fireEvent.click(alert().getByRole('button', { name: 'Ver a versão atual' }))
    expect(alert().getByText(/No ar: bbbbbbb/)).toBeTruthy()
    // O aceite de apagar volumes era da versão anterior.
    fireEvent.click(confirm())
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('/epics/e1/branches/p1/environment', { data: { removeVolumes: false, revision: 'pub2::t2' } }))
  })

  it('branch que não pôde ser lida aparece com o motivo, sem commit', async () => {
    answers.publishReview = publishReview({ sha: null, deliveries: [], blockers: ['Não foi possível ler a branch epic/x no GitHub.'] })
    await show([repo()])
    fireEvent.click(button('Publicar'))
    expect(await dialog().findByText(/Não foi possível ler a branch/)).toBeTruthy()
    expect(dialog().getByRole('button', { name: 'Publicar' }).hasAttribute('disabled')).toBe(true)
  })

  it('variáveis: mostra só o nome, e o valor vem na hora ao visualizar', async () => {
    mocks.post.mockImplementation(async (path: string, body: { action?: string }) => reply(path.endsWith('/reveal') ? { value: 'mongodb://teste' } : answers[body.action!]))
    await show([repo()])
    fireEvent.click(button(/Variáveis \(1\)/))
    expect(dialog().getByText('MONGODB_URI')).toBeTruthy()
    expect(document.body.innerHTML).not.toContain('mongodb://teste')
    fireEvent.click(dialog().getByRole('button', { name: /Visualizar/ }))
    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/epics/e1/branches/p1/variables/reveal', { key: 'MONGODB_URI' }))
    expect(JSON.stringify(client.getQueryCache().getAll().map((query) => query.state.data))).not.toContain('mongodb://teste')
  })
})
