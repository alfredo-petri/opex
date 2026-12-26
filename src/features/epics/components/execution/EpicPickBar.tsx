"use client"

import { motion } from "framer-motion"
import { Check, Play } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

const KINDS = {
    deliveries: { one: "entrega", many: "entregas", verb: "iniciar", confirm: "Iniciar escolhidas", icon: Play },
    proposals: { one: "proposta", many: "propostas", verb: "aprovar", confirm: "Conferir e aprovar", icon: Check },
} as const

interface EpicPickBarProps {
    kind?: keyof typeof KINDS
    chosen: number
    allowed: number
    /** Texto numa linha e os três botões, de 44 px, na outra. */
    mobile: boolean
    onAll: () => void
    onStart: () => void
    onCancel: () => void
}

/** Escolha das entregas a iniciar ou das propostas a aprovar, no pé do quadro: vale para o grafo e para a lista. */
export function EpicPickBar({ kind = "deliveries", chosen, allowed, mobile, onAll, onStart, onCancel }: EpicPickBarProps) {
    const { one, many, verb, confirm, icon: Icon } = KINDS[kind]
    const all = allowed > 0 && chosen === allowed
    const buttonClass = cn(mobile && "h-11 shrink-0 px-2")
    const cancel = (
        <Button type="button" variant="outline" size="sm" className={buttonClass} onClick={onCancel}>
            Cancelar
        </Button>
    )
    const buttons = (
        <>
            {mobile && cancel}
            <Button type="button" variant="ghost" size="sm" className={buttonClass} disabled={!allowed} onClick={onAll} aria-label={all ? "Limpar" : "Escolher todas"}>
                {all ? "Limpar" : mobile ? "Todas" : "Escolher todas"}
            </Button>
            {!mobile && cancel}
            <Button type="button" size="sm" className={cn(mobile && "h-auto min-h-11 min-w-0 flex-1 whitespace-normal px-2 leading-tight")} disabled={!chosen} onClick={onStart}>
                <Icon className="h-3.5 w-3.5" aria-hidden /> {confirm}
            </Button>
        </>
    )
    return (
        <motion.div role="region" aria-label={`Escolha das ${many}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} transition={{ duration: 0.18 }} className={cn("flex shrink-0 gap-2 border-t bg-card px-3 py-2", mobile ? "flex-col" : "flex-wrap items-center")}>
            <p role="status" className={cn("mr-auto", mobile ? "text-xs" : "text-sm")}>
                {chosen ? (chosen === 1 ? `1 ${one} escolhida` : `${chosen} ${many} escolhidas`) : `Escolha as ${many} para ${verb}`}
                <span className="text-muted-foreground"> de {allowed} {allowed === 1 ? "disponível" : "disponíveis"}</span>
            </p>
            {mobile ? <div className="flex items-center gap-1">{buttons}</div> : buttons}
        </motion.div>
    )
}
