import type { IntegrationCheckStatus } from "@/lib/db/models/Epic"

/** Branch de integração por repositório (OPE-289). Módulo puro. */

export const INTEGRATION_ERROR = {
    changed: "EPIC_INTEGRATION_CHANGED",
    confirm: "EPIC_INTEGRATION_CONFIRM",
    blocked: "EPIC_INTEGRATION_BLOCKED",
    exists: "EPIC_INTEGRATION_EXISTS",
    uncertain: "EPIC_INTEGRATION_UNCERTAIN",
    notFound: "EPIC_INTEGRATION_NOT_FOUND",
    unavailable: "EPIC_ROUTE_UNAVAILABLE",
} as const

export const INTEGRATION_MODES = ["inherit", "existing", "create"] as const
export type IntegrationMode = (typeof INTEGRATION_MODES)[number]

export const INTEGRATION_MODE_LABELS: Record<IntegrationMode, string> = {
    inherit: "Herdar da central",
    existing: "Usar branch existente",
    create: "Criar branch",
}

export const BRANCH_NAME_MAX = 120

export const CHECK_LABELS: Record<IntegrationCheckStatus, string> = {
    ok: "Conferida",
    missing: "Branch não encontrada",
    rewritten: "Histórico alterado",
    no_access: "Sem acesso",
    unavailable: "Não conferida",
    conflict: "Configuração incompatível",
}

/** Escolhas que só valem depois de a pessoa ler e aceitar. */
export const INTEGRATION_CONFIRMATIONS = ["shared", "protected"] as const
export type IntegrationConfirmation = (typeof INTEGRATION_CONFIRMATIONS)[number]

/** Uma reserva mais antiga que isso, sem resposta, já pode ser resolvida pela pessoa. */
export const CREATION_GRACE_MS = 60_000
