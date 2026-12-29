import { formatCount } from "@/features/observability/format"
import type { EvidenceCheckDto, RunDetailDto } from "../../types"
import { HealthBadge } from "../badges"

/** O que a coleta sem IA encontrou para um alvo, com a situação decidida pela análise. */
export function CheckItem({ check: { code, title, count, ready, missing }, state }: { check: EvidenceCheckDto; state?: RunDetailDto["health"][number] }) {
    return (
        <li className="space-y-1 py-2.5 text-sm">
            <div className="flex items-start justify-between gap-3">
                <p className="min-w-0 break-words font-medium">
                    {code && <span className="font-mono text-xs text-muted-foreground">{code}</span>} {title}
                </p>
                {state?.state ? <HealthBadge state={state.state} /> : <span className="shrink-0 text-xs text-muted-foreground">{ready ? "Dados suficientes" : "Dados insuficientes"}</span>}
            </div>
            {state && <p className="break-words text-muted-foreground">{state.reason}</p>}
            <p className="text-xs text-muted-foreground">{formatCount(count)} medições no período</p>
            {missing.map(({ code: gap, message }) => (
                <p key={`${gap}:${message}`} className="text-xs text-(--chart-negative-3)">
                    {message}
                </p>
            ))}
        </li>
    )
}
