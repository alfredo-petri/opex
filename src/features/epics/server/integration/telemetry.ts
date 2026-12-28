import { GithubError } from "@/features/github/client"

/** O erro na forma que a telemetria classifica (status ou código de rede), sem a mensagem nem o repositório. */
export function measurable(error: unknown): unknown {
    if (!(error instanceof GithubError)) return error
    const status = error.code === "RATE_LIMITED" ? 429 : error.code === "NOT_CONFIGURED" ? 401 : error.status
    return status ? { status } : { code: "ERR_NETWORK" }
}

/** Referência que não serve mais: a branch sumiu ou perdeu o commit. */
export const INVALID_REFERENCE = { missing: { status: 404 }, rewritten: { status: 409 } } as const
