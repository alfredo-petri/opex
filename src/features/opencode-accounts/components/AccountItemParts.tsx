"use client"

import type { ButtonHTMLAttributes, Ref } from "react"
import { AnimatePresence, motion } from "framer-motion"
import { GripVertical, Radio } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import type { OpencodeAccountDto } from "../types"
import { AccountCooldownBadge, useBadgeMotion } from "./AccountCooldownBadge"

const BADGE_CLASS = "h-4 gap-0.5 px-1.5 py-0 text-[10px] leading-none"

/** Selos da conta com a rotação: "Ativa", "Fora da rotação" e cooldown. */
export function AccountBadges({ account, rotation, now }: { account: OpencodeAccountDto; rotation: boolean; now: number }) {
    const badgeMotion = useBadgeMotion()
    const cooldown = account.cooldown && account.cooldown.until > now ? account.cooldown : null
    return (
        <AnimatePresence initial={false}>
            {rotation && account.active ? (
                <motion.span key="current" className="flex shrink-0" data-slot="current-motion" {...badgeMotion}>
                    <Badge variant="secondary" className={cn(BADGE_CLASS, "border border-primary/50 text-primary")} title="A conta que o OpenCode está usando agora">
                        <Radio className="h-2.5 w-2.5" aria-hidden />
                        Ativa
                    </Badge>
                </motion.span>
            ) : null}
            {rotation && !account.inRotation ? (
                <motion.span key="out" className="flex shrink-0" data-slot="out-motion" {...badgeMotion}>
                    <Badge variant="outline" className={cn(BADGE_CLASS, "font-normal text-muted-foreground")} title="Não entra na troca automática do 429">
                        Fora da rotação
                    </Badge>
                </motion.span>
            ) : null}
            {cooldown ? <AccountCooldownBadge key="cooldown" cooldown={cooldown} now={now} /> : null}
        </AnimatePresence>
    )
}

interface AccountHandleProps {
    label: string
    /** Posição na rotação (1, 2, …); sem ela, a conta está fora de uso. */
    position: number | undefined
    activatorRef?: Ref<HTMLButtonElement>
    /** Atributos e o `onKeyDown` do dnd-kit (o teclado reordena pelo puxador). */
    handleProps?: ButtonHTMLAttributes<HTMLButtonElement>
    /** Cópia do card no overlay: puxador decorativo, fora do foco. */
    decorative?: boolean
}

/** Puxador de arrastar e a posição da conta na rotação, antes do nome. */
export function AccountHandle({ label, position, activatorRef, handleProps, decorative }: AccountHandleProps) {
    return (
        <span className="-ml-1 flex items-center gap-1">
            {decorative ? (
                <span className="rounded p-0.5 text-foreground" aria-hidden>
                    <GripVertical className="h-4 w-4" />
                </span>
            ) : (
                <button
                    ref={activatorRef}
                    type="button"
                    {...handleProps}
                    aria-roledescription="item reordenável"
                    aria-label={`Arrastar a conta ${label}`}
                    title="Arraste o card para mudar a ordem da rotação (ou use o teclado aqui)"
                    className="cursor-grab touch-none rounded p-0.5 text-muted-foreground opacity-60 transition-opacity hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing group-hover:opacity-100"
                >
                    <GripVertical className="h-4 w-4" aria-hidden />
                </button>
            )}
            <span data-slot="rotation-position" className={cn("w-5 font-mono text-[11px] tabular-nums", position ? "text-primary" : "text-muted-foreground/60")} title={position ? `${position}º na ordem da rotação` : "Fora da rotação"}>
                {position ? `${position}º` : "–"}
            </span>
        </span>
    )
}
