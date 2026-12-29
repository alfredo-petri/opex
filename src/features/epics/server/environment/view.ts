import { DomainError } from "@/lib/api/route"
import { dbConnect } from "@/lib/db"
import { EpicBranchSync, EpicEnvironment, type IEpicEnvironment, type IEpicEnvironmentVersion } from "@/lib/db/models/EpicBranches"
import { Project } from "@/lib/db/models/Project"
import { BRANCHES_ERROR, ENVIRONMENT_STATUS_LABELS, environmentRevision, environmentUrl, isEnvironmentBusy, isOutdated } from "../../branches/rules"
import type { EnvironmentVersionDto, EpicBranchesDto, EpicEnvironmentDto } from "../../branches/types"
import { toSyncDto } from "../branches/sync"
import { isolationBlocker } from "../integration/compatibility"
import { getEpicIntegrations } from "../integration/service"
import { toVariablesDto } from "./variables"

/** Leitura da sincronização e do ambiente de teste do épico (OPE-290). Só o banco: abrir o painel não consulta o GitHub. */

const toVersion = ({ publicationId, sha, branch, deliveries, pending, at }: IEpicEnvironmentVersion): EnvironmentVersionDto => ({ publicationId, sha, branch, deliveries, pending, at: new Date(at).toISOString() })

export const toEnvironmentDto = (env: IEpicEnvironment): EpicEnvironmentDto => ({
    id: String(env._id),
    revision: environmentRevision(env),
    status: env.status,
    step: isEnvironmentBusy(env.status) ? ENVIRONMENT_STATUS_LABELS[env.status] : null,
    published: env.published && !env.offline ? toVersion(env.published) : null,
    target: env.target ? toVersion(env.target) : null,
    offline: env.offline,
    outdated: !env.offline && isOutdated(env),
    latestSha: env.latestSha,
    url: env.published && !env.offline ? environmentUrl(env) : null,
    port: env.port,
    method: env.method,
    warnings: env.warnings,
    message: env.message,
    telemetry: !env.offline && Boolean(env.published?.telemetry),
    updatedAt: new Date(env.updatedAt).toISOString(),
})

/** Dono dos builds deste ambiente em `agentic_builds`. */
export async function environmentIdOf(epicId: string, projectId: string): Promise<string> {
    await dbConnect()
    const env = await EpicEnvironment.findOne({ epicId, projectId }).select({ _id: 1 }).lean()
    if (!env) throw new DomainError(404, "O ambiente de teste ainda não foi publicado", BRANCHES_ERROR.notFound)
    return String(env._id)
}

export async function getEpicBranches(epicId: string): Promise<EpicBranchesDto> {
    await dbConnect()
    const [{ editable, repos }, environments, syncs] = await Promise.all([getEpicIntegrations(epicId), EpicEnvironment.find({ epicId }).lean(), EpicBranchSync.find({ epicId }).sort({ startedAt: -1 }).limit(100).lean()])
    // Um repositório que saiu do épico continua na lista enquanto tiver ambiente a encerrar.
    const orphans = environments.filter((env) => env.port !== null && !repos.some((repo) => repo.projectId === env.projectId))
    const names = new Map(orphans.length ? (await Project.find({ _id: { $in: orphans.map((env) => env.projectId) } }).select({ name: 1 }).lean()).map((project) => [String(project._id), project.name]) : [])
    const rows = [
        ...repos.map(({ projectId, projectName, repo, integration, central }) => {
            const active = integration?.state === "active" ? integration : null
            return { projectId, projectName, repo, branch: active?.branch ?? null, finalBranch: central?.target ?? null, excluded: active ? null : central ? "Sem branch própria do épico: não entra no ambiente de teste." : "O projeto não tem central de desenvolvimento." }
        }),
        ...orphans.map((env) => ({ projectId: env.projectId, projectName: names.get(env.projectId) ?? env.repo, repo: env.repo, branch: null, finalBranch: null, excluded: "O repositório saiu do épico: encerre o ambiente." })),
    ]
    return {
        epicId,
        editable,
        blocked: isolationBlocker(),
        repos: rows.map((row) => {
            const env = environments.find((item) => item.projectId === row.projectId) ?? null
            const sync = syncs.find((item) => item.projectId === row.projectId) ?? null
            return { ...row, sync: sync ? toSyncDto(sync) : null, environment: env && env.status !== "idle" ? toEnvironmentDto(env) : null, variables: toVariablesDto(env) }
        }),
    }
}
