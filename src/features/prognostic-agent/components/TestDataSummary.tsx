"use client"

import { useRef } from "react"
import { VirtualStack } from "@/components/list/VirtualStack"
import { describeLosses } from "@/features/epics/telemetry/status"
import { formatCount } from "@/features/observability/format"
import { formatExactWindow } from "../format"
import type { TestDataDto } from "../types"
import { InfoList } from "./InfoList"

/** Volume, cobertura, perdas e lacunas dos dados de uma publicação de teste (OPE-293). */
export function TestDataSummary({ data: { period, batches, coverage, losses, operations, gaps } }: { data: TestDataDto }) {
    const scrollRef = useRef<HTMLDivElement>(null)
    const labels = new Map(operations.map(({ id, label }) => [id, label]))
    return (
        <div className="space-y-4">
            <InfoList
                items={[
                    { label: "Dados lidos", value: formatExactWindow(period) },
                    { label: "Lotes recebidos", value: formatCount(batches) },
                    { label: "Período com coleta", value: coverage.ratio === null ? "Desconhecido" : `${Math.floor(coverage.ratio * 100)}%` },
                    { label: "Perdas", value: batches === 0 ? "Desconhecidas" : (describeLosses(losses) ?? "Nenhuma") },
                ]}
            />
            {gaps.length > 0 && (
                <ul className="list-disc space-y-1 break-words pl-5 text-sm text-(--chart-negative-3)" aria-label="Lacunas dos dados">
                    {gaps.map((gap) => (
                        <li key={gap}>{gap}</li>
                    ))}
                </ul>
            )}
            {operations.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nenhuma operação medida no período.</p>
            ) : (
                <div ref={scrollRef} role="group" aria-label="Operações medidas" className="max-h-72 overflow-y-auto rounded-lg border">
                    <VirtualStack
                        className="divide-y"
                        count={operations.length}
                        scrollRef={scrollRef}
                        estimateSize={60}
                        getKey={(index) => operations[index]!.id}
                        renderItem={(index) => {
                            const { label, parent, count, gap } = operations[index]!
                            return (
                                <div className="space-y-0.5 px-3 py-2.5 text-sm">
                                    <div className="flex items-baseline justify-between gap-3">
                                        <p className="min-w-0 break-words">{label}</p>
                                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{count === 1 ? "1 medição" : `${formatCount(count)} medições`}</span>
                                    </div>
                                    {parent && <p className="text-xs text-muted-foreground">Faz parte de {labels.get(parent) ?? parent}</p>}
                                    {gap && <p className="text-xs text-(--chart-negative-3)">{gap}</p>}
                                </div>
                            )
                        }}
                    />
                </div>
            )}
        </div>
    )
}
