import type { TelemetryErrorCode } from "./contract"
import type { CoverageSummary, LossSummary } from "./merge"
import type { TelemetryStatus } from "./status"

/** O bloco "Telemetria" do ambiente de teste (OPE-293). Nunca leva a credencial nem o hash dela. */
export interface EnvironmentTelemetryDto {
    /** Publicação que recebe os dados; `null` = a versão no ar não coleta. */
    publicationId: string | null
    status: TelemetryStatus
    hint: string
    /** Dá para "Parar de receber". */
    revocable: boolean
    /** O Compose entrega as variáveis a algum serviço. */
    delivered: boolean
    lastReceivedAt: string | null
    /** Trecho a que a amostra, as perdas e a cobertura se referem (até 24 horas). */
    period: { from: string; to: string } | null
    losses: LossSummary
    coverage: CoverageSummary
    batches: { accepted: number; duplicated: number; refused: number }
    refusal: { code: TelemetryErrorCode; path: string | null; message: string; at: string } | null
}

export interface TestPublicationListDto {
    publications: TestPublicationDto[]
    /** De onde a próxima página continua; `null` = não há mais. */
    next: string | null
}

/** Uma publicação que recebeu telemetria, no ar ou já encerrada. */
export interface TestPublicationDto {
    id: string
    projectId: string
    projectName: string
    repo: string
    sha: string
    branch: string
    activatedAt: string
    endedAt: string | null
    lastReceivedAt: string | null
    live: boolean
    /** Lotes somados. */
    batches: number
    deliveries: { taskId: string; code: string }[]
}
