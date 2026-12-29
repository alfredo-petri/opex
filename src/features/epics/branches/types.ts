import type { EpicEnvironmentStatus, EpicSyncStatus } from "@/lib/db/models/EpicBranches"

export interface BranchCommitDto {
    sha: string
    /** Primeira linha da mensagem. */
    title: string
    author: string | null
    at: string | null
    url: string
}

/** Commits que uma branch tem e a outra não. */
export interface BranchDifferenceDto {
    total: number
    commits: BranchCommitDto[]
    /** O GitHub não devolveu todos os commits. */
    partial: boolean
}

export interface BranchComparisonDto {
    repo: string
    branch: string
    finalBranch: string
    branchSha: string
    finalSha: string
    /** No destino final e ainda fora da branch do épico: é o que a sincronização traz. */
    incoming: BranchDifferenceDto
    /** Na branch do épico e ainda fora do destino final. */
    outgoing: BranchDifferenceDto
    comparedAt: string
}

export interface EpicSyncDto {
    id: string
    status: EpicSyncStatus
    branch: string
    finalBranch: string
    sourceSha: string
    targetSha: string
    pull: { number: number; url: string } | null
    conflicts: string[] | null
    resultSha: string | null
    message: string | null
    startedAt: string
    endedAt: string | null
}

export interface SyncReviewDto {
    comparison: BranchComparisonDto
    /** Identifica os dois commits lidos: a confirmação é recusada se um deles mudou. */
    token: string
    upToDate: boolean
    /** Arquivos em conflito; `null` = a lista não pôde ser lida. */
    conflicts: string[] | null
    /** Mesas abertas que usam a branch do épico. */
    openWorkbenches: string[]
    blockers: string[]
}

export interface SyncResultDto {
    outcome: "up_to_date" | "synced" | "pull_open"
    message: string
    sync: EpicSyncDto | null
}

export interface EnvironmentDeliveryDto {
    taskId: string
    code: string
    title: string
}

export interface EnvironmentVersionDto {
    publicationId: string
    sha: string
    branch: string
    deliveries: EnvironmentDeliveryDto[]
    pending: EnvironmentDeliveryDto[]
    at: string
}

export interface EpicEnvironmentDto {
    id: string
    /** Volta no encerramento: só vale para a versão e a tentativa que a tela mostrou. */
    revision: string
    status: EpicEnvironmentStatus
    /** Etapa em curso, em texto; `null` parado. */
    step: string | null
    /** Versão no ar; `null` = nada publicado ou fora do ar. */
    published: EnvironmentVersionDto | null
    target: EnvironmentVersionDto | null
    offline: boolean
    /** A branch avançou depois da versão publicada. */
    outdated: boolean
    latestSha: string | null
    url: string | null
    port: number | null
    method: "local" | "github"
    warnings: string[]
    message: string | null
    updatedAt: string
    /** A versão no ar foi publicada com a telemetria ligada (OPE-293). */
    telemetry: boolean
}

export interface EnvironmentVariablesDto {
    /** Só os nomes: o valor aparece apenas por "Visualizar". */
    keys: string[]
    revision: string | null
    databaseKeys: string[]
    noDatabase: boolean
    noProduction: boolean
}

/** Um repositório do épico com o que esta entrega acrescenta. */
export interface EpicBranchRepoDto {
    projectId: string
    projectName: string
    repo: string
    branch: string | null
    finalBranch: string | null
    /** Por que o repositório fica fora do ambiente de teste. */
    excluded: string | null
    sync: EpicSyncDto | null
    environment: EpicEnvironmentDto | null
    variables: EnvironmentVariablesDto
}

export interface EpicBranchesDto {
    epicId: string
    editable: boolean
    /** Por que nenhuma gravação é aceita aqui (ex.: prévia do Opex). */
    blocked: string | null
    repos: EpicBranchRepoDto[]
}

export interface PublishReviewRepoDto {
    projectId: string
    projectName: string
    repo: string
    /** `null` = nem o cadastro do repositório pôde ser lido (o motivo está em `blockers`). */
    branch: string | null
    /** `null` = a ponta da branch não pôde ser lida (o motivo está em `blockers`). */
    sha: string | null
    /** Versão que será substituída. */
    current: { sha: string; at: string } | null
    deliveries: EnvironmentDeliveryDto[]
    pending: EnvironmentDeliveryDto[]
    blockers: string[]
    /** Nomes de variáveis iguais às da produção. */
    sharedVariables: string[]
    telemetry: PublishTelemetryDto
}

/** A opção "Receber telemetria desta versão" (OPE-293). */
export interface PublishTelemetryDto {
    /** Última escolha neste ambiente. */
    enabled: boolean
    /** Por que não dá para ligar. */
    blocked: string | null
    /** O Compose entrega a configuração a algum serviço; `null` = não foi possível conferir. */
    delivered: boolean | null
}

export interface PublishReviewDto {
    token: string
    repos: PublishReviewRepoDto[]
    excluded: { projectId: string; projectName: string; reason: string }[]
}
