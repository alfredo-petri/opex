import { GithubError, githubGetWithPublicFallback } from "@/features/github/client"
import { DomainError } from "@/lib/api/route"
import type { DeployOptionsDto } from "../types"

/**
 * Deploys feitos pelo GitHub Actions (OPE-294). Prova de deploy = o job escolhido terminou com sucesso numa execução do próprio
 * repositório, na branch escolhida. Execuções de pull request e de forks não valem: um fork pode ter uma branch com o mesmo nome.
 */

export interface DeploySource {
    repository: string
    /** Nome do arquivo em `.github/workflows`. */
    workflow: string
    job: string
    branch: string
}

export interface ProvenDeploy {
    commit: string
    finishedAt: Date
}

interface Run {
    id: number
    event: string
    head_sha: string
    head_branch: string | null
    head_repository: { full_name: string } | null
    updated_at: string
}

interface Job {
    name: string
    conclusion: string | null
    completed_at: string | null
}

const RUNS = 30
const OPTION_RUNS = 3

const isOwn = (run: Run, { repository, branch }: DeploySource) => !run.event.startsWith("pull_request") && run.head_branch === branch && run.head_repository?.full_name.toLowerCase() === repository.toLowerCase()

async function runsOf(source: DeploySource, commit: string | null, signal?: AbortSignal): Promise<Run[]> {
    const params = new URLSearchParams({ branch: source.branch, per_page: String(RUNS), ...(commit ? { head_sha: commit } : {}) })
    const { workflow_runs: runs } = await githubGetWithPublicFallback<{ workflow_runs: Run[] }>(`/repos/${source.repository}/actions/workflows/${encodeURIComponent(source.workflow)}/runs?${params}`, { signal })
    return runs.filter((run) => isOwn(run, source) && (!commit || run.head_sha === commit)).sort((a, b) => b.updated_at.localeCompare(a.updated_at))
}

/** Jobs de todas as tentativas: reexecutar um deploy antigo é uma volta a ele. */
const jobsOf = async (repository: string, run: number, signal?: AbortSignal) => (await githubGetWithPublicFallback<{ jobs: Job[] }>(`/repos/${repository}/actions/runs/${run}/jobs?filter=all&per_page=100`, { signal })).jobs

const provenIn = (run: Run, jobs: readonly Job[], { job }: DeploySource): ProvenDeploy[] =>
    jobs.flatMap(({ name, conclusion, completed_at: at }) => (name === job && conclusion === "success" && at ? [{ commit: run.head_sha, finishedAt: new Date(at) }] : []))

export interface DeployScan {
    deploys: ProvenDeploy[]
    /** Execuções lidas. */
    runs: number
    /** Havia jobs concluídos com sucesso e nenhum tinha o nome escolhido. */
    jobMissing: boolean
}

/** Deploys das execuções que mudaram desde `since`. */
export async function readDeploys(source: DeploySource, since: Date, signal?: AbortSignal): Promise<DeployScan> {
    const deploys: ProvenDeploy[] = []
    let [named, succeeded, read] = [false, false, 0]
    for (const run of await runsOf(source, null, signal)) {
        if (new Date(run.updated_at) < since) break
        const jobs = await jobsOf(source.repository, run.id, signal)
        read += 1
        named ||= jobs.some(({ name }) => name === source.job)
        succeeded ||= jobs.some(({ conclusion }) => conclusion === "success")
        deploys.push(...provenIn(run, jobs, source))
    }
    return { deploys, runs: read, jobMissing: succeeded && !named }
}

/** O deploy concluído mais recente até `until`: a versão que estava no ar naquele momento. */
export async function readLiveDeploy(source: DeploySource, until: Date, signal?: AbortSignal): Promise<ProvenDeploy | null> {
    let live: ProvenDeploy | null = null
    for (const run of await runsOf(source, null, signal)) {
        // As execuções seguintes pararam de mudar antes deste deploy.
        if (live && live.finishedAt >= new Date(run.updated_at)) break
        for (const deploy of provenIn(run, await jobsOf(source.repository, run.id, signal), source)) if (deploy.finishedAt <= until && (!live || deploy.finishedAt > live.finishedAt)) live = deploy
    }
    return live
}

export async function readDeploysOf(source: DeploySource, commit: string, signal?: AbortSignal): Promise<ProvenDeploy[]> {
    const runs = await runsOf(source, commit, signal)
    return (await Promise.all(runs.map(async (run) => provenIn(run, await jobsOf(source.repository, run.id, signal), source)))).flat()
}

export const isMissingWorkflow = (error: unknown) => error instanceof GithubError && error.code === "NOT_FOUND"

/** Workflows e branches do repositório e, com um workflow escolhido, os jobs das últimas execuções dele. */
export async function listDeployOptions(repository: string, workflow: string | null): Promise<DeployOptionsDto> {
    const get = <T>(path: string) => githubGetWithPublicFallback<T>(`/repos/${repository}${path}`)
    try {
        const [{ workflows }, branches, { default_branch: defaultBranch }, runs] = await Promise.all([
            get<{ workflows: { name: string; path: string; state: string }[] }>("/actions/workflows?per_page=100"),
            get<{ name: string }[]>("/branches?per_page=100"),
            get<{ default_branch: string }>(""),
            workflow ? get<{ workflow_runs: Run[] }>(`/actions/workflows/${encodeURIComponent(workflow)}/runs?status=completed&per_page=${OPTION_RUNS}`).catch((error: unknown) => (isMissingWorkflow(error) ? { workflow_runs: [] } : Promise.reject(error))) : { workflow_runs: [] },
        ])
        const jobs = (await Promise.all(runs.workflow_runs.map(({ id }) => jobsOf(repository, id)))).flat()
        return {
            workflows: workflows.filter(({ state, path }) => state === "active" && path.startsWith(".github/workflows/")).map(({ name, path }) => ({ file: path.slice(path.lastIndexOf("/") + 1), name })),
            branches: [...new Set([defaultBranch, ...branches.map(({ name }) => name)])],
            jobs: [...new Set(jobs.map(({ name }) => name))].sort((a, b) => a.localeCompare(b, "pt-BR")),
            defaultBranch,
        }
    } catch (error) {
        if (!(error instanceof GithubError)) throw error
        throw new DomainError(503, error.message, "SOURCE_UNAVAILABLE")
    }
}
