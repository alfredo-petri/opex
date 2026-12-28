import type { GitRouteDto } from "@/features/agentic/git-route"
import type { IntegrationCheckStatus } from "@/lib/db/models/Epic"
import type { IntegrationConfirmation } from "./constants"

export interface IntegrationCheckDto {
    status: IntegrationCheckStatus
    /** O que houve e como resolver; `null` com a branch em ordem. */
    message: string | null
    checkedAt: string
}

export interface IntegrationDto {
    id: string
    branch: string
    finalBranch: string
    origin: "existing" | "created"
    createdFrom: { ref: string; sha: string } | null
    state: "creating" | "active"
    by: string
    at: string
    check: IntegrationCheckDto | null
    /** Criação sem resposta do GitHub, à espera da decisão da pessoa. */
    unresolved: boolean
}

/** Um repositório do épico: o que a central define e o que o épico escolheu. */
export interface EpicRepoIntegrationDto {
    projectId: string
    projectName: string
    repo: string
    /** `null` = projeto sem central: não abre mesa. */
    central: { base: string; target: string } | null
    integration: IntegrationDto | null
    /** Rota das próximas mesas; `null` sem central. */
    route: GitRouteDto | null
    /** Por que uma mesa nova não abre neste repositório agora. */
    impediment: string | null
    /** Aviso que não impede (ex.: o destino da central mudou). */
    notice: string | null
    /** Nome sugerido para uma branch nova. */
    suggestion: string
    /** Tarefas do épico neste repositório. */
    tasks: number
}

export interface EpicIntegrationsDto {
    epicId: string
    /** Só épico ativo muda de configuração. */
    editable: boolean
    repos: EpicRepoIntegrationDto[]
}

export interface IntegrationPreviewDto {
    /** Repositório (`dono/nome`) e o que está configurado nele hoje. */
    repo: string
    current: { id: string | null; label: string }
    /** Identifica o que esta prévia mostrou: a gravação que o envia é recusada se algo mudou. */
    token: string
    /** Rota das próximas mesas depois da mudança. */
    route: GitRouteDto
    /** De onde a branch nova sai. */
    from: { ref: string; sha: string } | null
    /** O que acontece ao confirmar. */
    consequences: string[]
    /** Precisam do aceite explícito. */
    confirmations: { id: IntegrationConfirmation; message: string }[]
    /** Impedem a mudança. */
    blockers: string[]
}

export interface BranchOptionDto {
    name: string
    protected: boolean
    /** Por que não pode ser escolhida. */
    conflict: string | null
}

export interface BranchListDto {
    branches: BranchOptionDto[]
    /** Há mais branches do que a consulta trouxe. */
    truncated: boolean
}
