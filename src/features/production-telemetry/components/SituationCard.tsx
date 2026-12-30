"use client"

import { AnimatePresence, motion } from "framer-motion"
import { fadeUp } from "@/components/motion/presets"
import { Badge, type BadgeProps } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { describeLosses } from "@/features/epics/telemetry/status"
import { formatCount, formatMoment, formatRate } from "@/features/observability/format"
import { InfoList } from "@/features/prognostic-agent/components/InfoList"
import { formatSamples } from "../format"
import { PRODUCTION_STATUS, type ProductionStatus } from "../status"
import type { ProductionTelemetryDto, RefusalCountDto } from "../types"

const TONES: Partial<Record<ProductionStatus, BadgeProps["variant"]>> = { receiving: "default", refused: "destructive" }
const PROOFS = { environment: "Ambiente do Opex", actions: "GitHub Actions", both: "Ambiente do Opex e GitHub Actions" } as const

/** Recusas por motivo, da mais comum para a menos. */
export const RefusalList = ({ items }: { items: readonly RefusalCountDto[] }) => (
    <ul className="space-y-1 text-xs text-muted-foreground" aria-label="Recusas por motivo">
        {items.map(({ code, message, count }) => (
            <li key={code} className="break-words">
                <span className="tabular-nums text-foreground">{formatCount(count)}</span> · {message} <span className="font-mono">({code})</span>
            </li>
        ))}
    </ul>
)

/** A situação da coleta, o que fazer e a base dos números. */
export function SituationCard({ data }: { data: ProductionTelemetryDto }) {
    const { status, hint, proof, onAir, unproven, lastReceivedAt, period, coverage, losses, batches, refusal } = data
    const refused = batches.refused.reduce((total, { count }) => total + count, 0)
    return (
        <Card>
            <CardHeader className="flex-row flex-wrap items-center gap-2 space-y-0 pb-2">
                <CardTitle className="text-sm">Situação da coleta</CardTitle>
                <Badge variant={TONES[status] ?? "secondary"} aria-live="polite">
                    {PRODUCTION_STATUS[status].label}
                </Badge>
            </CardHeader>
            <CardContent className="space-y-4 pt-2">
                <AnimatePresence mode="wait" initial={false}>
                    <motion.div key={status} variants={fadeUp} initial="hidden" animate="visible" exit="exit" className="space-y-1 text-sm">
                        {hint && <p className="break-words text-muted-foreground">{hint}</p>}
                        {status === "unproven" && unproven && (
                            <p className="break-words">
                                Última versão sem prova: <span className="font-mono text-xs">{unproven.commit.slice(0, 7)}</span> em {formatMoment(unproven.at)}
                            </p>
                        )}
                        {status === "refused" && refusal && (
                            <p className="break-words text-destructive">
                                Última recusa em {formatMoment(refusal.at)}: {refusal.message}
                                {refusal.path && (
                                    <>
                                        {" "}
                                        em <span className="font-mono">{refusal.path}</span>
                                    </>
                                )}
                            </p>
                        )}
                    </motion.div>
                </AnimatePresence>
                <InfoList
                    items={[
                        { label: "Versão no ar", value: onAir ? `${onAir.label}, desde ${formatMoment(onAir.since)}` : "Nenhum deploy comprovado" },
                        { label: "Prova do deploy", value: proof ? PROOFS[proof] : "Não configurada" },
                        { label: "Último recebimento", value: lastReceivedAt ? formatMoment(lastReceivedAt) : "Nada recebido" },
                        { label: "Lotes", value: `${formatCount(batches.accepted)} aceitos, ${formatCount(batches.duplicated)} repetidos, ${formatCount(refused)} recusados` },
                    ]}
                />
                {period && (
                    <section className="space-y-2" aria-label="Últimas 24 horas da versão no ar">
                        <h3 className="text-xs font-medium text-muted-foreground">Últimas 24 horas da versão no ar</h3>
                        <InfoList
                            items={[
                                { label: "Medições recebidas", value: formatSamples(losses.received) },
                                { label: "Tempo no ar com coleta", value: coverage.ratio === null ? "Desconhecido" : `${Math.floor(coverage.ratio * 100)}%` },
                                { label: "Amostragem", value: losses.sampling === null ? "Desconhecida" : formatRate(losses.sampling) },
                                { label: "Perdas", value: losses.sampling === null ? "Desconhecidas" : (describeLosses(losses) ?? "Nenhuma") },
                            ]}
                        />
                    </section>
                )}
                {batches.refused.length > 0 && <RefusalList items={batches.refused} />}
            </CardContent>
        </Card>
    )
}
