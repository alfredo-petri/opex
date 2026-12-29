import { randomUUID } from "node:crypto"
import { runAfterResponse } from "@/lib/after-response"
import { DomainError } from "@/lib/api/route"
import { AcaoAuditoria, recordAudit } from "@/lib/db"
import { EpicEnvironment, type IEpicEnvironment, type IEpicEnvironmentVersion } from "@/lib/db/models/EpicBranches"
import { EPIC_AUDIT_ENTITY } from "../../constants"
import { BRANCHES_ERROR } from "../../branches/rules"
import { assertIsolationSupported } from "../integration/compatibility"
import { conductAttempt } from "./attempt"
import { hostContext } from "./host"
import { reviewEnvironments, type ReviewedRepo } from "./review"
import { lease, newHolder, publishEnvironmentUpdated } from "./state"
import { ensureEnvironment } from "./variables"

/** Publicação do ambiente de teste do épico (OPE-290): confere a revisão, fixa os commits e entrega a condução. */

const busy = (repo: string) => new DomainError(409, `Outra operação começou no ambiente de ${repo}. Confira de novo.`, BRANCHES_ERROR.busy)

/** O que a reserva muda, para desfazê-la se outro repositório da mesma publicação não puder começar. */
const RESERVED = ["status", "attempt", "target", "method", "message", "warnings", "holder", "leaseUntil", "buildSent", "telemetry"] as const

type ReadyRepo = ReviewedRepo & { sha: string; branch: string }
/** Sem impedimento, a ponta da branch foi lida. */
const isReady = (repo: ReviewedRepo): repo is ReadyRepo => repo.sha !== null && repo.branch !== null

interface Reserved {
    env: IEpicEnvironment
    attempt: string
    holder: string
}

async function reserve(repo: ReadyRepo, epicId: string, publicationId: string, at: Date, actorId: string, telemetry: boolean): Promise<Reserved> {
    const [env, { config }] = [await ensureEnvironment(epicId, repo.projectId, repo.repo), await hostContext(repo.projectId)]
    const [attempt, holder] = [randomUUID(), newHolder()]
    const target: IEpicEnvironmentVersion = { publicationId, sha: repo.sha, branch: repo.branch, deliveries: repo.deliveries, pending: repo.pending, by: actorId, at }
    const seen = { _id: env._id, status: repo.env?.status ?? "idle", attempt: repo.env?.attempt ?? null, variablesRevision: repo.env?.variablesRevision ?? null }
    const saved = await EpicEnvironment.updateOne(seen, { $set: { status: "queued", repo: repo.repo, attempt, target, method: config.environment.previewMethod, message: null, warnings: repo.sharedVariables, buildSent: false, telemetry, ...lease(holder) } })
    if (!saved.matchedCount) throw busy(repo.repo)
    return { env, attempt, holder }
}

export async function publishEnvironments(epicId: string, input: { projectIds: readonly string[]; token: string; acceptShared: boolean; telemetry?: readonly string[] }, actorId: string): Promise<{ publicationId: string }> {
    assertIsolationSupported()
    const review = await reviewEnvironments(epicId, input.projectIds)
    if (review.token !== input.token) throw new DomainError(409, "O que a revisão mostrou mudou (commits, variáveis, versão no ar ou avisos). Confira de novo antes de publicar.", BRANCHES_ERROR.changed)
    if (!review.repos.length) throw new DomainError(409, "Nenhum dos repositórios escolhidos tem branch própria do épico", BRANCHES_ERROR.blocked)
    const blocked = review.repos.filter((repo) => repo.blockers.length)
    if (blocked.length) throw new DomainError(409, blocked.map((repo) => `${repo.projectName}: ${repo.blockers.join(" ")}`).join(" "), BRANCHES_ERROR.blocked)
    if (!input.acceptShared && review.repos.some((repo) => repo.sharedVariables.length)) throw new DomainError(409, "Há serviços iguais aos da produção. Confirme que o ambiente de teste pode usá-los.", BRANCHES_ERROR.confirm)
    const receiving = new Set(input.telemetry)
    const refused = review.repos.filter((repo) => receiving.has(repo.projectId) && repo.telemetry.blocked)
    if (refused.length) throw new DomainError(409, refused.map((repo) => `${repo.projectName}: ${repo.telemetry.blocked}`).join(" "), BRANCHES_ERROR.blocked)

    const ready = review.repos.filter(isReady)
    const publicationId = randomUUID()
    const at = new Date()
    const reserved: Reserved[] = []
    try {
        for (const repo of ready) reserved.push(await reserve(repo, epicId, publicationId, at, actorId, receiving.has(repo.projectId)))
    } catch (error) {
        for (const { env, attempt, holder } of reserved) await EpicEnvironment.updateOne({ _id: env._id, attempt, holder }, { $set: Object.fromEntries(RESERVED.map((field) => [field, env[field]])) })
        throw error
    }
    await recordAudit({
        userId: actorId,
        entidade: EPIC_AUDIT_ENTITY,
        entidadeId: epicId,
        acao: AcaoAuditoria.ATUALIZAR,
        antes: { ambienteTeste: review.repos.map((repo) => ({ repositorio: repo.repo, commit: repo.current?.sha.slice(0, 7) ?? null })) },
        depois: { ambienteTeste: ready.map((repo) => ({ repositorio: repo.repo, branch: repo.branch, commit: repo.sha.slice(0, 7), entregas: repo.deliveries.map((item) => item.code), servicosDaProducao: repo.sharedVariables, recebeTelemetria: receiving.has(repo.projectId) })) },
    })
    for (const { env, attempt, holder } of reserved) {
        await publishEnvironmentUpdated({ ...env, status: "queued" })
        runAfterResponse("epic-environment-publish", () => conductAttempt(String(env._id), attempt, holder))
    }
    return { publicationId }
}
