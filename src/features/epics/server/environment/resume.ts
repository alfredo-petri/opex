import { randomUUID } from "node:crypto"
import { dbConnect } from "@/lib/db"
import { loggerFor } from "@/lib/logger"
import { EpicEnvironment } from "@/lib/db/models/EpicBranches"
import { BUSY_ENVIRONMENT } from "../../branches/rules"
import { isolationBlocker } from "../integration/compatibility"
import { branchHead } from "../integration/github"
import { reconcilePublications } from "../../telemetry/server/credential"
import { conductAttempt } from "./attempt"
import { activeOperations, lease, newHolder, publishEnvironmentUpdated } from "./state"
import { conductTeardown } from "./teardown"

/** Rotinas do ambiente de teste do épico (OPE-290). */

const log = loggerFor({ module: "epics-branches" })

/** Assume as operações cujo processo parou de renovar a reserva (rotina `agentic-queue-pump`). Não espera por elas. */
export async function resumeEnvironments(now = new Date()): Promise<number> {
    if (isolationBlocker()) return 0
    await dbConnect()
    await reconcilePublications().catch((error: unknown) => log.warn({ reason: error instanceof Error ? error.name : "unknown" }, "[epics] Marcação das publicações de teste falhou"))
    const stale = await EpicEnvironment.find({ status: { $in: [...BUSY_ENVIRONMENT] }, $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }] }).lean()
    let resumed = 0
    for (const env of stale) {
        const id = String(env._id)
        if (activeOperations.has(id)) continue
        const holder = newHolder()
        // Sem build enviado, recomeça com tentativa e pasta próprias: um comando atrasado de quem conduzia não alcança a nova.
        const restart = env.status !== "stopping" && !env.buildSent
        const attempt = restart ? randomUUID() : (env.attempt ?? "")
        const claimed = await EpicEnvironment.updateOne({ _id: env._id, status: env.status, attempt: env.attempt, holder: env.holder, leaseUntil: env.leaseUntil }, { $set: { ...lease(holder), ...(restart ? { attempt, candidatePath: null, retiredPaths: [...env.retiredPaths, ...(env.candidatePath ? [env.candidatePath] : [])] } : {}) } })
        if (!claimed.matchedCount) continue
        resumed++
        const run = env.status === "stopping" ? conductTeardown(id, holder) : conductAttempt(id, attempt, holder)
        void run.catch((error: unknown) => log.warn({ reason: error instanceof Error ? error.name : "unknown", environmentId: id }, "[epics] Operação retomada do ambiente de teste falhou"))
    }
    return resumed
}

/** Vê se a branch avançou depois da versão no ar (rotina `epics-sync`). A versão publicada não muda. */
export async function refreshEnvironmentHeads(): Promise<number> {
    const live = await EpicEnvironment.find({ status: "running", published: { $ne: null } }).lean()
    let outdated = 0
    for (const env of live) {
        const { branch, sha } = env.published!
        const head = await branchHead(env.repo, branch).catch(() => null)
        if (!head) continue
        if (head !== sha) outdated++
        if (head === env.latestSha) continue
        await EpicEnvironment.updateOne({ _id: env._id, "published.sha": sha }, { $set: { latestSha: head, latestAt: new Date() } })
        await publishEnvironmentUpdated(env)
    }
    return outdated
}
