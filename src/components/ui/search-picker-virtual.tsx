"use client"

import { useEffect, type ReactNode, type RefObject } from "react"
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual"

interface VirtualOptionsProps {
    /** Lista que rola; em estado, não em ref: as opções só são medidas depois de ela existir. */
    list: HTMLElement | null
    count: number
    getKey: (index: number) => string
    active: number
    /** Recebe a função que rola até uma opção, para a navegação por teclado. */
    scrollTo: RefObject<((index: number) => void) | null>
    renderItem: (index: number) => ReactNode
}

/** Opção de duas linhas; a altura real é medida ao montar. */
const ESTIMATED_HEIGHT = 48
/** `max-h-72` da lista, até a primeira medição. */
const LIST_HEIGHT = 288

/** Opções do `SearchPicker` em listas longas: só as da área visível são montadas, e a ativa, que o campo de busca referencia. */
export function VirtualOptions({ list, count, getKey, active, scrollTo, renderItem }: VirtualOptionsProps) {
    // eslint-disable-next-line react-hooks/incompatible-library -- padrão do TanStack Virtual
    const virtualizer = useVirtualizer({
        count,
        getScrollElement: () => list,
        estimateSize: () => ESTIMATED_HEIGHT,
        getItemKey: getKey,
        overscan: 6,
        initialRect: { width: 0, height: LIST_HEIGHT },
        // A lista pode já estar rolada quando passa a ser virtualizada.
        initialOffset: () => list?.scrollTop ?? 0,
        rangeExtractor: (range) => {
            const indexes = defaultRangeExtractor(range)
            return active < 0 || active >= count || indexes.includes(active) ? indexes : [...indexes, active].sort((a, b) => a - b)
        },
    })
    useEffect(() => {
        scrollTo.current = (index) => virtualizer.scrollToIndex(index)
        return () => {
            scrollTo.current = null
        }
    }, [scrollTo, virtualizer])
    return (
        <li role="presentation" className="relative" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map(({ key, index, start }) => (
                <div key={key} data-index={index} ref={virtualizer.measureElement} className="absolute inset-x-0 top-0" style={{ transform: `translateY(${start}px)` }}>
                    {renderItem(index)}
                </div>
            ))}
        </li>
    )
}
