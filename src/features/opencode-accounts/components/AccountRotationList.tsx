"use client"

import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core"
import { SortableContext, arrayMove, sortableKeyboardCoordinates, verticalListSortingStrategy } from "@dnd-kit/sortable"
import { AnimatePresence } from "framer-motion"
import { useReorderOpencodeAccounts } from "../hooks/useOpencodeAccounts"
import type { OpencodeAuthProviderDto } from "../types"
import { AccountItem } from "./AccountItem"

/** Nova ordem depois de soltar `activeId` sobre `overId`; `null` quando nada muda. */
export function reorderedIds(ids: readonly string[], activeId: string, overId: string | null): string[] | null {
    if (!overId || activeId === overId) return null
    const from = ids.indexOf(activeId)
    const to = ids.indexOf(overId)
    if (from < 0 || to < 0) return null
    return arrayMove([...ids], from, to)
}

/**
 * Contas de um provider na ordem da rotação. Com o opencode-multiaccount, a lista é reordenável pelo
 * handle (mouse, toque ou teclado), com resposta otimista e reversão com toast em caso de falha.
 */
export function AccountRotationList({ row, now }: { row: OpencodeAuthProviderDto; now: number }) {
    const reorder = useReorderOpencodeAccounts()
    const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
    const ids = row.accounts.map((account) => account.id)
    const rotation = row.rotation.available
    const inRotation = row.accounts.filter((account) => account.inRotation).length
    const onDragEnd = ({ active, over }: DragEndEvent) => {
        const order = reorderedIds(ids, String(active.id), over ? String(over.id) : null)
        if (order) reorder.mutate({ integrationId: row.id, order })
    }

    return (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={ids} strategy={verticalListSortingStrategy} disabled={!rotation}>
                <ul className="space-y-2" aria-label={`Contas de ${row.name}`}>
                    <AnimatePresence initial={false}>
                        {row.accounts.map((account) => (
                            <AccountItem key={account.id} integrationId={row.id} account={account} rotation={rotation} lastInRotation={account.inRotation && inRotation <= 1} now={now} />
                        ))}
                    </AnimatePresence>
                </ul>
            </SortableContext>
        </DndContext>
    )
}
