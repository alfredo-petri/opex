"use client"

import { AnimatePresence, motion } from "framer-motion"
import { CircleHelp } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"

/** O primeiro motivo na linha; todos ao abrir. No celular ele ocupa até duas linhas e, sem largura, fica só o ícone. */
export function WaitingReasons({ reasons, mobile = false }: { reasons: readonly string[]; mobile?: boolean }) {
    return (
        <Popover>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    className={cn("flex items-center gap-1.5 rounded text-left text-xs text-muted-foreground hover:text-foreground", mobile ? "h-11 w-full" : "min-w-[12rem] flex-1 basis-0")}
                    aria-label={`Por que está assim: ${reasons.join(" ")}`}
                >
                    <CircleHelp className={cn("shrink-0", mobile ? "h-4 w-4" : "h-3.5 w-3.5")} aria-hidden />
                    <AnimatePresence mode="wait" initial={false}>
                        <motion.span key={reasons[0]} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} className={mobile ? "hidden min-w-0 @[7rem]:line-clamp-2" : "truncate"}>
                            {reasons[0]}
                        </motion.span>
                    </AnimatePresence>
                    {reasons.length > 1 && <span className="shrink-0 font-medium">+{reasons.length - 1}</span>}
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-[min(20rem,calc(100vw-2rem))] p-3">
                <ul aria-label="Situação do épico" className="space-y-2 text-sm">
                    {reasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                    ))}
                </ul>
            </PopoverContent>
        </Popover>
    )
}
