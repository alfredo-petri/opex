/** @vitest-environment happy-dom */

import type { ReactElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Telemetria no Ambiente de teste (OPE-293): situações, "Parar de receber" e a opção ao publicar. */

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), remove: vi.fn(), handlers: new Map<string, (event: unknown) => void>() }))
vi.mock('framer-motion', async () => (await import('../../helpers/framer-motion')).framerMotionMock())
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api: { get: mocks.get, post: mocks.post, put: vi.fn(), delete: mocks.remove } }))
vi.mock('@/lib/pusher/client', () => ({
  isPusherClientAvailable: () => true,
  acquireChannel: () => ({ bind: (name: string, handler: (event: unknown) => void) => mocks.handlers.set(name, handler), unbind: vi.fn() }),
  releaseChannel: vi.fn(),
}))

import { EPIC_TELEMETRY_UPDATED_EVENT } from '@/features/epics/branches/rules'
import type { EpicBranchRepoDto, PublishReviewDto, PublishReviewRepoDto } from '@/features/epics/branches/types'
import { EnvironmentTelemetry } from '@/features/epics/components/branches/EnvironmentTelemetry'
import { PublishDialog } from '@/features/epics/components/branches/PublishDialog'
import { TELEMETRY_STATUS, type TelemetryStatus } from '@/features/epics/telemetry/status'
import type { EnvironmentTelemetryDto } from '@/features/epics/telemetry/types'

const AT = '2026-12-29T18:00:00.000Z'
const telemetry = (fields: Partial<EnvironmentTelemetryDto> = {}): EnvironmentTelemetryDto => ({
  publicationId: 'pub1',
  status: 'receiving',
  hint: '',
  revocable: true,
  delivered: true,
  lastReceivedAt: AT,
  period: { from: AT, to: AT },
  losses: { received: 1200, discarded: { invalid: 0, limit: 0, expired: 0, transport: 0 }, missingBatches: 0, sampling: 1 } as unknown as EnvironmentTelemetryDto['losses'],
  coverage: { ratio: 0.97 } as EnvironmentTelemetryDto['coverage'],
  batches: { accepted: 10, duplicated: 0, refused: 0 },
  refusal: null,
  ...fields,
})
const reply = (data: unknown) => ({ data: { success: true, data } })
const mount = (ui: ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>)
const panel = (enabled = true) => mount(<EnvironmentTelemetry epicId="e1" projectId="p1" projectName="App" enabled={enabled} />)
const group = () => within(screen.getByRole('group', { name: 'Telemetria de App' }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.handlers.clear()
  mocks.get.mockResolvedValue(reply(telemetry()))
})
afterEach(cleanup)

describe('situação da telemetria', () => {
  it.each<[TelemetryStatus, Partial<EnvironmentTelemetryDto>, RegExp]>([
    ['waiting', { lastReceivedAt: null }, /Abra o ambiente e use o produto/],
    ['receiving', {}, /1\.200 medições, 97% do período com coleta/],
    ['partial', { losses: { ...telemetry().losses, missingBatches: 2 } }, /Perdas: 2 lotes não chegaram/],
    ['receiving', { losses: { ...telemetry().losses, unplacedBatches: 3 } }, /Perdas: 3 lotes não chegaram em torno do começo do período/],
    ['silent', {}, /Confira se o ambiente responde/],
    ['refused', { refusal: { code: 'INVALID_BATCH', path: 'measurements.0.count', message: 'A soma das faixas difere de count', at: AT } }, /A soma das faixas difere de count/],
    ['off', { revocable: false }, /Receber telemetria desta versão/],
  ])('%s: mostra o nome da situação e o que fazer', async (status, fields, text) => {
    mocks.get.mockResolvedValue(reply(telemetry({ status, hint: TELEMETRY_STATUS[status].hint, ...fields })))
    panel()
    expect(await screen.findByText(TELEMETRY_STATUS[status].label)).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Telemetria de App' }).textContent).toMatch(text)
  })

  it('publicada sem telemetria: diz como ligar e não consulta o servidor', () => {
    panel(false)
    expect(group().getByText(TELEMETRY_STATUS.off.label)).toBeTruthy()
    expect(mocks.get).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Parar de receber' })).toBeNull()
  })

  it('o Compose não entrega as variáveis: explica por que nada chega', async () => {
    mocks.get.mockResolvedValue(reply(telemetry({ status: 'waiting', delivered: false, lastReceivedAt: null })))
    panel()
    expect(await screen.findByText(/O Compose não entrega OPEX_TELEMETRY_\*/)).toBeTruthy()
  })

  it('carregando, erro e nova tentativa', async () => {
    mocks.get.mockRejectedValueOnce(new Error('rede'))
    panel()
    expect(screen.getByRole('status', { name: 'Carregando a telemetria' })).toBeTruthy()
    fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: /Tentar novamente/ }))
    expect(await screen.findByText('Recebendo')).toBeTruthy()
  })

  it('relê no aviso do servidor, só do próprio épico', async () => {
    mocks.get.mockResolvedValue(reply(telemetry({ status: 'waiting', lastReceivedAt: null })))
    panel()
    await screen.findByText('Aguardando dados')
    mocks.get.mockResolvedValue(reply(telemetry()))
    act(() => mocks.handlers.get(EPIC_TELEMETRY_UPDATED_EVENT)?.({ epicId: 'outro', environmentId: 'x' }))
    expect(mocks.get).toHaveBeenCalledTimes(1)
    act(() => mocks.handlers.get(EPIC_TELEMETRY_UPDATED_EVENT)?.({ epicId: 'e1', environmentId: 'env1' }))
    expect(await screen.findByText('Recebendo')).toBeTruthy()
  })
})

describe('parar de receber', () => {
  const ask = async () => {
    panel()
    fireEvent.click(await screen.findByRole('button', { name: 'Parar de receber' }))
    return within(screen.getByRole('alertdialog'))
  }

  it('só revoga depois da confirmação, e a publicação que a pessoa viu', async () => {
    const stopped = telemetry({ status: 'off', revocable: false })
    mocks.remove.mockImplementation(async () => {
      mocks.get.mockResolvedValue(reply(stopped))
      return reply(stopped)
    })
    const dialog = await ask()
    expect(mocks.remove).not.toHaveBeenCalled()
    fireEvent.click(dialog.getByRole('button', { name: 'Parar de receber' }))
    expect(await screen.findByText('Coleta desligada')).toBeTruthy()
    expect(mocks.remove).toHaveBeenCalledWith('/epics/e1/branches/p1/environment/telemetry', { data: { publicationId: 'pub1' } })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('falha: mantém a confirmação aberta com o motivo', async () => {
    mocks.remove.mockRejectedValue(new Error('rede'))
    const dialog = await ask()
    fireEvent.click(dialog.getByRole('button', { name: 'Parar de receber' }))
    expect(await dialog.findByText('Não foi possível parar de receber.')).toBeTruthy()
  })
})

describe('opção ao publicar', () => {
  const open = async (option: Partial<PublishReviewRepoDto['telemetry']>) => {
    const review: PublishReviewDto = {
      token: 'pk',
      excluded: [],
      repos: [{ projectId: 'p1', projectName: 'App', repo: 'o/app', branch: 'epic/x', sha: 'b'.repeat(40), current: null, deliveries: [], pending: [], blockers: [], sharedVariables: [], telemetry: { enabled: false, blocked: null, delivered: null, ...option } }],
    }
    mocks.post.mockImplementation(async (_path: string, body: { action: string }) => reply(body.action === 'review' ? review : { publicationId: 'pub' }))
    mount(<PublishDialog epicId="e1" repos={[{ projectId: 'p1', projectName: 'App' } as EpicBranchRepoDto]} initial={['p1']} onClose={vi.fn()} />)
    return (await screen.findByRole('checkbox', { name: 'Receber telemetria desta versão de App' })) as HTMLInputElement
  }
  const publish = async () => {
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Publicar' }))
    await waitFor(() => expect(mocks.post.mock.calls.some(([, body]) => body.action === 'publish')).toBe(true))
    return mocks.post.mock.calls.find(([, body]) => body.action === 'publish')![1].telemetry
  }

  it('começa desligada e só vai no pedido quando a pessoa liga', async () => {
    const option = await open({})
    expect(option.checked).toBe(false)
    fireEvent.click(option)
    expect(await publish()).toEqual(['p1'])
  })

  it('lembra a última escolha', async () => {
    const option = await open({ enabled: true })
    expect(option.checked).toBe(true)
    expect(await publish()).toEqual(['p1'])
  })

  it('sem URL pública do Opex: bloqueada com o motivo, mesmo se antes estava ligada', async () => {
    const option = await open({ enabled: true, blocked: 'Configure a URL pública do Opex.' })
    expect(option.disabled).toBe(true)
    expect(screen.getByText('Configure a URL pública do Opex.')).toBeTruthy()
    expect(await publish()).toEqual([])
  })
})
