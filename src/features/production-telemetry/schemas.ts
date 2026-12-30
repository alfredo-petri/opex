import { z } from "zod"

/** Corpo de gerar ou revogar a credencial: a revisão que a pessoa viu. */
export const credentialChangeSchema = z.strictObject({ revision: z.number().int().min(0) })

export const releaseIdSchema = z.string().regex(/^[\w.-]{1,60}$/, "Versão inválida")
