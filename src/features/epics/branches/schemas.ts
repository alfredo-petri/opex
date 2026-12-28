import { z } from "zod"
import { ENV_KEY_PATTERN } from "@/features/environments/schemas"

/** Entradas da sincronização e do ambiente de teste do épico (mesmo schema na tela e na API). */

const token = z.string().regex(/^[a-f0-9]{32}$/, "Revisão inválida: abra a revisão de novo")
const projectId = z.string().regex(/^[a-f0-9]{24}$/i, "Projeto inválido")
const envKey = z.string().trim().min(1, "Informe o nome").max(100, "Máximo de 100 caracteres").regex(ENV_KEY_PATTERN, "Use letras, números e sublinhado, sem começar por número")

export const syncActionSchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("compare") }),
    z.object({ action: z.literal("review") }),
    z.object({ action: z.literal("start"), token }),
    /** Reconfere o PR aberto e conclui a sincronização. */
    z.object({ action: z.literal("finish") }),
    z.object({ action: z.literal("cancel") }),
])
export type SyncActionInput = z.infer<typeof syncActionSchema>

const projects = z.array(projectId).min(1, "Escolha ao menos um repositório").max(20)

export const publishActionSchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("review"), projectIds: projects }),
    z.object({
        action: z.literal("publish"),
        projectIds: projects,
        token,
        /** Aceite dos serviços iguais aos da produção. */
        acceptShared: z.boolean().default(false),
    }),
])
export type PublishActionInput = z.infer<typeof publishActionSchema>

export const stopEnvironmentSchema = z.object({
    removeVolumes: z.boolean().default(false),
    /** `revision` do ambiente que a pessoa viu: outra versão ou tentativa pede nova confirmação. */
    revision: z.string().min(1).max(200),
})
export type StopEnvironmentInput = z.infer<typeof stopEnvironmentSchema>

export const ENVIRONMENT_VARIABLES_MAX = 200

export const environmentVariablesSchema = z
    .object({
        /** Revisão que a tela leu: a gravação é recusada se outra entrou no caminho. */
        revision: z.string().nullable(),
        variables: z
            .array(
                z.object({
                    key: envKey,
                    value: z.string().max(10_000, "Máximo de 10 mil caracteres").refine((value) => !/[\r\n\0]/.test(value), "O valor não pode ter quebra de linha"),
                    /** Mantém o valor salvo. */
                    keep: z.boolean().optional(),
                }),
            )
            .max(ENVIRONMENT_VARIABLES_MAX, `Máximo de ${ENVIRONMENT_VARIABLES_MAX} variáveis`),
        databaseKeys: z.array(envKey).max(20),
        noDatabase: z.boolean(),
        noProduction: z.boolean(),
    })
    .superRefine((input, ctx) => {
        const seen = new Set<string>()
        input.variables.forEach(({ key }, index) => {
            if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["variables", index, "key"], message: "Variável repetida" })
            seen.add(key)
        })
        if (input.noDatabase && input.databaseKeys.length) ctx.addIssue({ code: "custom", path: ["noDatabase"], message: "Desmarque as variáveis do banco ou a opção de que o projeto não usa banco" })
    })
export type EnvironmentVariablesInput = z.infer<typeof environmentVariablesSchema>

export const revealVariableSchema = z.object({ key: envKey })
