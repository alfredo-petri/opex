"use client"

import { format, isSameDay } from "date-fns"
import { ptBR } from "date-fns/locale"
import { motion, useReducedMotion } from "framer-motion"
import { Hourglass } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import type { OpencodeAccountCooldownDto } from "../types"

const SOURCE_LABELS: Record<string, string> = {
    "retry-after": "pelo Retry-After do provedor",
    "reset-header": "pelo reset informado pelo provedor",
    default: "pelo tempo padrão do plugin",
}

/** Entrada/saída dos selos da conta (cooldown e "Ativa"): escala + opacidade, nada com movimento reduzido. */
export function useBadgeMotion() {
    const reduce = useReducedMotion()
    return reduce
        ? { initial: false as const, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0 } }
        : { initial: { scale: 0.8, opacity: 0 }, animate: { scale: 1, opacity: 1 }, exit: { scale: 0.8, opacity: 0 }, transition: { duration: 0.18 } }
}

/** "HH:mm" no mesmo dia; "dd/MM HH:mm" em outro. */
export function formatCooldownUntil(until: number, now: number): string {
    return format(until, isSameDay(until, now) ? "HH:mm" : "dd/MM HH:mm", { locale: ptBR })
}

/** Selo "Em cooldown até HH:mm" de uma conta que recebeu rate limit (429). */
export function AccountCooldownBadge({ cooldown, now }: { cooldown: OpencodeAccountCooldownDto; now: number }) {
    const motionProps = useBadgeMotion()
    const when = formatCooldownUntil(cooldown.until, now)
    const title = `Rate limit (429): fora da rotação até ${format(cooldown.until, "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}, ${SOURCE_LABELS[cooldown.source] ?? "pelo plugin"}`
    return (
        <motion.span className="flex shrink-0" data-slot="cooldown-motion" {...motionProps}>
            <Badge variant="outline" className="h-4 gap-0.5 border-destructive/50 px-1.5 py-0 text-[10px] leading-none text-destructive" title={title} data-slot="cooldown">
                <Hourglass className="h-2.5 w-2.5" aria-hidden />
                Em cooldown até {when}
            </Badge>
        </motion.span>
    )
}
