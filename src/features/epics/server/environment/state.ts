import { INSTANCE_ID } from "@/lib/instance"
import { publishAppEvent } from "@/lib/pusher/channels"
import { EpicEnvironment, type IEpicEnvironment } from "@/lib/db/models/EpicBranches"
import { previewBackupRoot } from "@/features/agentic/preview-backup"
import type { CentralConfig } from "@/features/agentic/schemas"
import { EPIC_ENVIRONMENT_UPDATED_EVENT } from "../../branches/rules"

/** Condução das operações do ambiente de teste (OPE-290): quem conduz, até quando e o que está vivo neste processo. */

/** Sem renovação por este tempo, o processo que conduzia morreu e outro retoma. */
export const LEASE_MS = 60_000

export const lease = () => ({ holder: INSTANCE_ID, leaseUntil: new Date(Date.now() + LEASE_MS) })
export const NO_LEASE = { holder: null, leaseUntil: null } as const

export interface ActiveOperation {
    controller: AbortController
    done: Promise<void>
}

const globalActive = globalThis as unknown as { __epicEnvironments?: Map<string, ActiveOperation> }
/** Operações vivas neste processo, por ambiente (sobrevive ao recarregamento de módulos do `next dev`). */
export const activeOperations: Map<string, ActiveOperation> = (globalActive.__epicEnvironments ??= new Map())

/** Conduz uma operação renovando a reserva dela; a anterior do mesmo ambiente termina antes. */
export function conduct(id: string, run: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const previous = activeOperations.get(id)
    const controller = new AbortController()
    const done = (async () => {
        const renew = setInterval(() => void EpicEnvironment.updateOne({ _id: id, holder: INSTANCE_ID }, { $set: { leaseUntil: new Date(Date.now() + LEASE_MS) } }).catch(() => undefined), LEASE_MS / 3)
        renew.unref?.()
        try {
            await previous?.done
            await run(controller.signal)
        } finally {
            clearInterval(renew)
            if (activeOperations.get(id)?.controller === controller) activeOperations.delete(id)
        }
    })()
    // Quem espera a anterior não pode herdar a falha dela.
    activeOperations.set(id, { controller, done: done.catch(() => undefined) })
    return done
}

export const publishEnvironmentUpdated = (env: Pick<IEpicEnvironment, "_id" | "epicId" | "status">) => publishAppEvent(EPIC_ENVIRONMENT_UPDATED_EVENT, { epicId: env.epicId, environmentId: String(env._id), status: env.status })

export const buildJobId = (attempt: string) => `epic-env-${attempt}`

/** Pasta do estado do script da prévia, fora do worktree. */
export const remoteStateDir = (config: CentralConfig, worktreePath: string) => `${previewBackupRoot(config)}/${worktreePath.split("/").at(-1)}`
