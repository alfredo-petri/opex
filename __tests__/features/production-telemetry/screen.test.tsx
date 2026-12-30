/** @vitest-environment happy-dom */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { lightDuration, releaseDetail } from '../../helpers/production-detail'

/** Aba Telemetria do projeto (OPE-294) com os hooks reais; só o HTTP é simulado. */

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), remove: vi.fn(), handlers: new Map<string, (payload: unknown) => void>() }))
vi.mock('framer-motion', async () => (await import('../../helpers/framer-motion')).framerMotionMock())
vi.mock('next/navigation', () => ({ usePathname: () => window.location.pathname, useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams(window.location.search) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api: { get: mocks.get, post: mocks.post, put: vi.fn(), delete: mocks.remove } }))
vi.mock('@/lib/pusher/client', () => ({
  isPusherClientAvailable: () => true,
  acquireChannel: () => ({ bind: (event: string, handler: (payload: unknown) => void) => mocks.handlers.set(event, handler), unbind: vi.fn() }),
  releaseChannel: vi.fn(),
}))
vi.mock('@nandobfer/integracoes/telemetria/react', () => ({ useTelemetry: () => ({ start: () => ({ ok: vi.fn(), error: vi.fn(), cancel: vi.fn() }) }) }))

import { ProjectPage } from '@/features/observability/components/ProjectPage'
import { OBSERVABILITY_UPDATED_EVENT } from '@/features/observability/constants'
import { PRODUCTION_STATUS, type ProductionStatus } from '@/features/production-telemetry/status'
import type { ProductionTelemetryDto } from '@/features/production-telemetry/types'

const AT = '2026-12-29T18:00:00.000Z'
const URL_ = '/observability/projects/dndicas/telemetry'
const SECRET = 'mt_prd_segredo'

const { reading, ...detail } = releaseDetail(lightDuration('classic', 30), lightDuration('rust', 210), lightDuration('rust', 12, { metric: 'wait' }))
const state = (change: Partial<ProductionTelemetryDto> = {}): ProductionTelemetryDto => ({
  configured: true,
  blocked: null,
  revokeBlocked: null,
  revision: 3,
  credentialSince: AT,
  previousUntil: null,
  revokedAt: null,
  proof: 'actions',
  status: 'receiving',
  hint: '',
  onAir: { id: 'v1', label: 'c1bb1fa', since: AT },
  unproven: null,
  lastReceivedAt: AT,
  period: { from: AT, to: AT },
  coverage: { ratio: 0.97, holes: [] },
  losses: { ...reading.losses, received: 1200, sampling: 0.5 },
  batches: { accepted: 10, duplicated: 2, refused: [{ code: 'INVALID_BATCH', message: 'Lote fora do contrato', count: 4 }] },
  refusal: null,
  versions: [
    { id: 'v1', label: 'c1bb1fa', current: true, startedAt: [AT], lastReceivedAt: AT, accepted: 8, duplicated: 0, refused: [] },
    { id: 'v0', label: 'aaaaaaa', current: false, startedAt: [AT], lastReceivedAt: AT, accepted: 2, duplicated: 0, refused: [] },
  ],
  ...change,
})

let telemetry: ProductionTelemetryDto
const reply = (data: unknown) => ({ data: { success: true, data } })
const refusal = (error: string) => Object.assign(new Error('409'), { isAxiosError: true, response: { status: 409, data: { success: false, error } } })
const reads = (url: string) => mocks.get.mock.calls.filter(([path]) => path === url).length
const page = (search = '?aba=telemetria') => {
  window.history.replaceState(null, '', `/observabilidade/dndicas${search}`)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ProjectPage project="dndicas" name="Dndicas" archivedAt={null} />
    </QueryClientProvider>,
  )
  return client
}
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.handlers.clear()
  telemetry = state()
  mocks.get.mockImplementation(async (url: string) => {
    if (url === URL_) return reply(telemetry)
    if (url.startsWith(`${URL_}/`)) return reply(detail)
    if (url === '/observability/options') return reply({ environments: ['production'], releases: [], features: [], operations: [], tasks: [], epics: [] })
    throw new Error('sem resposta')
  })
  mocks.post.mockImplementation(async (url: string) => {
    if (url === URL_) return reply({ variables: [{ key: 'URL', value: 'https://opex.test' }, { key: 'TOKEN', value: SECRET }], previousUntil: null })
    throw new Error('sem resposta')
  })
  mocks.remove.mockResolvedValue(reply({ revoked: true }))
})
afterEach(cleanup)

it('abre pela aba, esconde os filtros e mostra a versão no ar com as duas amostras e o que falta', async () => {
  page('')
  expect(screen.getByRole('button', { name: 'Versão' })).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Telemetria' }))
  const pairs = within(await screen.findByRole('list', { name: 'Comparações da versão' }))
  expect(pairs.getByRole('row', { name: /Clássico 30 7 ms/ })).toBeTruthy()
  expect(pairs.getByRole('row', { name: /Rust 210 7 ms/ })).toBeTruthy()
  expect(screen.getByRole('list', { name: 'O que falta coletar' }).textContent).toContain('Clássico: 0 de 30 · Rust: 12 de 30')
  expect(screen.getByRole('group', { name: 'Operações medidas' }).textContent).toContain('até 8 ms: 210')
  expect(screen.getByRole('list', { name: 'Tempo acumulado por etapa' }).textContent).toContain('1,5 s em 210 medições')
  expect(screen.queryByRole('button', { name: 'Funcionalidade' })).toBeNull()
  expect(window.location.search).toContain('aba=telemetria')
})

it('abre a versão pedida na URL', async () => {
  page('?aba=telemetria&versao=v0')
  await screen.findByRole('group', { name: 'Operações medidas' })
  expect([reads(`${URL_}/v0`), reads(`${URL_}/v1`)]).toEqual([1, 0])
})

it('mostra cobertura, amostragem, lotes e as recusas por motivo', async () => {
  page()
  const facts = await screen.findByRole('region', { name: 'Últimas 24 horas da versão no ar' })
  expect(facts.textContent).toMatch(/1\.200 medições.*97%.*50%.*Nenhuma/)
  expect(screen.getByText('10 aceitos, 2 repetidos, 4 recusados')).toBeTruthy()
  expect(screen.getByRole('list', { name: 'Recusas por motivo' }).textContent).toContain('4 · Lote fora do contrato')
})

it.each<[ProductionStatus, Partial<ProductionTelemetryDto>, RegExp]>([
  ['off', { configured: false, credentialSince: null, versions: [] }, /Gere a credencial/],
  ['waiting', { lastReceivedAt: null, versions: [] }, /publique uma versão que envie telemetria/],
  ['receiving', {}, /desde 29\/12\/2026/],
  ['partial', {}, /As análises mostram o que faltou/],
  ['silent', {}, /Confira se a aplicação está no ar/],
  ['refused', { refusal: { code: 'INVALID_BATCH', path: 'measurements.0.count', message: 'A soma das faixas difere', at: AT } }, /A soma das faixas difere em measurements\.0\.count/],
  ['unproven', { unproven: { commit: 'b'.repeat(40), at: AT } }, /Última versão sem prova: bbbbbbb/],
])('%s: diz a situação e o que fazer', async (status, change, text) => {
  telemetry = state({ status, hint: PRODUCTION_STATUS[status].hint, ...change })
  page()
  expect(await screen.findByText(PRODUCTION_STATUS[status].label)).toBeTruthy()
  expect(document.body.textContent).toMatch(text)
})

it('gera a credencial só depois de confirmar e mostra o valor uma única vez', async () => {
  telemetry = state({ configured: false, revision: 0, status: 'off', versions: [] })
  const client = page()
  await screen.findByText('Nenhuma credencial gerada.')
  press('Gerar credencial')
  expect(mocks.post.mock.calls.filter(([url]) => url === URL_)).toHaveLength(0)
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Gerar credencial' }))
  const shown = await screen.findByLabelText('Variáveis da telemetria')
  expect(shown.textContent).toBe(`URL=https://opex.test\nTOKEN=${SECRET}`)
  expect(mocks.post).toHaveBeenCalledWith(URL_, { revision: 0 })
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  press('Copiar variáveis')
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(shown.textContent))
  press('Já copiei')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(document.body.textContent).not.toContain(SECRET)
  await waitFor(() => expect(JSON.stringify([client.getMutationCache().getAll().map(({ state: saved }) => saved.data), client.getQueryCache().getAll().map(({ state: saved }) => saved.data)])).not.toContain(SECRET))
})

it('trocar avisa que a anterior vale por 24 horas; a recusa aparece e não mostra valor', async () => {
  mocks.post.mockImplementation(async (url: string) => {
    throw url === URL_ ? refusal('A credencial mudou em outro lugar.') : new Error('sem resposta')
  })
  page()
  await screen.findByText(/Em uso desde/)
  press('Trocar credencial')
  const dialog = within(screen.getByRole('alertdialog'))
  expect(dialog.getByText(/ainda vale por 24 horas/)).toBeTruthy()
  fireEvent.click(dialog.getByRole('button', { name: 'Trocar credencial' }))
  expect((await dialog.findByRole('alert')).textContent).toBe('A credencial mudou em outro lugar.')
  expect(screen.queryByLabelText('Variáveis da telemetria')).toBeNull()
})

it('revoga com a revisão que a pessoa viu', async () => {
  page()
  await screen.findByText(/Em uso desde/)
  press('Revogar')
  expect(mocks.remove).not.toHaveBeenCalled()
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Revogar credencial' }))
  await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith(URL_, { data: { revision: 3 } }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
})

it('na prévia não abre a confirmação de revogar', async () => {
  telemetry = state({ revokeBlocked: 'Não dá para revogar a credencial na prévia.' })
  page()
  await screen.findByText(/Em uso desde/)
  expect(screen.getByRole('button', { name: 'Revogar' }).getAttribute('aria-disabled')).toBe('true')
  press('Revogar')
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it('bloqueada diz o motivo e não gera', async () => {
  telemetry = state({ configured: false, blocked: 'Não dá para configurar na prévia.', status: 'off', versions: [] })
  page()
  await screen.findByText('Não dá para configurar na prévia.')
  press('Gerar credencial')
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it('a falha permite tentar de novo', async () => {
  const answer = mocks.get.getMockImplementation()!
  mocks.get.mockImplementation(async (url: string) => {
    if (url === URL_) throw refusal('Banco fora do ar.')
    return answer(url)
  })
  page()
  await screen.findByText('Banco fora do ar.')
  mocks.get.mockImplementation(answer)
  press('Tentar novamente')
  expect(await screen.findByText('Situação da coleta')).toBeTruthy()
})

it('o aviso do servidor relê a situação e a versão aberta', async () => {
  page()
  await screen.findByRole('group', { name: 'Operações medidas' })
  act(() => mocks.handlers.get(OBSERVABILITY_UPDATED_EVENT)?.({ project: 'outro', part: 'telemetry' }))
  expect(reads(URL_)).toBe(1)
  telemetry = state({ status: 'silent', hint: PRODUCTION_STATUS.silent.hint })
  act(() => mocks.handlers.get(OBSERVABILITY_UPDATED_EVENT)?.({ project: 'dndicas', part: 'telemetry' }))
  expect(await screen.findByText('Sem receber')).toBeTruthy()
  await waitFor(() => expect(reads(`${URL_}/v1`)).toBe(2))
})
