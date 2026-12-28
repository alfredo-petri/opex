import { z } from "zod"
import { PROMOTION_ACCEPTANCES } from "./constants"

const sha = z.string().regex(/^[A-Za-z0-9]{4,64}$/, "Commit inválido")

/** O que o diálogo mostrou: o servidor relê o GitHub e recusa a ação se algo mudou. */
const shown = { prNumber: z.number().int().positive(), headSha: sha }

const children = z.array(z.string()).max(200)

export const openPromotionSchema = z.object({ branch: z.string().min(1), target: z.string().min(1), baseSha: sha, headSha: sha, children })
export const reopenPromotionSchema = openPromotionSchema.extend({ prNumber: shown.prNumber })
/** Com `prNumber`, reabre aquele PR; sem ele, abre ou reutiliza. */
export type OpenPromotionInput = z.infer<typeof openPromotionSchema> & { prNumber?: number }

export const approvePromotionSchema = z.object({ ...shown, target: z.string().min(1), children })
export type ApprovePromotionInput = z.infer<typeof approvePromotionSchema>

export const mergePromotionSchema = z.object({ ...shown, target: z.string().min(1), baseSha: sha, accepted: z.array(z.enum(PROMOTION_ACCEPTANCES)).max(PROMOTION_ACCEPTANCES.length).default([]) })
export type MergePromotionInput = z.infer<typeof mergePromotionSchema>

export const cleanupPromotionSchema = z.object({ branch: z.string().min(1) })
export type CleanupPromotionInput = z.infer<typeof cleanupPromotionSchema>

export const promotionActionSchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("check") }),
    openPromotionSchema.extend({ action: z.literal("open") }),
    reopenPromotionSchema.extend({ action: z.literal("reopen") }),
    approvePromotionSchema.extend({ action: z.literal("approve") }),
    mergePromotionSchema.extend({ action: z.literal("merge") }),
    cleanupPromotionSchema.extend({ action: z.literal("cleanup") }),
])
export type PromotionActionInput = z.input<typeof promotionActionSchema>
export type PromotionAction = PromotionActionInput["action"]
