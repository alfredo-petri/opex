/** @vitest-environment happy-dom */

import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Página do épico no celular (OPE-288): o que fica à vista, a folha "Mais ações" e as barras do pé. As medidas são conferidas no aparelho. */

const mocks = vi.hoisted(() => ({ get: vi.fn(), fitBounds: vi.fn(), setCenter: vi.fn(), search: '' }))

vi.mock('framer-motion', async () => ({ ...(await import('../../helpers/framer-motion')).framerMotionMock(), animate: () => Object.assign(Promise.resolve(), { stop: () => undefined }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/tarefas/epicos/ope-1', useSearchParams: () => new URLSearchParams(mocks.search) }))
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api: { get: mocks.get, post: vi.fn(() => new Promise(() => undefined)), put: vi.fn(), patch: vi.fn() } }))
vi.mock('@/lib/pusher/client', () => ({ isPusherClientAvailable: () => false, acquireChannel: vi.fn(), releaseChannel: vi.fn() }))
vi.mock('@/hooks/useMediaQuery', async (original) => ({ ...(await original<typeof import('@/hooks/useMediaQuery')>()), useIsMobile: () => true }))
vi.mock('@xyflow/react', async () => {
  const base = (await import('../../helpers/xyflow-interactive')).xyflowMock()
  const flow = { fitView: vi.fn(), setCenter: mocks.setCenter, fitBounds: mocks.fitBounds, getZoom: () => 1, setViewport: vi.fn(), getViewport: () => ({ x: 0, y: 0, zoom: 1 }) }
  type FlowProps = { nodes: never[]; onInit: () => void }
  const Base = base.ReactFlow as unknown as React.FC<FlowProps>
  return {
    ...base,
    ConnectionMode: { Strict: 'strict' },
    BaseEdge: () => null,
    ViewportPortal: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useReactFlow: () => flow,
    useStore: () => 1,
    ReactFlow: (props: FlowProps) => {
      const { onInit } = props
      const ready = React.useRef(false)
      React.useEffect(() => {
        if (!ready.current) onInit()
        ready.current = true
      }, [onInit])
      return <Base {...props} />
    },
  }
})

import { EpicGraphScreen } from '@/features/epics/components/graph/EpicGraphScreen'
import { EpicGraphSkeleton } from '@/features/epics/components/graph/EpicGraphSkeleton'
import type { EpicExecutionDto } from '@/features/epics/execution/types'
import { epicGraphDraftKey } from '@/features/epics/graph/draft'
import { projectEdges } from '@/features/epics/graph/project'
import { sampleGraph, sampleLink, sampleNode, sampleWorkbench } from '@/features/epics/graph/sample'
import type { EpicGraphDto } from '@/features/epics/graph/types'
import { epicGraphViewKey } from '@/features/epics/graph/view-state'

/** A → B, C solta e, com `waiting`, D com o plano esperando o dono. */
function graph(waiting = false): EpicGraphDto {
  const base = sampleGraph(1)
  const root = base.nodes[0]!
  const nodes = [
    root,
    sampleNode('a', { title: 'Preparar base' }),
    sampleNode('b', { title: 'Montar tela', blockers: [{ key: 'task:a', label: 'A', message: 'Nenhum PR mergeado encontrado' }] }),
    sampleNode('c', { title: 'Escrever guia' }),
    ...(waiting ? [sampleNode('d', { title: 'Revisar textos', workbench: sampleWorkbench('plan_review') })] : []),
  ]
  return { ...base, nodes, edges: projectEdges(root.key, nodes, [sampleLink('task:a', 'task:b')]) }
}
const execution = (change: Partial<EpicExecutionDto> = {}): EpicExecutionDto => ({
  epicId: 'amostra-epico',
  mode: 'automatic',
  maxParallel: 3,
  flow: null,
  state: 'running',
  active: true,
  by: null,
  at: null,
  reason: null,
  running: 2,
  queued: 0,
  eligible: ['a', 'c'],
  tasks: [
    { taskId: 'a', ineligible: null, dispatch: null },
    { taskId: 'b', ineligible: 'blocked', dispatch: null },
    { taskId: 'c', ineligible: null, dispatch: null },
  ],
  centrals: [{ projectId: 'amostra', limit: 2, free: 1 }],
  cycles: [],
  fetchedAt: '2026-01-01T12:00:00.000Z',
  ...change,
})

async function mount(state: Partial<EpicExecutionDto> = {}, shown = graph()) {
  mocks.get.mockImplementation((url: string) => (url.endsWith('/execution') ? Promise.resolve({ data: { success: true, data: execution(state) } }) : new Promise(() => undefined)))
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <EpicGraphScreen graph={shown} />
    </QueryClientProvider>,
  )
  return { shown, bar: await screen.findByRole('region', { name: 'Execução do épico' }) }
}
const names = (scope: HTMLElement) => within(scope).queryAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent!.trim())
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const openSheet = () => {
  press('Mais ações')
  return screen.getByTestId('epic-more-sheet')
}
const savedView = (epicId: string) => JSON.parse(window.localStorage.getItem(epicGraphViewKey(epicId)) ?? '{}')

beforeEach(() => {
  vi.clearAllMocks()
  mocks.search = ''
  window.localStorage.clear()
  window.history.replaceState(null, '', '/tarefas/epicos/ope-1')
})
afterEach(() => vi.unstubAllGlobals())

describe('à vista', () => {
  it('uma ação na faixa, uma linha de controles e o ajuste sobre o grafo', async () => {
    const { bar } = await mount()
    expect(bar.textContent).toContain('Automático · Em execução')
    expect(bar.textContent).toContain('2 de 3 em execução')
    expect(within(bar).getByRole('button', { name: 'Iniciar disponíveis (2)' })).toBeTruthy()
    expect(within(bar).queryByRole('button', { name: 'Pausar' })).toBeNull()
    const toolbar = screen.getByRole('toolbar', { name: 'Controles do épico' })
    expect(names(toolbar)).toEqual(['Buscar no épico', 'Mais ações'])
    expect(within(toolbar).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['Grafo', 'Lista'])
    const fits = mocks.fitBounds.mock.calls.length
    press('Ajustar à visão')
    expect(mocks.fitBounds.mock.calls.length).toBeGreaterThan(fits)
  })

  it.each<[string, Partial<EpicExecutionDto>, string, string, string | null]>([
    ['não iniciado', { state: 'idle', running: 0 }, 'Iniciar épico', 'Iniciar disponíveis (2)', null],
    ['pausado', { state: 'paused', running: 0 }, 'Retomar', 'Iniciar disponíveis (2)', null],
    ['em execução sem disponíveis', { eligible: [] }, 'Pausar', 'Iniciar disponíveis', 'Nenhuma entrega disponível agora'],
  ])('automático %s: uma ação na faixa e a outra na folha', async (_name, state, primary, other, blocked) => {
    const { bar } = await mount(state)
    expect(names(bar).filter((name) => !name.startsWith('Por que está assim'))).toEqual([primary])
    const sheet = within(openSheet())
    expect(sheet.queryByRole('button', { name: primary })).toBeNull()
    const item = sheet.getByRole('button', { name: other })
    expect(item.getAttribute('aria-disabled')).toBe(blocked ? 'true' : null)
    expect(item.textContent).toBe(`${other}${blocked ?? ''}`)
  })

  it('no épico sem entregas ainda dá para trazer o cartão dele de volta à visão', async () => {
    const base = graph()
    await mount({ eligible: [], tasks: [] }, { ...base, nodes: base.nodes.slice(0, 1), edges: [] })
    expect(screen.getByText('Este épico ainda não tem tarefas.')).toBeTruthy()
    const moves = mocks.setCenter.mock.calls.length
    press('Ajustar à visão')
    expect(mocks.setCenter.mock.calls.length).toBe(moves + 1)
  })

  it('sem ação possível, nenhum botão ocupa a faixa e o motivo continua', async () => {
    const { bar } = await mount({ mode: 'assisted', state: 'idle', eligible: [] })
    expect(names(bar)).toEqual([expect.stringContaining('Por que está assim: Nenhuma entrega disponível agora.')])
    press(/^Por que está assim/)
    expect(screen.getByRole('list', { name: 'Situação do épico' }).textContent).toContain('Nenhuma entrega disponível agora.')
  })

  it('"Precisa de mim" aparece só com pendência e leva até ela', async () => {
    const { bar } = await mount({}, graph(true))
    expect(within(bar).queryByRole('group')).toBeNull()
    const nav = screen.getByRole('group', { name: 'Precisa de mim' })
    fireEvent.click(within(nav).getByRole('button', { name: 'Próximo item que precisa de mim' }))
    expect(screen.getByRole('dialog').textContent).toContain('Revisar textos')
    expect(nav.textContent).toContain('1/1')
  })

  it('sem pendência, "Precisa de mim" não ocupa linha', async () => {
    await mount()
    expect(screen.queryByRole('group', { name: 'Precisa de mim' })).toBeNull()
  })
})

describe('Mais ações', () => {
  it('traz por extenso tudo o que saiu da tela, com o motivo do que está bloqueado', async () => {
    await mount()
    const sheet = openSheet()
    expect(names(sheet)).toEqual(['Close', 'Próximas entregas', 'Pausar', 'Configurar a execução', 'Maximizar', 'Focar em execução', 'Legenda das ligações', 'Analisar', 'Editar estrutura'])
    expect(within(sheet).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['Desenvolvimento', 'Saúde', 'Dependências', 'Ondas'])
    for (const name of ['Caminho crítico', 'Recolher terminadas', 'Destacar a cadeia inteira']) expect(within(sheet).getByRole('checkbox', { name })).toBeTruthy()
    expect(sheet.textContent).toContain('Nenhuma mesa em execução')
    expect(sheet.textContent).toContain('Há menos de duas entregas terminadas para recolher')
  })

  it('os seletores têm ícone, nome por extenso e 44 px em cada opção', async () => {
    await mount()
    const options = within(openSheet()).getAllByRole('radio')
    expect(options).toHaveLength(4)
    for (const option of options) {
      expect(option.querySelector('svg')).toBeTruthy()
      expect(option.className).toContain('min-h-11')
    }
  })

  it('fechar com Esc devolve o foco ao botão, também depois da legenda; a ação que abre um diálogo fica com ele', async () => {
    await mount()
    const more = screen.getByRole('button', { name: 'Mais ações' })
    fireEvent.keyDown(openSheet(), { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(more))
    fireEvent.click(within(openSheet()).getByRole('button', { name: 'Legenda das ligações' }))
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Legenda das ligações' }), { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(more))
    fireEvent.click(within(openSheet()).getByRole('button', { name: 'Pausar' }))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(screen.getByRole('alertdialog').contains(document.activeElement)).toBe(true)
  })

  it('chaves e seletores guardam a preferência e deixam a folha aberta', async () => {
    const { shown } = await mount()
    const sheet = openSheet()
    fireEvent.click(within(sheet).getByRole('checkbox', { name: 'Caminho crítico' }))
    fireEvent.click(within(sheet).getByRole('checkbox', { name: 'Destacar a cadeia inteira' }))
    fireEvent.click(within(sheet).getByRole('radio', { name: 'Ondas' }))
    expect(savedView(shown.epic.id)).toMatchObject({ criticalPath: true, focusMode: 'chain', arrangement: 'waves' })
    expect(screen.getByTestId('epic-more-sheet')).toBe(sheet)
    fireEvent.click(within(sheet).getByRole('checkbox', { name: 'Caminho crítico' }))
    expect(savedView(shown.epic.id).criticalPath).toBe(false)
  })

  it('uma ação fecha a folha e abre a confirmação dela', async () => {
    await mount()
    fireEvent.click(within(openSheet()).getByRole('button', { name: 'Pausar' }))
    expect(screen.queryByTestId('epic-more-sheet')).toBeNull()
    expect(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Pausar' })).toBeTruthy()
  })

  it('a legenda abre em folha própria', async () => {
    await mount()
    fireEvent.click(within(openSheet()).getByRole('button', { name: 'Legenda das ligações' }))
    expect(screen.queryByTestId('epic-more-sheet')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Legenda das ligações' }).textContent).toContain('Pré-requisito pendente')
  })

  it('na Lista, o que só vale para o grafo some', async () => {
    await mount()
    fireEvent.click(screen.getByRole('radio', { name: 'Lista' }))
    expect(screen.queryByRole('button', { name: 'Ajustar à visão' })).toBeNull()
    const sheet = within(openSheet())
    expect(sheet.queryByRole('region', { name: 'Grafo' })).toBeNull()
    expect(sheet.queryByRole('button', { name: 'Legenda das ligações' })).toBeNull()
    expect(sheet.getByRole('checkbox', { name: 'Caminho crítico' })).toBeTruthy()
    expect(sheet.getByRole('button', { name: 'Editar estrutura' })).toBeTruthy()
  })

  it('com o épico encerrado, retomar fica à vista e editar explica por que não pode', async () => {
    const base = graph()
    const { bar } = await mount({ active: false, state: 'idle' }, { ...base, epic: { ...base.epic, status: 'completed' } })
    expect(within(bar).getByRole('button', { name: 'Retomar desenvolvimento' })).toBeTruthy()
    const edit = within(openSheet()).getByRole('button', { name: 'Editar estrutura' })
    expect(edit.getAttribute('aria-disabled')).toBe('true')
    expect(edit.textContent).toContain('Retome o desenvolvimento para editar a estrutura')
  })
})

describe('quadro', () => {
  it('maximiza e restaura pela folha', async () => {
    await mount()
    fireEvent.click(within(openSheet()).getByRole('button', { name: 'Maximizar' }))
    expect(screen.queryByTestId('epic-more-sheet')).toBeNull()
    fireEvent.click(within(openSheet()).getByRole('button', { name: 'Restaurar tamanho' }))
    expect(within(openSheet()).getByRole('button', { name: 'Maximizar' })).toBeTruthy()
  })

  it('em tela cheia, a folha abre dentro do quadro', async () => {
    let active: Element | null = null
    const change = (element: Element | null) => {
      active = element
      document.dispatchEvent(new Event('fullscreenchange'))
    }
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => active })
    Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: async () => change(null) })
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', { configurable: true, async value(this: HTMLElement) { change(this) } })
    try {
      const { shown } = await mount()
      const frame = screen.getByRole('region', { name: `Grafo de ${shown.epic.code}` })
      const before = openSheet()
      expect(frame.contains(before)).toBe(false)
      await act(async () => fireEvent.click(within(before).getByRole('button', { name: 'Tela cheia' })))
      expect(screen.queryByTestId('epic-more-sheet')).toBeNull()
      expect(document.body.style.pointerEvents).not.toBe('none')
      const inside = openSheet()
      expect(frame.contains(inside)).toBe(true)
      expect(within(inside).getByRole('button', { name: 'Maximizar' }).getAttribute('aria-disabled')).toBe('true')
      await act(async () => fireEvent.click(within(inside).getByRole('button', { name: 'Sair da tela cheia' })))
      expect(active).toBeNull()
    } finally {
      Reflect.deleteProperty(document, 'fullscreenElement')
      Reflect.deleteProperty(document, 'exitFullscreen')
      Reflect.deleteProperty(HTMLElement.prototype, 'requestFullscreen')
    }
  })
})

describe('barras do pé', () => {
  it('na escolha, a faixa encolhe e Pausar continua na folha', async () => {
    const { bar } = await mount()
    press('Iniciar disponíveis (2)')
    const pick = screen.getByRole('region', { name: 'Escolha das entregas' })
    expect(names(pick)).toEqual(['Cancelar', 'Escolher todas', 'Iniciar escolhidas'])
    expect(names(bar)).toEqual([])
    const sheet = within(openSheet())
    expect(sheet.getByRole('button', { name: 'Pausar' }).getAttribute('aria-disabled')).toBeNull()
    expect(sheet.getByRole('button', { name: 'Iniciar disponíveis (2)' }).textContent).toContain('Termine a edição ou a escolha em andamento')
  })

  it('na edição sem mudanças, sair é a principal e criar ou vincular ficam na folha', async () => {
    const { shown } = await mount()
    fireEvent.click(within(openSheet()).getByRole('button', { name: 'Editar estrutura' }))
    const edit = () => screen.getByRole('region', { name: 'Edição da estrutura' })
    expect(names(edit())).toEqual(['Desfazer', 'Refazer', 'Mais ações da edição', 'Sair da edição'])
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Mais ações' })))
    press('Mais ações da edição')
    expect(names(screen.getByTestId('epic-edit-sheet'))).toEqual(['Close', 'Nova tarefa', 'Vincular tarefa'])
    fireEvent.keyDown(screen.getByTestId('epic-edit-sheet'), { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Mais ações da edição' })))
    press('Sair da edição')
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Edição da estrutura' })).toBeNull())
    expect(JSON.parse(window.localStorage.getItem(epicGraphDraftKey(shown.epic.id)) ?? 'null')).toBeNull()
  })

  it('com um rascunho guardado, revisar é a principal e descartar pede confirmação', async () => {
    const shown = graph()
    window.localStorage.setItem(epicGraphDraftKey(shown.epic.id), JSON.stringify({ revision: shown.structureRevision, operations: [{ type: 'create', id: 'n1', title: 'Tarefa nova', projectId: null, after: null }], cursor: 1, operationKey: null }))
    await mount({}, shown)
    const edit = screen.getByRole('region', { name: 'Edição da estrutura' })
    expect(edit.textContent).toContain('1 mudança')
    expect((within(edit).getByRole('button', { name: 'Revisar e salvar' }) as HTMLButtonElement).disabled).toBe(false)
    press('Mais ações da edição')
    fireEvent.click(within(screen.getByTestId('epic-edit-sheet')).getByRole('button', { name: 'Descartar' }))
    expect(screen.getByRole('alertdialog')).toBeTruthy()
  })
})

describe('carregamento', () => {
  // Altura fixa e sem quebra em cada linha: o que varia nos dados não muda a altura do cabeçalho.
  it.each<[string, Partial<EpicGraphDto['epic']>, Partial<EpicGraphDto['epic']['progress']>, string[]]>([
    ['sem nenhum contador', { monitoring: 'disabled' }, { active: 0, available: 0, blocked: 0, excluded: 0 }, ['Em desenvolvimento']],
    ['com os três selos e os quatro contadores', { monitoring: 'analyzing' }, { active: 10, available: 10, blocked: 10, excluded: 10 }, ['Em desenvolvimento', 'Analisando']],
  ])('o cabeçalho tem as mesmas linhas da tela pronta %s', async (_name, epic, counters, states) => {
    const base = graph()
    await mount({}, { ...base, epic: { ...base.epic, development: 'developing', sync: 'synced', ...epic, progress: { ...base.epic.progress, ...counters } } })
    const rows = [...screen.getByRole('banner').children]
    expect([...rows[1]!.children].map((badge) => badge.textContent)).toEqual(states)
    expect(rows[2]!.children[0]!.textContent!.trim()).toBe('Sincronizado')
    expect(within(rows[2] as HTMLElement).getByRole('progressbar')).toBeTruthy()
    const list = within(rows[3] as HTMLElement).queryByRole('list')
    expect(list?.children.length ?? 0).toBe(counters.active ? 4 : 0)
    if (list) expect(list.className).not.toContain('flex-wrap')

    render(<EpicGraphSkeleton />)
    const ready = rows.map((row) => row.className)
    expect([...screen.getByTestId('epic-skeleton-mobile-header').children].map((row) => row.className)).toEqual(ready)
    expect(ready).toHaveLength(4)
    for (const row of ready.slice(1)) {
      expect(row).toMatch(/(^| )h-5/)
      expect(row).not.toContain('flex-wrap')
    }
  })

  it('tem a faixa e a linha de controles nas mesmas alturas da tela pronta', async () => {
    const { bar } = await mount()
    const ready = { band: bar.className, status: bar.children[0]!.className, toolbar: screen.getByRole('toolbar', { name: 'Controles do épico' }).className }
    render(<EpicGraphSkeleton />)
    const controls = screen.getByTestId('epic-skeleton-mobile-controls')
    expect(controls.children[0]!.className).toBe(ready.band)
    expect(controls.children[0]!.querySelector('div')!.children[0]!.className).toBe(ready.status)
    expect(controls.children[1]!.className).toBe(ready.toolbar)
    expect(controls.className).toContain('md:hidden')
  })
})
