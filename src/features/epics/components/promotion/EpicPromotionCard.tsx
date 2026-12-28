"use client"

import { Card, CardContent } from "@/components/ui/card"
import { useEpicPromotions } from "../../hooks/useEpicPromotions"
import { PromotionSection } from "./PromotionSection"

/** Entrega final na página do épico. Só aparece com alguma branch do épico; `expected` reserva o lugar enquanto carrega. */
export function EpicPromotionCard({ epicId, expected, onConclude }: { epicId: string; expected: boolean; onConclude: (() => void) | null }) {
    const { data } = useEpicPromotions(epicId)
    if (data ? !data.repos.length : !expected) return null
    return (
        <Card>
            <CardContent className="space-y-3 pt-4">
                <h2 className="text-sm font-semibold">Entrega final</h2>
                <PromotionSection epicId={epicId} onConclude={onConclude} />
            </CardContent>
        </Card>
    )
}
