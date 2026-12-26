"use client"

import { motion } from "framer-motion"
import { Button } from "@/components/ui/button"

interface HealthNoticeProps {
    failed: boolean
    onRetry: () => void
    onAnalyze: () => void
}

/** Aviso do modo Saúde quando ainda não há o que mostrar nos cartões. */
export function HealthNotice({ failed, onRetry, onAnalyze }: HealthNoticeProps) {
    return (
        <motion.div role={failed ? "alert" : "status"} initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.18 }} className="flex shrink-0 items-center gap-2 border-b bg-card px-3 py-2 text-xs md:text-sm">
            <p className="min-w-0 flex-1">{failed ? "Não foi possível carregar a saúde das entregas." : "Nenhuma análise deste épico ainda. A saúde aparece depois da primeira."}</p>
            <Button type="button" size="sm" variant="outline" className="h-11 shrink-0 md:h-8" onClick={failed ? onRetry : onAnalyze}>
                {failed ? "Tentar novamente" : "Analisar o épico"}
            </Button>
        </motion.div>
    )
}
