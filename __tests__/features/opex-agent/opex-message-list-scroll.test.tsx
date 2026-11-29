/** @vitest-environment happy-dom */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { framerMotionMock } from '../../helpers/framer-motion'
import type { OpexMessageDto } from '@/features/opex-agent/types'

/**
 * OPE-188: o chat do Agente Opex abre sempre no fim. A lista virtualizada rola sozinha (ao montar volta ao
 * topo; ao medir corrige a posição) e isso não pode soltar o acompanhamento — só a rolagem do usuário solta.
 */

vi.mock('framer-motion', () => framerMotionMock())
vi.mock('@/features/opex-agent/components/chat/OpexMessageItem', () => ({
  AssistantMessage: () => <div>resposta</div>,
  UserMessage: ({ message }: { message: OpexMessageDto }) => <div>{message.id}</div>,
}))

import { OpexMessageList, type ChatItem } from '@/features/opex-agent/components/chat/OpexMessageList'

const items = (count: number): ChatItem[] => Array.from({ length: count }, (_, index) => ({ kind: 'message', message: { id: `u${index}`, role: 'user' } as OpexMessageDto }))

function stubLayout(element: HTMLElement, layout: { scrollHeight: number; clientHeight: number }) {
  let top = 0
  Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => (top = Math.min(value, layout.scrollHeight - layout.clientHeight)) })
  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => layout.scrollHeight })
  Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => layout.clientHeight })
  element.scrollTo = ((options: ScrollToOptions) => {
    element.scrollTop = options.top ?? 0
  }) as typeof element.scrollTo
  return layout
}

const log = () => screen.getByRole('log')
const jump = () => screen.queryByRole('button', { name: /Ir para o fim/ })
const props = { onDecide: vi.fn(), deciding: false, onRetry: vi.fn(), busy: false }

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('OpexMessageList (rolagem)', () => {
  it('regressão: rolagem que não veio do usuário não solta o fim e a mensagem nova continua no fim', () => {
    const { rerender } = render(<OpexMessageList items={items(3)} {...props} />)
    const layout = stubLayout(log(), { scrollHeight: 1000, clientHeight: 200 })
    log().scrollTop = 1000
    // A lista virtual volta ao topo por conta própria.
    log().scrollTop = 0
    fireEvent.scroll(log())
    expect(log().scrollTop).toBe(800)
    expect(jump()).toBeNull()
    layout.scrollHeight = 1400
    rerender(<OpexMessageList items={items(4)} {...props} />)
    expect(log().scrollTop).toBe(1200)
  })

  it('a mensagem que cresce depois de medida (Markdown, imagem) mantém o fim', () => {
    const callbacks: (() => void)[] = []
    vi.stubGlobal(
      'ResizeObserver',
      vi.fn(function (callback: () => void) {
        callbacks.push(callback)
        return { observe: vi.fn(), disconnect: vi.fn(), unobserve: vi.fn() }
      }),
    )
    render(<OpexMessageList items={items(2)} {...props} />)
    const layout = stubLayout(log(), { scrollHeight: 600, clientHeight: 200 })
    layout.scrollHeight = 1500
    callbacks.forEach((callback) => callback())
    expect(log().scrollTop).toBe(1300)
  })

  it('rolar para cima (gesto do usuário) solta e mostra "Ir para o fim"; o botão volta ao fim', () => {
    const { rerender } = render(<OpexMessageList items={items(3)} {...props} />)
    const layout = stubLayout(log(), { scrollHeight: 1000, clientHeight: 200 })
    log().scrollTop = 100
    fireEvent.wheel(log())
    fireEvent.scroll(log())
    expect(jump()).not.toBeNull()
    layout.scrollHeight = 1300
    rerender(<OpexMessageList items={items(4)} {...props} />)
    expect(log().scrollTop).toBe(100)
    fireEvent.click(jump()!)
    expect(log().scrollTop).toBe(1100)
    expect(jump()).toBeNull()
  })
})
