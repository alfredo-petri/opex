"use client"

import { useRef } from "react"
import { Info } from "lucide-react"
import { VirtualStack } from "@/components/list/VirtualStack"
import { describeLosses } from "@/features/epics/telemetry/status"
import { formatCount, formatMoment, formatMs, formatRate } from "@/features/observability/format"
import { InfoList } from "@/features/prognostic-agent/components/InfoList"
import { formatBand, formatMeasure, formatSamples, metricLabel } from "../format"
import type { MeasureRowDto, ReleaseDetailDto, TimeRowDto } from "../types"
import { MissingList, PairList } from "./ComparisonLists"

/** O que uma versão mediu num período: o mesmo na aba Telemetria, na etapa Dados e na página da análise. */
export function ReleaseDetail({ detail: { period, batches, coverage, losses, operations, time, pairs, missing, gaps } }: { detail: ReleaseDetailDto }) {
    return (
        <div className="space-y-4">
            <InfoList
                items={[
                    { label: "Período", value: `${formatMoment(period.from)} a ${formatMoment(period.to)}` },
                    { label: "Lotes somados", value: formatCount(batches) },
                    { label: "Tempo no ar com coleta", value: coverage.ratio === null ? "Desconhecido" : `${Math.floor(coverage.ratio * 100)}%` },
                    { label: "Perdas", value: batches === 0 ? "Desconhecidas" : (describeLosses(losses) ?? "Nenhuma") },
                    { label: "Amostragem", value: losses.sampling === null ? "Desconhecida" : formatRate(losses.sampling) },
                    { label: "Comparações", value: formatCount(pairs.length) },
                ]}
            />
            {gaps.length > 0 && (
                <ul className="space-y-1 text-xs text-muted-foreground" aria-label="O que falta nestes dados">
                    {gaps.map((gap) => (
                        <li key={gap} className="flex gap-1.5">
                            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> <span className="min-w-0 break-words">{gap}</span>
                        </li>
                    ))}
                </ul>
            )}
            {operations.length === 0 ? <p className="text-sm text-muted-foreground">Nenhuma operação medida no período.</p> : <Operations rows={operations} />}
            {time.length > 0 && <TimeList rows={time} />}
            {pairs.length > 0 && <PairList pairs={pairs} />}
            {missing.length > 0 && <MissingList items={missing} />}
        </div>
    )
}

const Heading = ({ children }: { children: string }) => <h4 className="text-sm font-medium">{children}</h4>

function Operations({ rows }: { rows: readonly MeasureRowDto[] }) {
    const scrollRef = useRef<HTMLDivElement>(null)
    const labels = new Map(rows.map(({ operation, label }) => [operation, label]))
    return (
        <section className="space-y-2">
            <Heading>Operações</Heading>
            <div ref={scrollRef} role="group" aria-label="Operações medidas" className="max-h-96 overflow-y-auto rounded-lg border">
                <VirtualStack className="divide-y" count={rows.length} scrollRef={scrollRef} estimateSize={92} getKey={(index) => String(index)} renderItem={(index) => <Operation row={rows[index]!} labels={labels} />} />
            </div>
        </section>
    )
}

function Operation({ row: { label, parent, metric, kind, unit, side, count, value, p50, p95, buckets }, labels }: { row: MeasureRowDto; labels: ReadonlyMap<string, string> }) {
    const filled = buckets.map((bucket, index) => ({ ...bucket, previous: buckets[index - 1]?.limit ?? null })).filter((bucket) => bucket.count > 0)
    return (
        <div className="space-y-1 px-3 py-2.5 text-sm">
            <div className="flex items-baseline justify-between gap-3">
                <p className="min-w-0 break-words">
                    {label} <span className="text-xs text-muted-foreground">{[metricLabel(metric), side].filter(Boolean).join(" · ")}</span>
                </p>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{count === null ? "medições não informadas" : formatSamples(count)}</span>
            </div>
            {parent && <p className="text-xs text-muted-foreground">Faz parte de {labels.get(parent) ?? parent}</p>}
            <p className="text-xs tabular-nums">{kind === "distribution" ? `Média ${formatMeasure(value, unit)} · p50 ${formatBand(p50, unit)} · p95 ${formatBand(p95, unit)}` : `${kind === "total" ? "Total" : "Razão"} ${formatMeasure(value, unit)}`}</p>
            {filled.length > 0 && (
                <p className="text-xs tabular-nums text-muted-foreground">
                    Faixas: {filled.map((bucket) => `${bucket.limit === null ? `acima de ${formatMeasure(bucket.previous, unit)}` : `até ${formatMeasure(bucket.limit, unit)}`}: ${formatCount(bucket.count)}`).join(" · ")}
                </p>
            )}
        </div>
    )
}

function TimeList({ rows }: { rows: readonly TimeRowDto[] }) {
    const longest = rows[0]!.totalMs
    return (
        <section className="space-y-2">
            <Heading>Tempo acumulado</Heading>
            <p className="text-xs text-muted-foreground">Uma etapa que contém outras já inclui o tempo delas: os valores não se somam.</p>
            <ul className="max-h-72 space-y-2 overflow-y-auto pr-1" aria-label="Tempo acumulado por etapa">
                {rows.map(({ operation, metric, label, side, totalMs, count }) => (
                    <li key={`${operation}|${metric}|${side}`} className="space-y-1 text-xs">
                        <div className="flex items-baseline justify-between gap-3">
                            <span className="min-w-0 break-words">{[label, ...(metric === "duration" ? [] : [metric]), side].filter(Boolean).join(" · ")}</span>
                            <span className="shrink-0 tabular-nums text-muted-foreground">
                                {formatMs(totalMs)} em {formatSamples(count)}
                            </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-muted" aria-hidden>
                            <div className="h-full rounded-full bg-primary" style={{ width: `${longest > 0 ? (totalMs / longest) * 100 : 0}%` }} />
                        </div>
                    </li>
                ))}
            </ul>
        </section>
    )
}
