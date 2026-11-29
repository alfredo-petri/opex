/** @vitest-environment happy-dom */

import { useRef } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { VirtualStack } from '@/components/list/VirtualStack'

/**
 * OPE-188: o virtualizador rola até o `initialOffset` ao montar (padrão do TanStack: 0). Quando a lista passa
 * de 50 itens dentro de um contêiner já rolado (a Saída da IA crescendo, o chat), ela vira virtualizada e
 * parte da posição atual do contêiner — não volta ao topo.
 */

afterEach(cleanup)

function List({ count }: { count: number }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  return (
    <div data-testid="scroll" ref={scrollRef}>
      <VirtualStack count={count} scrollRef={scrollRef} estimateSize={40} getKey={(index) => `i${index}`} renderItem={(index) => <p>item {index}</p>} />
    </div>
  )
}

describe('VirtualStack', () => {
  it('regressão: ao virar virtualizada (mais de 50 itens) mantém a rolagem atual do contêiner', () => {
    const { getByTestId, rerender } = render(<List count={40} />)
    const element = getByTestId('scroll')
    let top = 6000
    Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => (top = value) })
    element.scrollTo = ((options: ScrollToOptions) => {
      top = options.top ?? 0
    }) as typeof element.scrollTo
    rerender(<List count={200} />)
    // O happy-dom mede os itens com altura 0 e o virtualizador corrige a posição em alguns pixels; o que
    // importa é não voltar ao topo (sem o `initialOffset`, vai a 0).
    expect(element.scrollTop).toBeGreaterThan(5000)
  })
})
