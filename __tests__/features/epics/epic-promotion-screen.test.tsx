/** @vitest-environment happy-dom */

import type { ReactElement } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Aba Entrega final (OPE-291): cartões, próximo passo, confirmações e estados de carregamento, vazio e erro. */

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('framer-motion', async () => (await import('../../helpers/framer-motion')).framerMotionMock())
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api: { get: mocks.get, post: mocks.post } }))
vi.mock('@/lib/pusher/client', () => ({ isPusherClientAvailable: () => false, acquireChannel: vi.fn(), releaseChannel: vi.fn() }))

import { EpicPromotionCard } from '@/features/epics/components/promotion/EpicPromotionCard'
import { PromotionSection } from '@/features/epics/components/promotion/PromotionSection'
import { epicPromotionsKey } from '@/features/epics/hooks/useEpicPromotions'
import { ATTENTION_TABS, attentionItems } from '@/features/epics/execution/attention'
import { sampleGraph } from '@/features/epics/graph/sample'
import { NODE_KINDS } from '@/features/epics/graph/node-kinds'
import type { EpicPromotionsDto, RepoPromotionDto } from '@/features/epics/promotion/types'
import { check, childOf, pullFacts, repoDto } from '../../helpers/epic-promotion'

const dto = (repos: RepoPromotionDto[], fields: Partial<EpicPromotionsDto> = {}): EpicPromotionsDto => ({ epicId: 'e1', epicCode: 'OPE-1', readOnly: null, readyToConclude: false, repos, ...fields })
const reply = (data: EpicPromotionsDto) => ({ data: { success: true, data } })
const approval = { by: 'dono', at: '2026-12-28T12:00:00.000Z' }

let client: QueryClient
const mount = (ui: ReactElement) => render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
const show = async (repos: RepoPromotionDto[], fields: Partial<EpicPromotionsDto> = {}, onConclude: (() => void) | null = null) => {
  mocks.get.mockResolvedValue(reply(dto(repos, fields)))
  mount(<PromotionSection epicId="e1" onConclude={onConclude} />)
  await waitFor(() => expect(screen.queryByRole('status', { name: 'Carregando a entrega final' })).toBeNull())
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const dialog = () => within(screen.getByRole('dialog'))
const confirm = (name: string | RegExp) => fireEvent.click(dialog().getByRole('button', { name }))

beforeEach(() => {
  vi.clearAllMocks()
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  mocks.post.mockImplementation(async () => reply(dto([repoDto()])))
})

describe('estados da seção', () => {
  it('carregando, vazio e erro com nova tentativa', async () => {
    mocks.get.mockRejectedValueOnce(new Error('rede'))
    mount(<PromotionSection epicId="e1" onConclude={null} />)
    expect(screen.getByRole('status', { name: 'Carregando a entrega final' })).toBeTruthy()
    await screen.findByRole('alert')
    mocks.get.mockResolvedValue(reply(dto([])))
    click('Tentar novamente')
    expect(await screen.findByText('Nenhum repositório usa uma branch do épico.')).toBeTruthy()
  })

  it('na página do épico, some quando nenhum repositório usa branch do épico', async () => {
    mocks.get.mockResolvedValue(reply(dto([])))
    const { container } = mount(<EpicPromotionCard epicId="e1" expected onConclude={null} />)
    expect(screen.getByText('Entrega final')).toBeTruthy()
    await waitFor(() => expect(container.textContent).toBe(''))
  })

  it('épico arquivado: mostra tudo e não deixa agir', async () => {
    await show([repoDto()], { readOnly: 'O épico está arquivado.' })
    click('Abrir PR')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('cartão', () => {
  it('mostra o progresso por repositório e só um próximo passo em cada', async () => {
    await show([repoDto({ projectId: 'p2', projectName: 'Site', stage: 'delivered', merge: { at: approval.at, sha: 'abc', via: 'opex', url: 'https://github.com/o/site/pull/1' } }), repoDto()])
    expect(screen.getByText('1 de 2 repositórios entregues')).toBeTruthy()
    expect(within(screen.getByRole('listitem', { name: 'Site' })).queryAllByRole('button')).toHaveLength(0)
    expect(within(screen.getByRole('listitem', { name: 'App' })).getAllByRole('button').map((item) => item.textContent?.trim())).toEqual(['Abrir PR', 'Conferir agora'])
  })

  it('separa incluídas, pendentes, fora da entrega e commits sem tarefa', async () => {
    const children = [childOf('OPE-2'), childOf('OPE-3', { situation: 'pending', reason: 'Mesa aberta' }), childOf('OPE-4', { situation: 'excluded', reason: 'Arquivada' })]
    await show([repoDto({ children, stage: 'developing', comparison: { ...repoDto().comparison!, extras: [{ sha: 'abcdef123', subject: 'ajuste manual' }], extraCount: 1 } })])
    expect(screen.getByText('Pendentes (1)')).toBeTruthy()
    expect(screen.getByText(/Mesa aberta/)).toBeTruthy()
    expect(screen.getByText('Fora desta entrega (1)')).toBeTruthy()
    expect(screen.getByText(/ajuste manual/)).toBeTruthy()
  })

  it('PR bloqueado: motivo com link e nenhum botão de merge', async () => {
    await show([repoDto({ stage: 'blocked', approval, pull: pullFacts({ checks: [check('Vitest', 'failed')] }), impediments: [{ id: 'failed_checks', message: 'Verificação com falha: Vitest.', url: 'https://ci.test/1', wait: false }] })])
    expect(screen.getByText(/Verificação com falha: Vitest/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Fazer merge/ })).toBeNull()
  })

  it('GitHub fora do ar: mantém o último estado e avisa', async () => {
    await show([repoDto({ stage: 'approve', pull: pullFacts(), error: 'GitHub indisponível' })])
    expect(screen.getByRole('alert').textContent).toContain('GitHub indisponível. Mostrando o estado de')
    expect(screen.getByRole('link', { name: /PR #100/ })).toBeTruthy()
  })

  it('tudo entregue: sugere concluir, sem concluir sozinho', async () => {
    const onConclude = vi.fn()
    await show([repoDto({ stage: 'delivered' })], { readyToConclude: true }, onConclude)
    expect(onConclude).not.toHaveBeenCalled()
    click('Concluir épico')
    expect(onConclude).toHaveBeenCalledOnce()
    expect(mocks.post).not.toHaveBeenCalled()
  })
})

describe('confirmações', () => {
  it('nada vai ao servidor antes da confirmação', async () => {
    await show([repoDto()])
    click('Abrir PR')
    expect(mocks.post).not.toHaveBeenCalled()
    confirm('Abrir PR')
    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/epics/e1/promotions/p1', { action: 'open', branch: 'epic/x', target: 'main', baseSha: 'bbbb2222', headSha: 'aaaa1111', children: ['id-OPE-2'] }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('sem a lista do que será levado, não há o que confirmar', async () => {
    await show([repoDto({ comparison: null })])
    expect((screen.queryByRole('button', { name: 'Abrir PR' }) as HTMLButtonElement | null)?.disabled ?? true).toBe(true)
    expect(screen.getByRole('button', { name: /Conferir agora/ })).toBeTruthy()
  })

  it('reabrir envia o PR e o conteúdo mostrados', async () => {
    await show([repoDto({ stage: 'closed', pull: pullFacts({ state: 'closed' }) })])
    click(/Reabrir/)
    confirm(/Reabrir/)
    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/epics/e1/promotions/p1', { action: 'reopen', branch: 'epic/x', target: 'main', baseSha: 'bbbb2222', headSha: 'aaaa1111', children: ['id-OPE-2'], prNumber: 100 }))
  })

  it('épico arquivado com o diálogo aberto trava a confirmação', async () => {
    const repo = repoDto({ stage: 'delivered', cleanup: { state: 'available', message: null, at: null } })
    await show([repo])
    click('Apagar branch do épico')
    client.setQueryData(epicPromotionsKey('e1'), dto([repo], { readOnly: 'O épico está arquivado.' }))
    await waitFor(() => expect(dialog().getByRole('alert').textContent).toContain('O épico está arquivado.'))
    expect((dialog().getByRole('button', { name: 'Apagar branch do épico' }) as HTMLButtonElement).disabled).toBe(true)
    expect(mocks.post).not.toHaveBeenCalled()
  })

  it('aprovar envia exatamente o que foi mostrado', async () => {
    await show([repoDto({ stage: 'approve', pull: pullFacts() })])
    click('Aprovar conteúdo')
    confirm('Aprovar conteúdo')
    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/epics/e1/promotions/p1', { action: 'approve', prNumber: 100, headSha: 'aaaa1111', target: 'main', children: ['id-OPE-2'] }))
  })

  it('merge com aviso só libera depois do aceite', async () => {
    await show([repoDto({ stage: 'merge', approval, pull: pullFacts({ checks: [] }), acceptances: [{ id: 'no_checks', message: 'Nenhuma verificação rodou neste commit.' }] })])
    click('Fazer merge em main')
    const button = dialog().getByRole('button', { name: 'Fazer merge em main' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.click(dialog().getByRole('checkbox'))
    expect(button.disabled).toBe(false)
    fireEvent.click(button)
    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/epics/e1/promotions/p1', { action: 'merge', prNumber: 100, headSha: 'aaaa1111', target: 'main', baseSha: 'bbbb2222', accepted: ['no_checks'] }))
  })

  it('commit novo com o diálogo aberto trava o botão até a pessoa ver o estado atual', async () => {
    await show([repoDto({ stage: 'approve', pull: pullFacts() })])
    click('Aprovar conteúdo')
    client.setQueryData(epicPromotionsKey('e1'), dto([repoDto({ stage: 'approve', pull: pullFacts({ headSha: 'cccc3333' }) })]))
    await waitFor(() => expect(dialog().getByText(/A entrega mudou/)).toBeTruthy())
    expect((dialog().getByRole('button', { name: 'Aprovar conteúdo' }) as HTMLButtonElement).disabled).toBe(true)
    confirm('Ver como está agora')
    confirm('Aprovar conteúdo')
    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ headSha: 'cccc3333' })))
  })

  it('destino que andou com o diálogo de abrir aberto trava o botão', async () => {
    await show([repoDto()])
    click('Abrir PR')
    client.setQueryData(epicPromotionsKey('e1'), dto([repoDto({ comparison: { ...repoDto().comparison!, baseSha: 'dddd4444' } })]))
    await waitFor(() => expect(dialog().getByText(/A entrega mudou/)).toBeTruthy())
    expect((dialog().getByRole('button', { name: 'Abrir PR' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('destino protegido: explica que o merge é no GitHub e não oferece o botão', async () => {
    await show([repoDto({ stage: 'github', approval, pull: pullFacts({ baseProtected: true }), impediments: [{ id: 'protected', message: 'main é protegida: faça o merge no PR, no GitHub.', url: null, wait: false }] })])
    expect(screen.getByText('Pronto para o merge no GitHub')).toBeTruthy()
    expect(screen.getByText(/main é protegida/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Fazer merge/ })).toBeNull()
  })

  it('falha fica no diálogo, que continua aberto', async () => {
    mocks.post.mockRejectedValue(new Error('x'))
    await show([repoDto()])
    click('Abrir PR')
    confirm('Abrir PR')
    expect(await dialog().findByRole('alert')).toBeTruthy()
  })

  it('apagar a branch é uma ação à parte, com confirmação', async () => {
    await show([repoDto({ stage: 'delivered', cleanup: { state: 'available', message: null, at: null } })])
    click('Apagar branch do épico')
    expect(mocks.post).not.toHaveBeenCalled()
    confirm('Apagar branch do épico')
    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/epics/e1/promotions/p1', { action: 'cleanup', branch: 'epic/x' }))
  })
})

describe('Precisa de mim', () => {
  const root = sampleGraph(1).nodes[0]!
  const items = (promotions: RepoPromotionDto[], divergences = 0) => attentionItems({ nodes: [root], tasks: [], divergences, promotions })

  it('um item só para a tarefa principal, que abre a aba Entrega final', () => {
    const list = items([repoDto(), repoDto({ projectName: 'Site', stage: 'merge' })], 2)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ kind: 'promotion', detail: 'App: pronto para abrir o PR; Site: pronto para o merge; 2 diferenças para decidir com o GitHub' })
    expect(ATTENTION_TABS.promotion).toBe('entrega')
  })

  it('o que anda sozinho não chama o dono', () => {
    expect(items([repoDto({ stage: 'waiting' }), repoDto({ stage: 'developing' }), repoDto({ stage: 'delivered' })])).toEqual([])
  })

  it('a aba existe só na tarefa principal', () => {
    expect(NODE_KINDS.epic.tabs).toContain('entrega')
    expect(NODE_KINDS.delivery.tabs).not.toContain('entrega')
  })
})
