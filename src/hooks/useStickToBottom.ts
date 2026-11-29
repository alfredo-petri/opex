"use client"

import { useCallback, useEffect, useRef, useState } from "react"

/** Distância (px) do fim considerada "colado no fim". */
const BOTTOM_THRESHOLD = 80
/** Uma rolagem até este tempo depois de roda, toque ou tecla conta como do usuário. */
const USER_INTENT_MS = 1_000
/** Tempo de uma rolagem suave até o fim (botão "Ir para o final"). */
const SMOOTH_MS = 1_000

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now())

/**
 * Acompanha o fim de um container rolável (a Saída da IA da mesa, o chat do Agente Opex): enquanto o
 * usuário não rolar para cima, prende a rolagem ao fim sempre que o conteúdo cresce; ao rolar para cima,
 * solta; ao voltar ao fim (ou chamar `scrollToBottom`), volta a acompanhar.
 *
 * O componente chama `stickToBottom` depois de cada mudança de conteúdo, o que cobre qualquer item que
 * cresça — inclusive os do meio da lista. `contentRef` (o bloco interno da rolagem) também prende ao fim
 * quando a altura muda sem novo conteúdo — ex.: a lista virtualizada medindo os itens depois do desenho.
 *
 * OPE-188: só uma rolagem do usuário (roda, toque, tecla ou arrastar a barra) solta o acompanhamento. As
 * rolagens que o próprio app faz — a lista virtualizada ao montar ou corrigindo a posição depois de medir os
 * itens — não soltam; com o acompanhamento ligado, a rolagem volta para o fim.
 */
export function useStickToBottom(threshold = BOTTOM_THRESHOLD) {
    const scrollRef = useRef<HTMLDivElement>(null)
    const contentRef = useRef<HTMLDivElement>(null)
    const stickRef = useRef(true)
    const intentAtRef = useRef(Number.NEGATIVE_INFINITY)
    const pointerHeldRef = useRef(false)
    const smoothUntilRef = useRef(Number.NEGATIVE_INFINITY)
    const [atBottom, setAtBottom] = useState(true)

    const compute = useCallback(() => {
        const element = scrollRef.current
        if (!element) return
        if (element.scrollHeight - element.scrollTop - element.clientHeight < threshold) {
            stickRef.current = true
            setAtBottom(true)
            return
        }
        if (pointerHeldRef.current || now() - intentAtRef.current < USER_INTENT_MS) {
            stickRef.current = false
            setAtBottom(false)
            return
        }
        // Rolagem que não veio do usuário: mantém o acompanhamento (a rolagem suave termina sozinha).
        if (stickRef.current && now() > smoothUntilRef.current) element.scrollTop = element.scrollHeight
    }, [threshold])

    /** Prende ao fim quando o conteúdo cresce (não faz nada se o usuário rolou para cima). */
    const stickToBottom = useCallback(() => {
        const element = scrollRef.current
        if (!element || !stickRef.current) return
        element.scrollTop = element.scrollHeight
    }, [])

    /** Rola ao fim e volta a acompanhar (usado pelo botão "Ir para o final"). */
    const scrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
        const element = scrollRef.current
        if (!element) return
        stickRef.current = true
        intentAtRef.current = Number.NEGATIVE_INFINITY
        setAtBottom(true)
        if (behavior === "smooth" && typeof element.scrollTo === "function") {
            smoothUntilRef.current = now() + SMOOTH_MS
            element.scrollTo({ top: element.scrollHeight, behavior })
        } else element.scrollTop = element.scrollHeight
    }, [])

    useEffect(() => {
        const element = scrollRef.current
        if (!element) return
        const intent = () => {
            intentAtRef.current = now()
        }
        const press = () => {
            pointerHeldRef.current = true
            intent()
        }
        const release = () => {
            pointerHeldRef.current = false
        }
        element.addEventListener("scroll", compute, { passive: true })
        element.addEventListener("wheel", intent, { passive: true })
        element.addEventListener("touchmove", intent, { passive: true })
        element.addEventListener("keydown", intent)
        element.addEventListener("pointerdown", press)
        window.addEventListener("pointerup", release)
        window.addEventListener("pointercancel", release)
        return () => {
            element.removeEventListener("scroll", compute)
            element.removeEventListener("wheel", intent)
            element.removeEventListener("touchmove", intent)
            element.removeEventListener("keydown", intent)
            element.removeEventListener("pointerdown", press)
            window.removeEventListener("pointerup", release)
            window.removeEventListener("pointercancel", release)
        }
    }, [compute])

    useEffect(() => {
        const content = contentRef.current
        if (!content || typeof ResizeObserver === "undefined") return
        const observer = new ResizeObserver(() => stickToBottom())
        observer.observe(content)
        return () => observer.disconnect()
    }, [stickToBottom])

    return { scrollRef, contentRef, atBottom, stickToBottom, scrollToBottom }
}
