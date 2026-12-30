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
    created_at: string
    updated_at: string
}

interface Job {
    name: string
    conclusion: string | null
    completed_at: string | null
}

const PAGE = 100
/** Travas de segurança de uma leitura. O que passar delas fica para a próxima. */
const MAX_PAGES = 50
const JOB_READS = 40
const LIVE_JOB_READS = 100
const OPTION_RUNS = 3
/** O GitHub deixa reexecutar por 30 dias, e a lista segue a criação: uma volta a um deploy antigo está no meio dela. */
const RERUN_MS = 31 * 24 * 60 * 60_000

const isOwn = (run: Run, { repository, branch }: DeploySource) => !run.event.startsWith("pull_request") && run.head_branch === branch && run.head_repository?.full_name.toLowerCase() === repository.toLowerCase()

const stamp = (at: number) => `${new Date(at).toISOString().slice(0, 19)}Z`

interface RunPage {
    runs: Run[]
    /** Criação da execução mais antiga já lida. */
    oldest: number
    /** Não há mais nada depois desta página. */
    end: boolean
}

/** Execuções da mais nova para a mais antiga. Cada página começa onde a anterior parou: uma execução nova no meio da leitura não desloca as outras. */
async function* runPages(source: DeploySource, { commit = null, from = null, to = null, known = [] }: { commit?: string | null; from?: number | null; to?: number | null; known?: readonly number[] }, signal?: AbortSignal): AsyncGenerator<RunPage> {
    const seen = new Set<number>(known)
    let before = to
    let page = 1
    for (let read = 0; read < MAX_PAGES; read++) {
        const created = from !== null && before !== null ? `${stamp(from)}..${stamp(before)}` : from !== null ? `>=${stamp(from)}` : before !== null ? `<=${stamp(before)}` : null
        const params = new URLSearchParams({ branch: source.branch, per_page: String(PAGE), ...(page > 1 ? { page: String(page) } : {}), ...(commit ? { head_sha: commit } : {}), ...(created ? { created } : {}) })
        const { workflow_runs: found } = await githubGetWithPublicFallback<{ workflow_runs: Run[] }>(`/repos/${source.repository}/actions/workflows/${encodeURIComponent(source.workflow)}/runs?${params}`, { signal })
        const fresh = found.filter(({ id }) => !seen.has(id))
        for (const { id } of fresh) seen.add(id)
        const oldest = Math.min(before ?? Infinity, ...found.map((run) => Date.parse(run.created_at)))
        // Uma página inteira criada no mesmo segundo: o intervalo não encolhe, então segue pela numeração.
        page = oldest === before ? page + 1 : 1
        before = oldest
        const end = found.length < PAGE
        yield { runs: fresh.filter((run) => isOwn(run, source) && (!commit || run.head_sha === commit)), oldest: before, end }
        if (end) return
    }
}

/** Jobs de todas as tentativas: reexecutar um deploy antigo é uma volta a ele. */
async function jobsOf(repository: string, run: number, signal?: AbortSignal): Promise<Job[]> {
    const jobs: Job[] = []
    for (let page = 1; page <= MAX_PAGES; page++) {
        const { jobs: found } = await githubGetWithPublicFallback<{ jobs: Job[] }>(`/repos/${repository}/actions/runs/${run}/jobs?filter=all&per_page=${PAGE}&page=${page}`, { signal })
        jobs.push(...found)
        if (found.length < PAGE) break
    }
    return jobs
}

const provenIn = (run: Run, jobs: readonly Job[], { job }: DeploySource): ProvenDeploy[] =>
    jobs.flatMap(({ name, conclusion, completed_at: at }) => (name === job && conclusion === "success" && at ? [{ commit: run.head_sha, finishedAt: new Date(at) }] : []))

export interface DeployScan {
    deploys: ProvenDeploy[]
    /** Execuções lidas. */
    runs: number
    /** Havia jobs concluídos com sucesso e nenhum tinha o nome escolhido. */
    jobMissing: boolean
    /** Onde continuar; `null` = conferiu tudo. */
    next: ScanCursor | null
}

/** Ponto de uma varredura: já foi lido o que foi criado depois de `before` e, naquele segundo, as execuções de `seen`. */
export interface ScanCursor {
    before: Date
    seen: number[]
}

/** Execuções que mudaram pouco antes da última leitura são relidas: a lista do GitHub pode chegar atrasada. */
export const REREAD_MS = 10 * 60_000

/** Deploys das execuções que mudaram desde `since`, das criadas por último para as mais antigas. O que não couber continua em `next`. */
export async function readDeploys(source: DeploySource, since: Date, cursor: ScanCursor | null, signal?: AbortSignal): Promise<DeployScan> {
    const deploys: ProvenDeploy[] = []
    let [named, succeeded, reads] = [false, false, 0]
    let next: ScanCursor | null = cursor
    /** Avança o ponto. As execuções do mesmo segundo se acumulam. */
    const advance = (before: number, ids: readonly number[]) => {
        next = { before: new Date(before), seen: next && Number(next.before) === before ? [...new Set([...next.seen, ...ids])] : [...ids] }
    }
    const scan = (pending: ScanCursor | null): DeployScan => ({ deploys, runs: reads, jobMissing: succeeded && !named, next: pending })
    for await (const { runs, oldest, end } of runPages(source, { from: Number(since) - RERUN_MS, to: cursor && Number(new Date(cursor.before)), known: cursor?.seen }, signal)) {
        for (const run of [...runs].sort((a, b) => b.created_at.localeCompare(a.created_at))) {
            if (new Date(run.updated_at) >= since) {
                if (reads >= JOB_READS) return scan(next)
                const jobs = await jobsOf(source.repository, run.id, signal)
                reads += 1
                named ||= jobs.some(({ name }) => name === source.job)
                succeeded ||= jobs.some(({ conclusion }) => conclusion === "success")
                deploys.push(...provenIn(run, jobs, source))
            }
            advance(Date.parse(run.created_at), [run.id])
        }
        if (end) return scan(null)
        advance(oldest, [])
    }
    return scan(next)
}

/** O deploy concluído mais recente até `until`: a versão que estava no ar naquele momento. */
export async function readLiveDeploy(source: DeploySource, until: Date, signal?: AbortSignal): Promise<ProvenDeploy | null> {
    let live: ProvenDeploy | null = null
    let reads = 0
    for await (const { runs, oldest } of runPages(source, { to: Number(until) }, signal)) {
        for (const run of [...runs].sort((a, b) => b.updated_at.localeCompare(a.updated_at))) {
            // As execuções seguintes pararam de mudar antes deste deploy.
            if (live && live.finishedAt >= new Date(run.updated_at)) break
            if (reads++ >= LIVE_JOB_READS) return live
            for (const deploy of provenIn(run, await jobsOf(source.repository, run.id, signal), source)) if (deploy.finishedAt <= until && (!live || deploy.finishedAt > live.finishedAt)) live = deploy
        }
        // Nem reexecutada, uma execução mais antiga que estas teria terminado depois.
        if (live && oldest + RERUN_MS < Number(live.finishedAt)) break
    }
    return live
}

export async function readDeploysOf(source: DeploySource, commit: string, signal?: AbortSignal): Promise<ProvenDeploy[]> {
    const deploys: ProvenDeploy[] = []
    for await (const { runs } of runPages(source, { commit }, signal)) deploys.push(...(await Promise.all(runs.map(async (run) => provenIn(run, await jobsOf(source.repository, run.id, signal), source)))).flat())
    return deploys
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
