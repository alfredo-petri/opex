"use client"

import { AnimatePresence, motion } from "framer-motion"
import { ChartNoAxesColumn } from "lucide-react"
import { EmptyState } from "@/components/feedback/EmptyState"
import { ErrorState } from "@/components/feedback/ErrorState"
import { tabSwap } from "@/components/motion/presets"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { FieldPicker } from "@/features/observability/components/FieldPicker"
import { formatCount, formatMoment } from "@/features/observability/format"
import { apiErrorMessage } from "@/lib/api"
import { useReleaseDetail } from "../hooks/useProductionTelemetry"
import type { ProductionTelemetryDto, TelemetryVersionDto } from "../types"
import { ReleaseDetail } from "./ReleaseDetail"
import { RefusalList } from "./SituationCard"
import { ReleaseSkeleton } from "./TelemetrySkeleton"

interface ReleaseCardProps {
    project: string
    versions: ProductionTelemetryDto["versions"]
    /** Versão pedida na URL; vazio = a que está no ar, ou a que enviou por último. */
    chosen: string
    onChoose: (releaseId: string) => void
}

const describe = ({ current, lastReceivedAt, accepted }: TelemetryVersionDto) => [current ? "No ar" : null, lastReceivedAt ? `último envio em ${formatMoment(lastReceivedAt)}` : "nenhum lote guardado", `${formatCount(accepted)} lotes`].filter(Boolean).join(" · ")

/** O que cada versão mediu. As versões nunca se somam. */
export function ReleaseCard({ project, versions, chosen, onChoose }: ReleaseCardProps) {
    const selected = chosen || (versions.find(({ current, accepted }) => current && accepted > 0) ?? versions[0])?.id
    const version = versions.find(({ id }) => id === selected)
    // Um link antigo pode apontar para uma versão que já não está na lista.
    const options = [...versions.map((item) => ({ value: item.id, label: item.label, description: describe(item) })), ...(selected && !version ? [{ value: selected, label: selected.slice(0, 7), description: "Fora da lista de versões recentes" }] : [])]
    return (
        <Card>
            <CardHeader className="pb-2">
                <CardTitle className="text-sm">Medições por versão</CardTitle>
                <CardDescription className="text-xs">Últimos 30 dias de uma versão por vez. As versões não se somam.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 pt-2">
                {selected ? (
                    <>
                        <FieldPicker label="Versão" placeholder="Escolha a versão" emptyText="Nenhuma versão enviou dados" value={selected} options={options} onPick={onChoose} />
                        {version && version.refused.length > 0 && <RefusalList items={version.refused} />}
                        <AnimatePresence mode="wait" initial={false}>
                            <motion.div key={selected} variants={tabSwap} initial="hidden" animate="visible" exit="exit">
                                <ReleaseContent project={project} releaseId={selected} />
                            </motion.div>
                        </AnimatePresence>
                    </>
                ) : (
                    <EmptyState icon={ChartNoAxesColumn} title="Nenhuma versão enviou dados" description="As medições aparecem aqui quando a aplicação publicada começar a enviar telemetria." />
                )}
            </CardContent>
        </Card>
    )
}

function ReleaseContent({ project, releaseId }: { project: string; releaseId: string }) {
    const { data, error, isError, refetch } = useReleaseDetail(project, releaseId)
    if (data) return <ReleaseDetail detail={data} />
    if (isError) return <ErrorState title="Não foi possível carregar a versão" description={apiErrorMessage(error, "Tente novamente.")} onRetry={() => void refetch()} />
    return <ReleaseSkeleton />
}
