import { cn } from "@/lib/utils"
import { EDGE_TONE_LABELS, type EdgeTone } from "./EpicGraphEdge"

const LEGEND: { tone: EdgeTone; className: string; dash?: string }[] = [
    { tone: "pending", className: "stroke-warning", dash: "7 4" },
    { tone: "satisfied", className: "stroke-success" },
    { tone: "exception", className: "stroke-primary", dash: "8 3 2 3" },
    { tone: "membership", className: "stroke-border", dash: "2 5" },
    { tone: "scope", className: "stroke-muted-foreground", dash: "1 5" },
    { tone: "proposal", className: "stroke-info", dash: "5 5" },
    { tone: "origin", className: "stroke-info" },
]

/** O que cada traço quer dizer: no balão do desktop e na folha do celular. */
export function EdgeLegend({ className }: { className?: string }) {
    return (
        <div className={cn("space-y-2", className)}>
            {LEGEND.map(({ tone, className: stroke, dash }) => (
                <p key={tone} className="flex items-center gap-2">
                    <svg viewBox="0 0 40 6" className="h-1.5 w-10 shrink-0" aria-hidden>
                        <line x1="0" y1="3" x2="40" y2="3" strokeWidth="2" strokeDasharray={dash} className={stroke} />
                    </svg>
                    {EDGE_TONE_LABELS[tone]}
                </p>
            ))}
            <p className="border-t pt-2 text-muted-foreground">A seta sai de quem vem antes. Traço apagado: a ordem já é garantida por outro caminho. As ligações das análises não seguram nenhuma entrega.</p>
        </div>
    )
}
