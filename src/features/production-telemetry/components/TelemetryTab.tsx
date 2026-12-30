"use client"

import { TriangleAlert } from "lucide-react"
import { ErrorState } from "@/components/feedback/ErrorState"
import { PanelMessage } from "@/components/metrics/PanelMessage"
import type { ProjectTabProps } from "@/features/observability/components/tab"
import { apiErrorMessage } from "@/lib/api"
import { useProductionTelemetry } from "../hooks/useProductionTelemetry"
import { CredentialCard } from "./CredentialCard"
import { ReleaseCard } from "./ReleaseCard"
import { SituationCard } from "./SituationCard"
import { TELEMETRY_GRID, TelemetrySkeleton } from "./TelemetrySkeleton"

/** Aba Telemetria do projeto (OPE-294): situação da coleta, credencial e o que cada versão mediu. */
export function TelemetryTab({ project, view, onView }: ProjectTabProps) {
    const { data, error, isError, refetch } = useProductionTelemetry(project)
    if (!data) return isError ? <ErrorState title="Não foi possível carregar a telemetria" description={apiErrorMessage(error, "Tente novamente.")} onRetry={() => void refetch()} /> : <TelemetrySkeleton />
    return (
        <div className="space-y-4">
            {isError && <PanelMessage icon={TriangleAlert} tone="warning" title="Mostrando a última leitura" description={apiErrorMessage(error, "A atualização falhou.")} />}
            <div className={TELEMETRY_GRID}>
                <SituationCard data={data} />
                <CredentialCard project={project} data={data} />
            </div>
            <ReleaseCard project={project} versions={data.versions} chosen={view.versao} onChoose={(versao) => onView({ versao })} />
        </div>
    )
}
