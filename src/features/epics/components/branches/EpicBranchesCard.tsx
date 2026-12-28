"use client"

import { Card, CardContent } from "@/components/ui/card"
import { useEpicBranches } from "../../hooks/useEpicBranches"
import { BranchesSection } from "./BranchesSection"

/** Sincronização e ambiente de teste na página do épico. Só aparece com alguma branch do épico ou ambiente a encerrar; `expected` reserva o lugar enquanto carrega. */
export function EpicBranchesCard({ epicId, expected }: { epicId: string; expected: boolean }) {
    const { data } = useEpicBranches(epicId)
    if (data ? !data.repos.some((repo) => !repo.excluded || (repo.environment && repo.environment.status !== "stopped")) : !expected) return null
    return (
        <Card>
            <CardContent className="space-y-3 pt-4">
                <h2 className="text-sm font-semibold">Branch do épico e ambiente de teste</h2>
                <BranchesSection epicId={epicId} />
            </CardContent>
        </Card>
    )
}
