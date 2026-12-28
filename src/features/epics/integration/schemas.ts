import { z } from "zod"
import { INTEGRATION_CONFIRMATIONS } from "./constants"
import { branchNameIssue } from "./rules"

/** Contratos da branch de integração: os mesmos na tela, na API e nas ferramentas dos agentes. */

export const integrationBranchSchema = z
    .string()
    .trim()
    .superRefine((value, ctx) => {
        const issue = branchNameIssue(value)
        if (issue) ctx.addIssue({ code: "custom", message: issue })
    })

export const integrationChoiceSchema = z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("inherit") }),
    z.object({ mode: z.literal("existing"), branch: integrationBranchSchema }),
    z.object({ mode: z.literal("create"), branch: integrationBranchSchema }),
])
export type IntegrationChoice = z.infer<typeof integrationChoiceSchema>

const requestShape = {
    choice: integrationChoiceSchema,
    /** Configuração que a pessoa viu (`null` = herdava da central); se mudou, o pedido é recusado. */
    current: z.string().max(64).nullable(),
}

export const previewIntegrationSchema = z.object(requestShape)
export type PreviewIntegrationInput = z.infer<typeof previewIntegrationSchema>

export const configureIntegrationSchema = z.object({
    ...requestShape,
    /** Avisos da prévia que a pessoa aceitou. */
    confirmations: z.array(z.enum(INTEGRATION_CONFIRMATIONS)).default([]),
    /** `token` da prévia que a pessoa viu; diferente do estado atual, a gravação é recusada. */
    preview: z.string().max(64).optional(),
})
export type ConfigureIntegrationInput = z.infer<typeof configureIntegrationSchema>

/** `POST …/integrations/[projectId]`: consultas que não mudam a configuração. */
export const integrationActionSchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("preview"), ...requestShape }),
    z.object({ action: z.literal("check") }),
    z.object({ action: z.literal("branches"), search: z.string().trim().max(120).default("") }),
])
