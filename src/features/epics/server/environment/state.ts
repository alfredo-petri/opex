import { randomUUID } from "node:crypto"
import { INSTANCE_ID } from "@/lib/instance"
import { publishAppEvent } from "@/lib/pusher/channels"
import { EpicEnvironment, type IEpicEnvironment } from "@/lib/db/models/EpicBranches"
import { previewBackupRoot } from "@/features/agentic/preview-backup"
import type { CentralConfig } from "@/features/agentic/schemas"
import type { HostRunner } from "@/features/local-docker/server/shell"
import { EPIC_ENVIRONMENT_UPDATED_EVENT } from "../../branches/rules"

/** Condução das operações do ambiente de teste (OPE-290): quem conduz, até quando e o que está vivo neste processo. */

/** Sem renovação por este tempo, o processo que conduzia morreu e outro retoma. */
export const LEASE_MS = 60_000

/** Posse nova: a de quem conduzia antes deixa de valer, no mesmo processo ou em outro. */
export const newHolder = () => `${INSTANCE_ID}:${randomUUID()}`
export const lease = (holder: string) => ({ holder, leaseUntil: new Date(Date.now() + LEASE_MS) })
export const NO_LEASE = { holder: null, leaseUntil: null } as const

export interface ActiveOperation {
    controller: AbortController
    done: Promise<void>
}

const globalActive = globalThis as unknown as { __epicEnvironments?: Map<string, ActiveOperation> }
/** Operações vivas neste processo, por ambiente (sobrevive ao recarregamento de módulos do `next dev`). */
export const activeOperations: Map<string, ActiveOperation> = (globalActive.__epicEnvironments ??= new Map())

/** A operação deixou de ser de quem a conduzia (encerrada ou retomada por outro): nada mais é gravado nem enviado por ela. */
export class LostOperation extends Error {}

export interface Ownership {
    holder: string
    /** Abortado quando a posse acaba. */
    signal: AbortSignal
    /** Confirma a posse no banco e a renova; sem ela, lança `LostOperation`. `maxAgeMs` aceita uma confirmação recente. */
    confirm: (maxAgeMs?: number) => Promise<void>
}

/** Executor que confere a posse antes de cada comando: um processo que voltou de uma pausa não mexe no servidor. */
export const ownedHost =
    (run: HostRunner, own: Ownership, maxAgeMs = 0): HostRunner =>
    async (command, timeoutMs, options) => {
        await own.confirm(maxAgeMs)
        return run(command, timeoutMs, options)
    }

function ownership(id: string, holder: string, controller: AbortController): { own: Ownership; renew: () => void } {
    const { signal } = controller
    let confirmedAt = Date.now()
    const confirm = async (maxAgeMs = 0) => {
        if (signal.aborted) throw new LostOperation()
        const now = Date.now()
        if (now - confirmedAt < maxAgeMs) return
        const saved = await EpicEnvironment.updateOne({ _id: id, holder }, { $set: lease(holder) })
        if (!saved.matchedCount) controller.abort()
        if (signal.aborted) throw new LostOperation()
        confirmedAt = now
    }
    // Sem o banco por mais tempo que a reserva, outro processo já pode ter assumido.
    const renew = () => void confirm().catch(() => void (Date.now() - confirmedAt >= LEASE_MS && controller.abort()))
    return { own: { holder, signal, confirm }, renew }
}

/** Conduz uma operação renovando a posse dela; a anterior do mesmo ambiente termina antes. */
export function conduct(id: string, holder: string, run: (own: Ownership) => Promise<void>): Promise<void> {
    const previous = activeOperations.get(id)
    const controller = new AbortController()
    const { own, renew } = ownership(id, holder, controller)
    const done = (async () => {
        const timer = setInterval(renew, LEASE_MS / 3)
        timer.unref?.()
        try {
            await previous?.done
            await run(own)
        } finally {
            clearInterval(timer)
            if (activeOperations.get(id)?.controller === controller) activeOperations.delete(id)
        }
    })()
    // Quem espera a anterior não pode herdar a falha dela.
    activeOperations.set(id, { controller, done: done.catch(() => undefined) })
    return done
}

export const publishEnvironmentUpdated = (env: Pick<IEpicEnvironment, "_id" | "epicId" | "status">) => publishAppEvent(EPIC_ENVIRONMENT_UPDATED_EVENT, { epicId: env.epicId, environmentId: String(env._id), status: env.status })

export const buildJobId = (attempt: string) => `epic-env-${attempt}`

/** Pasta do estado do script da prévia: a mesma em todas as versões do ambiente. */
export const remoteStateDir = (config: CentralConfig, composeProject: string) => `${previewBackupRoot(config)}/${composeProject}`
