import type { Measurement } from "@/features/epics/telemetry/contract"
import type { CoverageSummary, LossSummary } from "@/features/epics/telemetry/merge"
import type { ProductionErrorCode } from "./contract"
import type { ProductionStatus } from "./status"

/** Telemetria de produção (OPE-294) na tela e nas análises. Nunca leva a credencial nem o hash dela. */

export interface IssuedCredentialDto {
    /** O bloco para o servidor da aplicação. Aparece só na resposta que gerou a credencial. */
    variables: { key: string; value: string }[]
    /** Até quando a credencial anterior ainda vale; `null` = não havia outra. */
    previousUntil: string | null
}

export interface NamedValue {
    label: string
    value: string
}

type Unit = Measurement["unit"]

/** Medida de uma etapa, por lado da comparação. As demais condições estão somadas. */
export interface MeasureRowDto {
    operation: string
    label: string
    /** Etapa que a contém: as duas nunca são somadas. */
    parent: string | null
    metric: string
    kind: Measurement["kind"]
    unit: Unit
    /** Ex.: Clássico; `null` = a medição não informa o lado. */
    side: string | null
    /** `null` = o tipo não informa quantas medições o sustentam. */
    count: number | null
    value: number | null
    p50: { value: number; above: boolean } | null
    p95: { value: number; above: boolean } | null
    /** Quantas medições em cada faixa (até `limit`; `null` = acima da última). */
    buckets: { limit: number | null; count: number }[]
}

export interface TimeRowDto {
    operation: string
    label: string
    metric: string
    side: string | null
    totalMs: number
    count: number
}

export interface PairSideDto {
    value: string
    sample: number
    average: number | null
    p50: { value: number; above: boolean } | null
    p95: { value: number; above: boolean } | null
}

export interface PairDto {
    operation: string
    label: string
    metric: string
    unit: Unit
    /** Faixas iguais nos dois lados. */
    limits: number[]
    dimension: string
    /** Condições iguais nos dois lados. */
    context: NamedValue[]
    sides: [PairSideDto, PairSideDto]
}

export interface MissingPairDto {
    operation: string
    label: string
    metric: string
    unit: Unit
    limits: number[]
    dimension: string
    context: NamedValue[]
    /** Quantas medições cada lado já tem; são precisas `need`. */
    sides: { value: string; sample: number }[]
    need: number
}

/** O que uma versão mediu num período. */
export interface ReleaseDetailDto {
    release: { id: string; label: string }
    period: { from: string; to: string }
    batches: number
    coverage: CoverageSummary
    losses: LossSummary
    operations: MeasureRowDto[]
    /** Tempo acumulado por etapa e lado, do maior para o menor. */
    time: TimeRowDto[]
    pairs: PairDto[]
    missing: MissingPairDto[]
    gaps: string[]
    /** Ao menos uma operação tem medições suficientes. */
    ready: boolean
}

export interface RefusalCountDto {
    code: ProductionErrorCode
    message: string
    count: number
}

export interface TelemetryVersionDto {
    id: string
    label: string
    current: boolean
    /** Entradas no ar, da mais antiga para a mais nova; vazio = o histórico dela já venceu. */
    startedAt: string[]
    lastReceivedAt: string | null
    accepted: number
    duplicated: number
    refused: RefusalCountDto[]
}

export interface ProductionTelemetryDto {
    /** Há uma credencial valendo. */
    configured: boolean
    /** Por que não dá para gerar uma credencial aqui. */
    blocked: string | null
    /** Por que não dá para revogar a credencial aqui. */
    revokeBlocked: string | null
    /** Vai de volta ao gerar ou revogar: uma mudança feita em outro lugar é recusada. */
    revision: number
    credentialSince: string | null
    previousUntil: string | null
    revokedAt: string | null
    /** De onde vem a prova dos deploys; `null` = nada configurado. */
    proof: "environment" | "actions" | "both" | null
    status: ProductionStatus
    hint: string
    onAir: { id: string; label: string; since: string } | null
    unproven: { commit: string; at: string } | null
    lastReceivedAt: string | null
    /** Últimas 24 horas da versão no ar. */
    period: { from: string; to: string } | null
    coverage: CoverageSummary
    losses: LossSummary
    batches: { accepted: number; duplicated: number; refused: RefusalCountDto[] }
    refusal: { code: ProductionErrorCode; path: string | null; message: string; at: string } | null
    /** Versões que enviaram dados, da mais recente para a mais antiga. */
    versions: TelemetryVersionDto[]
}
