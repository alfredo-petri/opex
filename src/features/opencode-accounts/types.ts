import { z } from "zod"
import type { FormField } from "@opencode/client"
import { OPENCODE_ACCOUNT_LABEL_MAX } from "./constants"

/** Contratos das contas dos providers do OpenCode (tela e API). Nenhum DTO carrega segredos. */

/** Campo de formulário de um método de login, como o OpenCode descreve (ex.: tipo de deploy do GitHub). */
export type OpencodeFormField = FormField

export type OpencodeAuthMethodDto =
    | { kind: "key"; id: "key"; label: string; fields: OpencodeFormField[] }
    | { kind: "oauth"; id: string; label: string; fields: OpencodeFormField[] }
    | { kind: "command"; id: string; label: string; command: string[] }

export interface OpencodeAccountDto {
    id: string
    label: string
    /** `external`: credencial mantida fora do OpenCode (OpenCode 2.4). */
    method: "key" | "oauth" | "external"
    /** Conta ativa: a que o OpenCode usa agora. */
    active: boolean
    /** Mensagem do OpenCode quando a conta precisa ser autenticada de novo. */
    needsAuth: string | null
    /** Em uso: entra na rotação do opencode-multiaccount (sem o plugin, só a ativa). */
    inRotation: boolean
    /** Cooldown por rate limit (429) vigente, com o fim em epoch ms. */
    cooldown: OpencodeAccountCooldownDto | null
}

export interface OpencodeAccountCooldownDto {
    until: number
    /** Origem do fim: `retry-after`, `reset-header` (headers do provedor) ou `default`. */
    source: string
}

/** Rotação do plugin opencode-multiaccount para o provider. */
export interface OpencodeRotationDto {
    available: boolean
    /** Aviso em pt-BR quando indisponível. */
    reason: string | null
}

export interface OpencodeEnvConnectionDto {
    name: string
    needsAuth: string | null
}

export interface OpencodeAuthProviderDto {
    /** Id da integração no OpenCode (ex.: `anthropic`). */
    id: string
    name: string
    /** Providers do OpenCode que usam esta integração. */
    providers: string[]
    methods: OpencodeAuthMethodDto[]
    /** Variáveis de ambiente que o OpenCode aceita para este provider (somente leitura aqui). */
    envNames: string[]
    accounts: OpencodeAccountDto[]
    envConnections: OpencodeEnvConnectionDto[]
    activeAccountId: string | null
    connected: boolean
    rotation: OpencodeRotationDto
}

export type OpencodeLoginStatus = "pending" | "complete" | "failed" | "expired"

export interface OpencodeLoginStatusDto {
    status: OpencodeLoginStatus
    message: string | null
}

export interface OpencodeOauthAttemptDto {
    attemptId: string
    url: string
    instructions: string
    /** `code`: o usuário cola o código; `auto`: o OpenCode conclui sozinho (código de dispositivo). */
    mode: "auto" | "code"
    expiresAt: number
}

export interface OpencodeCommandAttemptDto {
    attemptId: string
    expiresAt: number
}

const formValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])
export const formAnswerInputSchema = z.record(z.string(), formValueSchema)
export type OpencodeFormAnswer = z.infer<typeof formAnswerInputSchema>

const labelSchema = z.string().trim().max(OPENCODE_ACCOUNT_LABEL_MAX, `Use até ${OPENCODE_ACCOUNT_LABEL_MAX} caracteres`).optional()

export const keyConnectSchema = z.object({
    key: z.string().trim().min(1, "Informe a chave"),
    label: labelSchema,
    answer: formAnswerInputSchema.optional(),
})
export type KeyConnectInput = z.infer<typeof keyConnectSchema>

export const oauthStartSchema = z.object({
    methodId: z.string().min(1),
    label: labelSchema,
    answer: formAnswerInputSchema.optional(),
})
export type OauthStartInput = z.infer<typeof oauthStartSchema>

export const oauthCompleteSchema = z.object({ code: z.string().trim().min(1, "Cole o código recebido") })
export type OauthCompleteInput = z.infer<typeof oauthCompleteSchema>

export const commandStartSchema = z.object({ methodId: z.string().min(1), label: labelSchema })
export type CommandStartInput = z.infer<typeof commandStartSchema>

export const renameAccountSchema = z.object({
    label: z.string().trim().min(1, "Informe o nome da conta").max(OPENCODE_ACCOUNT_LABEL_MAX, `Use até ${OPENCODE_ACCOUNT_LABEL_MAX} caracteres`),
})
export type RenameAccountInput = z.infer<typeof renameAccountSchema>

export const rotationOrderSchema = z.object({
    order: z.array(z.string().min(1)).min(1, "Informe a ordem das contas").max(200),
})
export type RotationOrderInput = z.infer<typeof rotationOrderSchema>

export const rotationSelectionSchema = z.object({ selected: z.boolean() })
export type RotationSelectionInput = z.infer<typeof rotationSelectionSchema>

/** Estado da rotação de uma integração, como o RPC do plugin devolve (só ids e instantes). */
export const rotationStateSchema = z.object({
    integrationID: z.string(),
    configured: z.boolean(),
    order: z.array(z.string()),
    excluded: z.array(z.string()),
    activeID: z.string().nullable(),
    cooldowns: z.array(z.object({ credentialID: z.string(), until: z.number(), source: z.string() })),
})
export type RotationState = z.infer<typeof rotationStateSchema>

export const rotationStateListSchema = z.object({ version: z.string(), integrations: z.array(rotationStateSchema) })
