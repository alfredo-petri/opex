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
  const described = new Map<string, { message: string; parents: string[] }>()
  let nextPull = 100
  let access = true
  let push = true
  let failure: ((path: string, method: string) => { code: string; status: number; message?: string; after?: boolean } | null) | null = null

  const keyOf = (repo: string, branch: string) => `${repo}:${branch}`
  const set = (repo: string, branch: string, commits: string[]) => {
    branches.set(keyOf(repo, branch), commits)
    // O histórico de um commit continua conhecido depois de a branch andar ou sumir.
    commits.forEach((sha, index) => histories.set(sha, new Set([...(histories.get(sha) ?? []), ...commits.slice(0, index + 1)])))
  }
  /** Merge: só o commit novo conhece os dois lados; o histórico dos que já existiam não muda. */
  const land = (repo: string, branch: string, commits: string[]) => {
    branches.set(keyOf(repo, branch), commits)
    histories.set(commits.at(-1)!, new Set(commits))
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
      described.clear()
      nextPull = 100
      calls.length = 0
      access = true
      push = true
      failure = null
    },
    set,
    /** Merge feito fora da API: a branch passa a ter estes commits, e só o último é novo. */
    land,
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
    /** Mensagem e pais de um commit, para a comparação entre branches (OPE-291). */
    describe: (sha: string, message: string, parents: string[] = []) => void described.set(sha, { message, parents }),
    /** PR como está no GitHub; o commit de um PR aberto é sempre a ponta da branch. */
    pullOf(repo: string, number: number) {
      const pull = opened.get(`${repo}#${number}`)
      if (!pull) return null
      const head = pull.head as { ref: string; sha?: string }
      return { html_url: `https://github.com/${repo}/pull/${number}`, merged_at: null, body: null, ...pull, head: { ...head, sha: (pull.state === 'open' ? refs.head(repo, head.ref) : null) ?? head.sha } } as Record<string, unknown> & { number: number; state: string; body: string | null; title?: string; merged_at: string | null; head: { ref: string; sha: string }; base: { ref: string } }
    },
    /** Merge commit de um PR: o destino recebe os commits da origem e o do merge. */
    mergePull(repo: string, number: number, at = '2026-12-28T12:00:00Z') {
      const pull = refs.pullOf(repo, number)!
      const base = branches.get(keyOf(repo, pull.base.ref))!
      const sha = `merge${number}`
      land(repo, pull.base.ref, [...base, ...branches.get(keyOf(repo, pull.head.ref))!.filter((item) => !base.includes(item)), sha])
      refs.pull(repo, number, { state: 'closed', merged_at: at, mergeSha: sha, head: pull.head })
      return sha
    },
    denyAccess: () => void (access = false),
    denyPush: () => void (push = false),
    /** `after: true` = o GitHub fez o pedido, mas a resposta se perdeu. */
    failWhen: (test: typeof failure) => void (failure = test),

    async request(path: string, options: { method?: string; body?: Record<string, unknown> } = {}): Promise<unknown> {
      const method = options.method ?? 'GET'
      const match = /^\/repos\/([^/]+\/[^/?]+)(?:\/(git\/refs|git\/ref\/heads\/|merges|branches|compare\/|pulls|commits\/)([^?]*))?(\?.*)?$/.exec(path)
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
        if (method === 'DELETE') {
          const own = decodeURIComponent(rest.replace('/heads/', ''))
          if (!refs.has(repo, own)) throw missing()
          return void refs.remove(repo, own)
        }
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
      // Merge commit direto no destino do pedido; o PR só conta como mergeado se a base dele for esse destino.
      if (kind === 'merges') {
        const { base, head } = options.body as Record<string, string>
        const target = branches.get(keyOf(repo, base!))
        const history = histories.get(head!)
        if (!target || !history) throw missing()
        if (target.includes(head!)) return null
        const own = [...opened.values()].map((item) => refs.pullOf(repo, Number(item.number))).find((item) => item?.state === 'open' && item.head.sha === head && item.base.ref === base)
        const sha = own ? refs.mergePull(repo, own.number) : `merge-${head}`
        if (!own) land(repo, base!, [...target, ...[...history].filter((item) => !target.includes(item)), sha])
        if (problem) throw new GithubError(problem.message ?? 'Tempo esgotado', problem.code, problem.status)
        return { sha }
      }
      if (kind === 'compare/') {
        const [from = '', head = ''] = rest.split('...').map(decodeURIComponent)
        const sha = branches.get(keyOf(repo, from))?.at(-1) ?? from
        const history = histories.get(branches.get(keyOf(repo, head))?.at(-1) ?? head)
        const own = histories.get(sha)
        if (!own || !history) throw missing()
        const ahead = [...history].filter((item) => !own.has(item))
        const params = new URLSearchParams(query)
        const size = Number(params.get('per_page') ?? 100)
        const page = Number(params.get('page') ?? 1)
        const commits = ahead.slice((page - 1) * size, page * size).map((item) => ({ sha: item, commit: { message: described.get(item)?.message ?? item }, parents: (described.get(item)?.parents ?? []).map((parent) => ({ sha: parent })) }))
        return { status: history.has(sha) ? 'ahead' : 'diverged', ahead_by: ahead.length, behind_by: [...own].filter((item) => !history.has(item)).length, total_commits: ahead.length, commits }
      }
      if (kind === 'commits/') {
        const [sha = '', what] = rest.split('/')
        return what === 'check-runs' ? { check_runs: runs.get(`${repo}@${sha}`) ?? [] } : { statuses: [] }
      }
      if (kind === 'pulls' && rest) {
        // Sub-recursos (revisões, comentários): listas vazias.
        const [number, sub] = rest.slice(1).split('/')
        if (sub === 'merge' && method === 'PUT') {
          const own = refs.pullOf(repo, Number(number))
          if (!own) throw missing()
          if (own.mergeable === false) throw new GithubError('Pull Request is not mergeable', 'REJECTED', 405)
          if (own.head.sha !== options.body!.sha) throw new GithubError('Head branch was modified', 'REJECTED', 409)
          const sha = refs.mergePull(repo, Number(number))
          if (problem) throw new GithubError(problem.message ?? 'Tempo esgotado', problem.code, problem.status)
          return { sha }
        }
        if (sub) return []
        const pull = opened.get(`${repo}#${number}`)
        if (pull && method === 'PATCH') {
          refs.pull(repo, Number(number), options.body!)
          if (problem) throw new GithubError(problem.message ?? 'Tempo esgotado', problem.code, problem.status)
          return refs.pullOf(repo, Number(number))
        }
        // PR aberto pela API: a leitura traz a ponta atual da branch.
        if (pull?.viaApi) return { ...refs.pullOf(repo, Number(number)), merged: Boolean(pull.merged_at), mergeable: pull.mergeable === undefined ? true : pull.mergeable }
        if (pull) return pull
        throw missing()
      }
      if (kind === 'pulls') {
        const params = new URLSearchParams(query)
        const owner = repo.split('/')[0]
        const listed = (test: (pr: NonNullable<ReturnType<typeof refs.pullOf>>) => boolean) =>
          [...opened.entries()].flatMap(([key, item]) => (key.startsWith(`${repo}#`) && item.head ? [refs.pullOf(repo, Number(item.number))!] : [])).filter((pr) => (!params.get('head') || params.get('head') === `${owner}:${pr.head.ref}`) && (!params.get('base') || !pr.base || params.get('base') === pr.base.ref) && test(pr)).sort((a, b) => b.number - a.number)
        if (method === 'POST') {
          const { title, body, head, base } = options.body as Record<string, string>
          if (listed(() => true).some((pr) => pr.state === 'open' && pr.head.ref === head && pr.base.ref === base)) throw new GithubError('A pull request already exists', 'REJECTED', 422)
          const number = nextPull++
          refs.pull(repo, number, { state: 'open', title, body, viaApi: true, head: { ref: head }, base: { ref: base } })
          if (problem) throw new GithubError(problem.message ?? 'Tempo esgotado', problem.code, problem.status)
          return refs.pullOf(repo, number)
        }
        if (params.get('state') === 'open') return listed((pr) => pr.state === 'open')
        if (params.get('state') === 'all') return listed(() => true)
        return [...listed((pr) => pr.state === 'closed' && Boolean(pr.merged_at)), ...merged.filter((pr) => pr.repo === repo && params.get('head') === `${repo.split('/')[0]}:${pr.head}` && params.get('base') === pr.base).map((pr) => ({ number: pr.number, html_url: `https://github.com/${repo}/pull/${pr.number}`, merged_at: '2026-12-20T10:00:00Z', head: { sha: pr.sha } }))]
      }
      const own = [...branches.keys()].flatMap((key) => (key.startsWith(`${repo}:`) ? [key.slice(repo.length + 1)] : []))
      const dto = (name: string) => ({ name, protected: locked.has(keyOf(repo, name)) })
      if (!rest) return own.map(dto)
      return dto(decodeURIComponent(rest.slice(1)))
    },

    /** PR final com revisões e verificações, e o apagamento condicional de branch (OPE-291). */
    async graphql(query: string, variables: Record<string, unknown> = {}, options: { onErrors?: (errors: { message: string }[]) => void } = {}): Promise<unknown> {
      // Só as consultas da entrega final: as demais (inclusive a leitura de PR das entregas) são do GitHub simulado de sempre.
      if (!/latestOpinionatedReviews|updateRefs|\{ id \} \}/.test(query)) return github.graphql(query, variables)
      const repo = `${variables.owner}/${variables.name}`
      if (query.includes('updateRefs')) {
        const updates = (variables.updates as { name: string; beforeOid: string; afterOid: string }[]).map((item) => ({ ...item, branch: item.name.replace('refs/heads/', ''), gone: /^0+$/.test(item.afterOid) }))
        const target = String(variables.repository)
        const paths = updates.map(({ branch, gone }) => `${gone ? 'deleteRef' : 'updateRef'}:${target}:${branch}`)
        for (const [index, path] of paths.entries()) calls.push({ path, method: updates[index]!.gone ? 'DELETE' : 'PATCH' })
        const problem = updates.map(({ branch, gone }) => failure?.(`${gone ? 'deleteRef' : 'updateRef'}:${branch}`, gone ? 'DELETE' : 'PATCH')).find(Boolean)
        if (problem && !problem.after) throw new GithubError(problem.message ?? 'GitHub indisponível', problem.code, problem.status)
        // Todas ou nenhuma, como no GitHub.
        if (updates.some((item) => refs.head(target, item.branch) !== item.beforeOid)) options.onErrors?.([{ message: 'beforeOid não confere' }])
        else {
          for (const { branch, afterOid, gone } of updates) {
            if (gone) refs.remove(target, branch)
            else branches.set(keyOf(target, branch), [...histories.get(afterOid)!].filter((item) => item !== afterOid).concat(afterOid))
          }
          // Um PR aberto cuja ponta chegou à base aparece como mergeado.
          for (const [key, item] of opened) {
            const pull = key.startsWith(`${target}#`) && item.head ? refs.pullOf(target, Number(item.number)) : null
            if (pull?.state === 'open' && updates.some((update) => update.branch === pull.base.ref && histories.get(update.afterOid)?.has(pull.head.sha))) refs.pull(target, pull.number, { state: 'closed', merged_at: '2026-12-28T12:00:00Z', head: pull.head })
          }
        }
        if (problem) throw new GithubError(problem.message ?? 'Tempo esgotado', problem.code, problem.status)
        return { updateRefs: null }
      }
      if (!query.includes('latestOpinionatedReviews')) return { repository: { id: repo } }
      calls.push({ path: `pull:${repo}#${variables.number}`, method: 'GET' })
      const problem = failure?.(`pull:${variables.number}`, 'GET')
      if (problem) throw new GithubError(problem.message ?? 'GitHub indisponível', problem.code, problem.status)
      const pull = refs.pullOf(repo, Number(variables.number))
      if (!pull) return { repository: { mergeCommitAllowed: true, pullRequest: null } }
      const base = refs.head(repo, pull.base.ref)
      const nodes = (runs.get(`${repo}@${pull.head.sha}`) ?? []) as Record<string, unknown>[]
      return {
        repository: {
          mergeCommitAllowed: pull.mergeCommitAllowed ?? true,
          pullRequest: {
            number: pull.number, url: pull.html_url, state: pull.merged_at ? 'MERGED' : pull.state === 'open' ? 'OPEN' : 'CLOSED', isDraft: pull.draft ?? false,
            headRefName: pull.head.ref, headRefOid: pull.head.sha, baseRefName: pull.base.ref, baseRefOid: 'antigo', baseRef: base ? { target: { oid: base } } : null,
            mergeable: pull.mergeable ?? 'MERGEABLE', mergeStateStatus: pull.mergeState ?? 'CLEAN', reviewDecision: pull.reviewDecision ?? null,
            latestOpinionatedReviews: { nodes: pull.changesRequested ? [{ state: 'CHANGES_REQUESTED' }] : [] },
            mergedAt: pull.merged_at, mergeCommit: pull.mergeSha ? { oid: pull.mergeSha } : null,
            commits: { nodes: [{ commit: { statusCheckRollup: nodes.length ? { contexts: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } : null } }] },
          },
        },
      }
    },

    clientMock: () => ({ ...client, GithubError, githubRequest: refs.request, githubPaginate: refs.request, githubGraphql: refs.graphql }),
  }
  return refs
}

export type FakeRefs = ReturnType<typeof fakeRefs>
