import { fakeGithub } from './fake-github'

/**
 * Branches, commits e PRs de integração do GitHub simulado (OPE-289), sobre o `fakeGithub` das issues. Cada branch é a
 * lista dos commits dela, do mais antigo ao mais novo. Nunca usa a rede. Use em `vi.mock('@/features/github/client', …)`.
 */
export function fakeRefs() {
  const github = fakeGithub()
  const { GithubError, ...client } = github.clientMock()
  const branches = new Map<string, string[]>()
  const histories = new Map<string, Set<string>>()
  const locked = new Set<string>()
  const merged: { repo: string; number: number; head: string; base: string; sha: string }[] = []
  const runs = new Map<string, unknown[]>()
  const opened = new Map<string, Record<string, unknown>>()
  const calls: { path: string; method: string }[] = []
  let access = true
  let push = true
  let failure: ((path: string, method: string) => { code: string; status: number; message?: string; after?: boolean } | null) | null = null

  const keyOf = (repo: string, branch: string) => `${repo}:${branch}`
  const set = (repo: string, branch: string, commits: string[]) => {
    branches.set(keyOf(repo, branch), commits)
    // O histórico de um commit continua conhecido depois de a branch andar ou sumir.
    commits.forEach((sha, index) => histories.set(sha, new Set([...(histories.get(sha) ?? []), ...commits.slice(0, index + 1)])))
  }
  const missing = () => new GithubError('Not Found', 'NOT_FOUND', 404)

  const refs = {
    github,
    calls,
    writes: () => calls.filter((call) => call.method !== 'GET'),
    reset() {
      github.reset()
      branches.clear()
      histories.clear()
      locked.clear()
      merged.length = 0
      opened.clear()
      runs.clear()
      calls.length = 0
      access = true
      push = true
      failure = null
    },
    set,
    commit: (repo: string, branch: string, ...shas: string[]) => set(repo, branch, [...branches.get(keyOf(repo, branch))!, ...shas]),
    remove: (repo: string, branch: string) => void branches.delete(keyOf(repo, branch)),
    has: (repo: string, branch: string) => branches.has(keyOf(repo, branch)),
    head: (repo: string, branch: string) => branches.get(keyOf(repo, branch))?.at(-1) ?? null,
    protect: (repo: string, branch: string) => void locked.add(keyOf(repo, branch)),
    /** PR da integração mergeado por squash: o commit original não chega à base. */
    squash(repo: string, number: number, head: string, base: string) {
      merged.push({ repo, number, head, base, sha: branches.get(keyOf(repo, head))!.at(-1)! })
      refs.commit(repo, base, `squash${number}`)
    },
    /** PR lido um a um (`/pulls/7`), como a mesa e a varredura fazem. */
    pull: (repo: string, number: number, fields: Record<string, unknown>) => void opened.set(`${repo}#${number}`, { number, ...opened.get(`${repo}#${number}`), ...fields }),
    /** Verificações (CI) de um commit; sem elas, nenhuma. */
    checks: (repo: string, sha: string, list: unknown[]) => void runs.set(`${repo}@${sha}`, list),
    denyAccess: () => void (access = false),
    denyPush: () => void (push = false),
    /** `after: true` = o GitHub fez o pedido, mas a resposta se perdeu. */
    failWhen: (test: typeof failure) => void (failure = test),

    async request(path: string, options: { method?: string; body?: Record<string, unknown> } = {}): Promise<unknown> {
      const method = options.method ?? 'GET'
      const match = /^\/repos\/([^/]+\/[^/?]+)(?:\/(git\/refs|git\/ref\/heads\/|branches|compare\/|pulls|commits\/)([^?]*))?(\?.*)?$/.exec(path)
      // Conversa de um PR aberto por `pull`: vazia.
      const talk = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments/.exec(path)
      if (talk && opened.has(`${talk[1]}#${talk[2]}`)) return []
      if (!match) return github.request(path, options)
      calls.push({ path, method })
      const problem = failure?.(path, method)
      if (problem && !problem.after) throw new GithubError(problem.message ?? 'GitHub indisponível', problem.code, problem.status)
      const [, repo = '', kind, rest = '', query = ''] = match
      if (!access) throw missing()
      if (!kind) return { default_branch: 'main', permissions: { push } }
      if (kind === 'git/refs') {
        const branch = String(options.body!.ref).replace('refs/heads/', '')
        if (branches.has(keyOf(repo, branch))) throw new GithubError('Reference already exists', 'REJECTED', 422)
        const sha = String(options.body!.sha)
        set(repo, branch, [...histories.get(sha)!])
        if (problem) throw new GithubError(problem.message ?? 'Tempo esgotado', problem.code, problem.status)
        return { object: { sha } }
      }
      if (kind === 'git/ref/heads/') {
        const sha = refs.head(repo, decodeURIComponent(rest))
        if (!sha) throw missing()
        return { object: { sha } }
      }
      if (kind === 'compare/') {
        const [sha = '', head = ''] = rest.split('...').map(decodeURIComponent)
        const history = histories.get(branches.get(keyOf(repo, head))?.at(-1) ?? head)
        if (!histories.has(sha) || !history) throw missing()
        return { status: history.has(sha) ? 'ahead' : 'diverged' }
      }
      if (kind === 'commits/') {
        const [sha = '', what] = rest.split('/')
        return what === 'check-runs' ? { check_runs: runs.get(`${repo}@${sha}`) ?? [] } : { statuses: [] }
      }
      if (kind === 'pulls' && rest) {
        const pull = opened.get(`${repo}#${rest.slice(1)}`)
        if (pull) return pull
        if (/^\/\d+\//.test(rest)) return []
        throw missing()
      }
      if (kind === 'pulls') {
        const params = new URLSearchParams(query)
        if (params.get('state') === 'open') return [...opened.entries()].flatMap(([key, pr]) => {
          const ref = (pr.head as { ref?: string })?.ref
          return key.startsWith(`${repo}#`) && pr.state === 'open' && params.get('head') === `${repo.split('/')[0]}:${ref}`
            ? [{ html_url: `https://github.com/${repo}/pull/${pr.number}`, ...pr }] : []
        })
        return merged.filter((pr) => pr.repo === repo && params.get('head') === `${repo.split('/')[0]}:${pr.head}` && params.get('base') === pr.base).map((pr) => ({ number: pr.number, html_url: `https://github.com/${repo}/pull/${pr.number}`, merged_at: '2026-12-20T10:00:00Z', head: { sha: pr.sha } }))
      }
      const own = [...branches.keys()].flatMap((key) => (key.startsWith(`${repo}:`) ? [key.slice(repo.length + 1)] : []))
      const dto = (name: string) => ({ name, protected: locked.has(keyOf(repo, name)) })
      if (!rest) return own.map(dto)
      return dto(decodeURIComponent(rest.slice(1)))
    },

    clientMock: () => ({ ...client, GithubError, githubRequest: refs.request, githubPaginate: refs.request }),
  }
  return refs
}

export type FakeRefs = ReturnType<typeof fakeRefs>
