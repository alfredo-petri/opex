import { Check } from "lucide-react"
import { cn } from "@/lib/utils"
import type { RepoPromotionDto } from "../../promotion/types"

/** Do PR à comprovação. Mergeado e comprovado são passos diferentes: só o segundo conta como entrega. */
export function PromotionSteps({ repo }: { repo: RepoPromotionDto }) {
    const delivered = repo.stage === "delivered"
    const merged = delivered || repo.merge !== null || repo.pull?.state === "merged"
    const steps = [
        { label: "PR aberto", done: merged || repo.pull?.state === "open" },
        { label: "Aprovado", done: merged || repo.approval !== null },
        { label: "Mergeado", done: merged },
        { label: "Comprovado", done: delivered },
    ]
    return (
        <ol aria-label="Passos da entrega" className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs sm:flex sm:flex-wrap">
            {steps.map(({ label, done }) => (
                <li key={label} className={cn("flex items-center gap-1", done ? "text-success" : "text-muted-foreground")}>
                    <span className={cn("flex h-4 w-4 shrink-0 items-center justify-center rounded-full border", done && "border-success bg-success/10")} aria-hidden>
                        {done && <Check className="h-3 w-3" />}
                    </span>
                    {label}
                    <span className="sr-only">{done ? ": feito" : ": falta"}</span>
                </li>
            ))}
        </ol>
    )
}
