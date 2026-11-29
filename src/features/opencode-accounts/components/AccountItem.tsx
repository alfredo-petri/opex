"use client"

import { useState, type ButtonHTMLAttributes } from "react"
import { useSortable } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { useReducedMotion } from "framer-motion"
import { AlertTriangle, Zap } from "lucide-react"
import { ActiveItemRow } from "@/components/list/ActiveItemRow"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { OPENCODE_METHOD_KIND_LABELS } from "../constants"
import { useActivateOpencodeAccount, useToggleOpencodeAccount } from "../hooks/useOpencodeAccounts"
import type { OpencodeAccountDto } from "../types"
import { AccountBadges, AccountHandle } from "./AccountItemParts"
import { RemoveAccountDialog } from "./RemoveAccountDialog"
import { RenameAccountForm } from "./RenameAccountForm"

interface AccountItemProps {
    integrationId: string
    account: OpencodeAccountDto
    /** Rotação do opencode-multiaccount disponível: várias em uso, arrastar e "Usar agora". */
    rotation: boolean
    /** Única conta em uso do provider (não pode sair da rotação). */
    lastInRotation: boolean
    /** Posição na rotação (1, 2, …), só das contas em uso. */
    position: number | undefined
    now: number
    /** `false` logo depois de um arraste: o clique de soltar não põe nem tira a conta de uso. */
    allowsClick: () => boolean
}

/**
 * Uma conta do provider. Com a rotação, o card inteiro arrasta (o dnd-kit move o `<li>` invólucro e o
 * Framer Motion anima só o card dentro dele); um clique curto põe/tira a conta de uso, o puxador
 * reordena pelo teclado e "Usar agora" ativa. Sem a rotação: o card ativa a conta (uma em uso).
 */
export function AccountItem({ integrationId, account, rotation, lastInRotation, position, now, allowsClick }: AccountItemProps) {
    const activate = useActivateOpencodeAccount()
    const toggle = useToggleOpencodeAccount()
    const [renaming, setRenaming] = useState(false)
    const [removing, setRemoving] = useState(false)
    const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: account.id, disabled: !rotation || renaming })
    // Com movimento reduzido, os vizinhos trocam de lugar sem a transição de deslize.
    const reduce = useReducedMotion()
    const draggable = rotation && !renaming
    // O teclado reordena pelo puxador; mouse e toque, pelo card inteiro.
    const { onKeyDown, ...pointerListeners } = (draggable ? listeners : undefined) ?? {}
    // A ativa e a última em uso não saem da rotação: o card em uso fica sem ação.
    const lockedInUse = account.active || lastInRotation
    const guarded = (action: () => void) => () => {
        if (allowsClick()) action()
    }
    const use = guarded(() => activate.mutate({ integrationId, accountId: account.id }))
    const select = (selected: boolean) => guarded(() => toggle.mutate({ integrationId, accountId: account.id, selected }))

    return (
        <>
            <li
                ref={setNodeRef}
                style={{ transform: CSS.Translate.toString(transform), transition: reduce ? undefined : transition }}
                className={cn("relative", draggable && "cursor-grab [&_[data-slot=item-activate]]:cursor-grab", rotation && !account.inRotation && !isDragging && "opacity-70 hover:opacity-100 focus-within:opacity-100")}
                data-account-id={account.id}
                data-dragging={isDragging ? "true" : undefined}
                {...pointerListeners}
            >
                {isDragging ? <div data-slot="drag-placeholder" className="absolute inset-0 rounded-lg border-2 border-dashed border-primary/60 bg-primary/5" aria-hidden /> : null}
                <div className={isDragging ? "invisible" : undefined} data-slot="account-card">
                    <ActiveItemRow
                        as="div"
                        leading={rotation ? <AccountHandle label={account.label} position={position} activatorRef={setActivatorNodeRef} handleProps={{ ...(attributes as ButtonHTMLAttributes<HTMLButtonElement>), onKeyDown: onKeyDown as ButtonHTMLAttributes<HTMLButtonElement>["onKeyDown"] }} /> : null}
                        label={account.label}
                        sublabel={OPENCODE_METHOD_KIND_LABELS[account.method]}
                        active={rotation ? account.inRotation : account.active}
                        activateLabel={rotation ? `Pôr a conta ${account.label} em uso` : `Usar a conta ${account.label}`}
                        activateDisabled={rotation ? toggle.isPending : activate.isPending}
                        onActivate={rotation ? select(true) : use}
                        onDeactivate={rotation && !lockedInUse ? select(false) : undefined}
                        deactivateLabel={`Tirar a conta ${account.label} de uso`}
                        badges={<AccountBadges account={account} rotation={rotation} now={now} />}
                        actions={
                            rotation && !account.active ? (
                                <Button type="button" size="icon" variant="ghost" className="h-8 w-8" aria-label={`Usar a conta ${account.label} agora`} title="Usar agora (vira a ativa)" disabled={activate.isPending} onClick={use}>
                                    <Zap className="h-4 w-4" aria-hidden />
                                </Button>
                            ) : null
                        }
                        onRename={() => setRenaming(true)}
                        onRemove={() => setRemoving(true)}
                        editing={renaming ? <RenameAccountForm account={account} onDone={() => setRenaming(false)} /> : null}
                    >
                        {account.needsAuth && (
                            <p className="mt-1.5 flex items-center gap-1.5 text-xs text-destructive">
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
                                {account.needsAuth}
                            </p>
                        )}
                    </ActiveItemRow>
                </div>
            </li>
            {/* Fora do `<li>`: no React, eventos do diálogo (portal) borbulhariam até o card e iniciariam um arraste. */}
            <RemoveAccountDialog account={account} open={removing} onOpenChange={setRemoving} />
        </>
    )
}
