import { Skeleton } from "@/components/ui/skeleton"

/** Grade da situação e da credencial, a mesma do conteúdo carregado. */
export const TELEMETRY_GRID = "grid items-start gap-4 lg:grid-cols-[2fr_1fr]"

export const ReleaseSkeleton = () => (
    <div className="space-y-4" role="status" aria-label="Carregando a versão">
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-64 w-full" />
        <Skeleton className="h-40 w-full" />
    </div>
)

export const TelemetrySkeleton = () => (
    <div className="space-y-4" role="status" aria-label="Carregando a telemetria">
        <div className={TELEMETRY_GRID}>
            <Skeleton className="h-72 w-full" />
            <Skeleton className="h-40 w-full" />
        </div>
        <Skeleton className="h-96 w-full" />
    </div>
)
