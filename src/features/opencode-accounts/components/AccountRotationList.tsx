"use client"

import { useState, type MouseEvent as ReactMouseEvent, type TouchEvent as ReactTouchEvent } from "react"
import { createPortal } from "react-dom"
import { DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core"
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from "@dnd-kit/sortable"
import { AnimatePresence, useReducedMotion } from "framer-motion"
import { useReorderOpencodeAccounts } from "../hooks/useOpencodeAccounts"
import { ROTATION_DRAG_INSTRUCTIONS, createClickGuard, orderAccounts, reorderedIds, restrictToList, restrictToVerticalAxis, rotationAnnouncements, rotationCollisionDetection, rotationPositions, shouldStartCardDrag } from "../rotation-drag"
import type { OpencodeAuthProviderDto } from "../types"
import { AccountDragPreview } from "./AccountDragPreview"
import { AccountItem } from "./AccountItem"

/** Mouse: o card inteiro arrasta depois de 6 px (um clique curto continua pondo/tirando de uso). */
class CardMouseSensor extends MouseSensor {
    static override activators = [{ eventName: "onMouseDown" as const, handler: ({ nativeEvent, currentTarget }: ReactMouseEvent) => nativeEvent.button === 0 && shouldStartCardDrag(nativeEvent.target, currentTarget) }]
}

/** Toque: segurar 180 ms para levantar o card, sem prender a rolagem da página. */
class CardTouchSensor extends TouchSensor {
    static override activators = [{ eventName: "onTouchStart" as const, handler: ({ nativeEvent, currentTarget }: ReactTouchEvent) => nativeEvent.touches.length <= 1 && shouldStartCardDrag(nativeEvent.target, currentTarget) }]
}

const MODIFIERS = [restrictToVerticalAxis, restrictToList]
const DROP_ANIMATION = { duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" }

/**
 * Contas de um provider na ordem da rotação. Com o opencode-multiaccount, arrastar o card (mouse, toque
 * ou o puxador pelo teclado) reordena: a cópia levantada acompanha o ponteiro num `DragOverlay` em
 * portal (não é cortada pelo painel nem pelo virtualizador), os vizinhos abrem espaço e o lugar de
 * origem vira um tracejado. Ao soltar, a nova ordem vale na hora; a gravação é otimista e volta com
 * toast se falhar. Esc ou soltar fora da lista cancela sem gravar.
 */
export function AccountRotationList({ row, now }: { row: OpencodeAuthProviderDto; now: number }) {
    const reorder = useReorderOpencodeAccounts()
    const reduce = useReducedMotion()
    const sensors = useSensors(
        useSensor(CardMouseSensor, { activationConstraint: { distance: 6 } }),
        useSensor(CardTouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    )
    const [guard] = useState(() => createClickGuard())
    const [activeId, setActiveId] = useState<string | null>(null)
    // Ordem de quem acabou de soltar, válida enquanto o cache ainda é o de antes (o otimista é assíncrono).
    // `token` liga a limpeza à gravação que criou o estado (outra reordenação terminando não o apaga).
    const [dropped, setDropped] = useState<{ order: string[]; base: string; token: number } | null>(null)
    const [nextToken] = useState(() => {
        let token = 0
        return () => ++token
    })
    const baseKey = row.accounts.map((account) => account.id).join("\n")
    const accounts = dropped && dropped.base === baseKey ? orderAccounts(row.accounts, dropped.order) : row.accounts
    const ids = accounts.map((account) => account.id)
    const labels = new Map(accounts.map((account) => [account.id, account.label]))
    const announcements = rotationAnnouncements(ids, (id) => labels.get(id) ?? id)
    const rotation = row.rotation.available
    const positions = rotationPositions(accounts)
    const inRotation = positions.size
    const activeAccount = activeId ? accounts.find((account) => account.id === activeId) : undefined

    const onDragStart = ({ active }: DragStartEvent) => {
        guard.arm()
        setActiveId(String(active.id))
    }
    const finish = () => {
        guard.release()
        setActiveId(null)
    }
    const onDragEnd = ({ active, over }: DragEndEvent) => {
        finish()
        const order = reorderedIds(ids, String(active.id), over ? String(over.id) : null)
        if (!order) return
        const token = nextToken()
        setDropped({ order, base: baseKey, token })
        reorder.mutate({ integrationId: row.id, order }, { onSettled: () => setDropped((current) => (current?.token === token ? null : current)) })
    }

    const overlay = (
        <DragOverlay dropAnimation={reduce ? null : DROP_ANIMATION} zIndex={60}>
            {activeAccount ? <AccountDragPreview account={activeAccount} position={positions.get(activeAccount.id)} now={now} /> : null}
        </DragOverlay>
    )

    return (
        <DndContext
            sensors={sensors}
            collisionDetection={rotationCollisionDetection}
            modifiers={MODIFIERS}
            accessibility={{ announcements, screenReaderInstructions: { draggable: ROTATION_DRAG_INSTRUCTIONS } }}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            onDragCancel={finish}
        >
            <SortableContext items={ids} strategy={verticalListSortingStrategy} disabled={!rotation}>
                <ul className="space-y-2" aria-label={`Contas de ${row.name}`}>
                    <AnimatePresence initial={false}>
                        {accounts.map((account) => (
                            <AccountItem
                                key={account.id}
                                integrationId={row.id}
                                account={account}
                                rotation={rotation}
                                lastInRotation={account.inRotation && inRotation <= 1}
                                position={positions.get(account.id)}
                                now={now}
                                allowsClick={guard.allows}
                            />
                        ))}
                    </AnimatePresence>
                </ul>
            </SortableContext>
            {typeof document === "undefined" ? overlay : createPortal(overlay, document.body)}
        </DndContext>
    )
}
