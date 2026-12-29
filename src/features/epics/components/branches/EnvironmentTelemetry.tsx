"use client"

import { useState } from "react"
import { AnimatePresence, motion } from "framer-motion"
import { RotateCw } from "lucide-react"
import { fadeUp } from "@/components/motion/presets"
import { Badge, type BadgeProps } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { formatDateTime } from "@/features/tasks/format"
import { apiErrorMessage } from "@/lib/api"
import { useEnvironmentTelemetry, useRevokeTelemetry } from "../../hooks/useEnvironmentTelemetry"
import { describeLosses, TELEMETRY_STATUS, type TelemetryStatus } from "../../telemetry/status"
import type { EnvironmentTelemetryDto } from "../../telemetry/types"
import { BRANCHES_LIST } from "./branches-layout"

const TONES: Partial<Record<TelemetryStatus, BadgeProps["variant"]>> = { receiving: "default", refused: "destructive" }
const number = new Intl.NumberFormat("pt-BR")

function Facts({ data }: { data: EnvironmentTelemetryDto }) {
    const { hint, delivered, lastReceivedAt, coverage, losses, refusal, status, revocable } = data
    const lost = describeLosses(losses)
    return (
        <>
            {hint && <p className="break-words text-muted-foreground">{hint}</p>}
            {revocable && !delivered && <p className="break-words text-warning">O Compose não entrega OPEX_TELEMETRY_* a nenhum serviço. Acrescente env_file ou as variáveis ao serviço do servidor.</p>}
            {lastReceivedAt && <p>Último envio em {formatDateTime(lastReceivedAt)}</p>}
            {lastReceivedAt && (
                <p>
                    Últimas 24 horas: {number.format(losses.received)} medições{coverage.ratio !== null && `, ${number.format(Math.floor(coverage.ratio * 100))}% do período com coleta`}
                </p>
            )}
            {lost && <p className="break-words text-warning">Perdas: {lost}</p>}
            {refusal && status === "refused" && (
                <p className="break-words text-destructive">
                    Última recusa em {formatDateTime(refusal.at)}: {refusal.message}
                    {refusal.path && (
                        <>
                            {" "}
                            em <span className="font-mono">{refusal.path}</span>
                        </>
                    )}
                </p>
            )}
        </>
    )
}

interface EnvironmentTelemetryProps {
    epicId: string
    projectId: string
    projectName: string
    /** A versão no ar foi publicada com a telemetria ligada. */
    enabled: boolean
}

/** Situação da telemetria do ambiente de teste (OPE-293). */
export function EnvironmentTelemetry({ epicId, projectId, projectName, enabled }: EnvironmentTelemetryProps) {
    const { data, error, isLoading, refetch } = useEnvironmentTelemetry(epicId, projectId, enabled)
    const revoke = useRevokeTelemetry(epicId, projectId)
    const [stopping, setStopping] = useState<string | null>(null)
    const status = enabled ? data?.status : "off"
    const close = () => {
        setStopping(null)
        revoke.reset()
    }
    return (
        <div role="group" aria-label={`Telemetria de ${projectName}`} className={BRANCHES_LIST}>
            <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">Telemetria</span>
                {status && (
                    <Badge variant={TONES[status] ?? "secondary"} aria-live="polite">
                        {TELEMETRY_STATUS[status].label}
                    </Badge>
                )}
                {data?.revocable && (
                    <Button type="button" variant="ghost" size="sm" className="h-7 sm:ml-auto" onClick={() => setStopping(data.publicationId)}>
                        Parar de receber
                    </Button>
                )}
            </div>
            {isLoading && <Skeleton role="status" aria-label="Carregando a telemetria" className="h-4 w-56 max-w-full" />}
            {!enabled && <p className="text-muted-foreground">{TELEMETRY_STATUS.off.hint}</p>}
            {enabled && !data && error && (
                <div role="alert" className="flex flex-wrap items-center gap-2 text-warning">
                    {apiErrorMessage(error, "Não foi possível carregar a telemetria.")}
                    <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
                        <RotateCw aria-hidden /> Tentar novamente
                    </Button>
                </div>
            )}
            <AnimatePresence initial={false} mode="wait">
                {enabled && data && (
                    <motion.div key={data.status} variants={fadeUp} initial="hidden" animate="visible" exit="exit" className="space-y-1">
                        <Facts data={data} />
                    </motion.div>
                )}
            </AnimatePresence>
            {stopping && (
                <ConfirmDialog
                    open
                    onOpenChange={(open) => !open && close()}
                    title={`Parar de receber a telemetria de ${projectName}`}
                    description="A credencial desta versão deixa de valer na hora. O ambiente continua no ar e o que já chegou continua disponível para análise. Para voltar a receber, atualize o ambiente."
                    confirmLabel="Parar de receber"
                    variant="destructive"
                    pending={revoke.isPending}
                    onConfirm={() => revoke.mutate(stopping, { onSuccess: close })}
                >
                    {revoke.isError && (
                        <p role="alert" className="break-words text-sm text-destructive">
                            {apiErrorMessage(revoke.error, "Não foi possível parar de receber.")}
                        </p>
                    )}
                </ConfirmDialog>
            )}
        </div>
    )
}
