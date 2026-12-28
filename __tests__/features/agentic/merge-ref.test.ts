import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { prepareMergeRef } from '@/features/github/merge-ref'

const read = vi.hoisted(() => vi.fn())
vi.mock('@/features/github/client', () => ({ githubRequest: read, GITHUB_TIMEOUT_MS: 30000 }))
vi.mock('@/lib/integrations/runtime', () => ({ getIntegrationConfig: async () => ({ token: 'test' }) }))
afterEach(() => { vi.unstubAllGlobals() })

it.each(['original', 'reset', 'avanço', 'outros pais'])('o servidor Git aplica a condição sobre a ponta: %s', async scenario => {
  const dir = mkdtempSync(join(tmpdir(), 'ope-289-git-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, input: '', encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.org', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.org' },
  }).trim()
  try {
    git('init', '--bare', '--quiet', '--object-format=sha1')
    const tree = git('mktree')
    const root = git('commit-tree', tree, '-m', 'root')
    const baseSha = git('commit-tree', tree, '-p', root, '-m', 'base')
    const head = git('commit-tree', tree, '-p', root, '-m', 'head')
    const merge = git('commit-tree', tree, '-p', baseSha, '-p', head, '-m', 'merge')
    const ref = 'refs/heads/epic/x'
    git('update-ref', ref, baseSha)
    read.mockResolvedValue({ sha: merge, parents: [{ sha: scenario === 'outros pais' ? root : baseSha }, { sha: head }] })
    const receive = vi.fn(async (_url: string, options: { body: Buffer }) => {
      const result = execFileSync('git', ['receive-pack', '--stateless-rpc', dir], { input: options.body, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
      return new Response(result)
    })
    vi.stubGlobal('fetch', receive)
    const send = await prepareMergeRef('org/app', { base: 'epic/x', head, baseSha, merge })
    const concurrent = scenario === 'avanço' ? git('commit-tree', tree, '-p', baseSha, '-m', 'segunda filha') : scenario === 'reset' ? root : baseSha
    if (concurrent !== baseSha) git('update-ref', ref, concurrent)
    if (scenario === 'outros pais') expect(send).toBeNull()
    else expect(await send!()).toBe(scenario === 'original' ? true : 'ref-conflict')
    expect(receive).toHaveBeenCalledTimes(scenario === 'outros pais' ? 0 : 1)
    expect(git('rev-parse', ref)).toBe(scenario === 'original' ? merge : concurrent)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
