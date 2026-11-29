"use client"

import { useState } from "react"
import { useSortable } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { AnimatePresence, motion, useReducedMotion } from "framer-motion"
import { AlertTriangle, GripVertical, Radio, Zap } from "lucide-react"
import { ActiveItemRow } from "@/components/list/ActiveItemRow"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { OPENCODE_METHOD_KIND_LABELS } from "../constants"
import { useActivateOpencodeAccount, useToggleOpencodeAccount } from "../hooks/useOpencodeAccounts"
import type { OpencodeAccountDto } from "../types"
import { AccountCooldownBadge, useBadgeMotion } from "./AccountCooldownBadge"
import { RemoveAccountDialog } from "./RemoveAccountDialog"
import { RenameAccountForm } from "./RenameAccountForm"

interface AccountItemProps {
    integrationId: string
    account: OpencodeAccountDto
    /** Rotação do opencode-multiaccount disponível: várias em uso, arrastar e "Usar agora". */
    rotation: boolean
    /** Única conta em uso do provider (não pode sair da rotação). */
    lastInRotation: boolean
    now: number
}

/**
 * Uma conta do provider. Com a rotação: o card põe/tira a conta de uso, o handle reordena, "Usar agora"
 * ativa e os selos mostram a ativa e o cooldown. Sem a rotação: o card ativa a conta (uma em uso).
 */
export function AccountItem({ integrationId, account, rotation, lastInRotation, now }: AccountItemProps) {
    const activate = useActivateOpencodeAccount()
    const toggle = useToggleOpencodeAccount()
    const [renaming, setRenaming] = useState(false)
    const [removing, setRemoving] = useState(false)
    const sortable = useSortable({ id: account.id, disabled: !rotation || renaming })
    // Com movimento reduzido, o item segue o ponteiro sem a transição de deslize dos vizinhos.
    const reduce = useReducedMotion()
    const badgeMotion = useBadgeMotion()
    const cooldown = account.cooldown && account.cooldown.until > now ? account.cooldown : null
    // A ativa e a última em uso não saem da rotação: o card em uso fica sem ação.
    const lockedInUse = account.active || lastInRotation
    const use = () => activate.mutate({ integrationId, accountId: account.id })

    return (
        <ActiveItemRow
            containerRef={sortable.setNodeRef}
            style={{ transform: CSS.Transform.toString(sortable.transform), transition: reduce ? undefined : sortable.transition }}
            dragging={sortable.isDragging}
            leading={
                rotation ? (
                    <button
                        type="button"
                        className="-ml-1 cursor-grab touch-none rounded p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
                        aria-label={`Arrastar a conta ${account.label}`}
                        title="Arraste para mudar a ordem da rotação"
                        {...sortable.attributes}
                        {...sortable.listeners}
                    >
                        <GripVertical className="h-4 w-4" aria-hidden />
                    </button>
                ) : null
            }
            label={account.label}
            sublabel={OPENCODE_METHOD_KIND_LABELS[account.method]}
            active={rotation ? account.inRotation : account.active}
            activateLabel={rotation ? `Pôr a conta ${account.label} em uso` : `Usar a conta ${account.label}`}
            activateDisabled={rotation ? toggle.isPending : activate.isPending}
            onActivate={rotation ? () => toggle.mutate({ integrationId, accountId: account.id, selected: true }) : use}
            onDeactivate={rotation && !lockedInUse ? () => toggle.mutate({ integrationId, accountId: account.id, selected: false }) : undefined}
            deactivateLabel={`Tirar a conta ${account.label} de uso`}
            badges={
                <AnimatePresence initial={false}>
                    {rotation && account.active ? (
                        <motion.span key="current" className="flex shrink-0" data-slot="current-motion" {...badgeMotion}>
                            <Badge variant="secondary" className="h-4 gap-0.5 border border-primary/50 px-1.5 py-0 text-[10px] leading-none text-primary" title="A conta que o OpenCode está usando agora">
                                <Radio className="h-2.5 w-2.5" aria-hidden />
                                Ativa
                            </Badge>
                        </motion.span>
                    ) : null}
                    {cooldown ? <AccountCooldownBadge key="cooldown" cooldown={cooldown} now={now} /> : null}
                </AnimatePresence>
            }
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
            <RemoveAccountDialog account={account} open={removing} onOpenChange={setRemoving} />
        </ActiveItemRow>
    )
}
