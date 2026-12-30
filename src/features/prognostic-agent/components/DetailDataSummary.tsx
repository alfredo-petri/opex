"use client"

import { useState } from "react"
import { CollapsibleBlock } from "@/components/ui/collapsible-block"
import { ReleaseDetail } from "@/features/production-telemetry/components/ReleaseDetail"
import { formatMoment } from "@/features/observability/format"
import { formatSamples } from "@/features/production-telemetry/format"
import { PRODUCTION_STATUS } from "@/features/production-telemetry/status"
import type { DetailDataDto, DetailProjectDto, DetailReceptionDto } from "../types"

const REASONS: Record<Exclude<DetailProjectDto["state"], "data">, string> = {
    off: "O projeto não envia telemetria detalhada. Para ligar, gere a credencial na aba Telemetria dele, na Observabilidade.",
    empty: "Nenhum lote que possa ser usado no período escolhido.",
    failed: "Não foi possível ler os dados detalhados deste projeto.",
}

/** A recepção no momento da leitura, que pode não ter relação com o período escolhido. */
function Reception({ reception: { status, hint, reason, lastReceivedAt, checkedAt } }: { reception: DetailReceptionDto }) {
    return (
        <div className="space-y-1 text-xs text-muted-foreground">
            <p className="break-words">
                Recepção em {formatMoment(checkedAt)}: <span className="text-foreground">{PRODUCTION_STATUS[status].label}</span> · {lastReceivedAt ? `último recebimento em ${formatMoment(lastReceivedAt)}` : "nada recebido até agora"}
            </p>
            {reason && <p className="break-words">{reason}</p>}
            {hint && <p className="break-words">{hint}</p>}
        </div>
    )
}

/** Dados detalhados de produção por projeto e versão (OPE-294): na etapa Dados e, congelados, na página da análise. */
export function DetailDataSummary({ data: { projects } }: { data: DetailDataDto }) {
    const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
    const toggle = (key: string, next: boolean) => setOpen((current) => new Set(next ? [...current, key] : [...current].filter((item) => item !== key)))
    if (projects.length === 0) return <p className="text-sm text-muted-foreground">Nenhuma entrega escolhida tem projeto na Observabilidade.</p>
    return (
        <div className="space-y-5">
            {projects.map(({ id, name, state, releases, omitted, warning, excluded, reception }) => (
                <section key={id} className="space-y-2" aria-label={`Dados detalhados de ${name}`}>
                    <h3 className="break-words text-sm font-medium">{name}</h3>
                    {warning && <p className="break-words text-xs text-(--chart-negative-3)">{warning}</p>}
                    {state !== "data" && <p className="text-sm text-muted-foreground">{REASONS[state]}</p>}
                    {reception && <Reception reception={reception} />}
                    {excluded.map((reason) => (
                        <p key={reason} className="break-words text-xs text-muted-foreground">
                            {reason}
                        </p>
                    ))}
                    {releases.map((detail) => {
                        const key = `${id}-${detail.release.id}`
                        return (
                            <CollapsibleBlock
                                key={key}
                                id={`dados-${key}`}
                                title={`Versão ${detail.release.label}`}
                                description={[formatSamples(detail.losses.received), detail.coverage.ratio === null ? "cobertura desconhecida" : `coleta em ${Math.floor(detail.coverage.ratio * 100)}% do tempo no ar`, ...(detail.ready ? [] : ["amostra insuficiente"])].join(" · ")}
                                open={open.has(key)}
                                onOpenChange={(next) => toggle(key, next)}
                            >
                                <ReleaseDetail detail={detail} />
                            </CollapsibleBlock>
                        )
                    })}
                    {omitted > 0 && <p className="text-xs text-muted-foreground">{omitted === 1 ? "1 versão mais antiga com dados ficou de fora." : `${omitted} versões mais antigas com dados ficaram de fora.`}</p>}
                </section>
            ))}
        </div>
    )
}
