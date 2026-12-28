import { dbConnect } from "@/lib/db"
import { loggerFor } from "@/lib/logger"
import { EpicEnvironment } from "@/lib/db/models/EpicBranches"
import { BUSY_ENVIRONMENT } from "../../branches/rules"
import { isolationBlocker } from "../integration/compatibility"
import { branchHead } from "../integration/github"
import { conductAttempt } from "./attempt"
import { activeOperations, lease, publishEnvironmentUpdated } from "./state"
import { conductTeardown } from "./teardown"

/** Rotinas do ambiente de teste do épico (OPE-290). */

const log = loggerFor("epics-branches")

/** Assume as operações cujo processo parou de renovar a reserva (rotina `agentic-queue-pump`). Não espera por elas. */
export async function resumeEnvironments(now = new Date()): Promise<number> {
    if (isolationBlocker()) return 0
    await dbConnect()
    const stale = await EpicEnvironment.find({ status: { $in: [...BUSY_ENVIRONMENT] }, $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }] }).lean()
    let resumed = 0
    for (const env of stale) {
        const id = String(env._id)
        if (activeOperations.has(id)) continue
        const claimed = await EpicEnvironment.updateOne({ _id: env._id, status: env.status, attempt: env.attempt, leaseUntil: env.leaseUntil }, { $set: lease() })
        if (!claimed.matchedCount) continue
        resumed++
        const run = env.status === "stopping" ? conductTeardown(id) : conductAttempt(id, env.attempt ?? "")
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
