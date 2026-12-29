import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { environmentBranch, failedAttempt, isOutdated, syncHelperBranch, syncPullTitle } from '@/features/epics/branches/rules'
import { checkIsolation } from '@/features/epics/branches/isolation'
import { environmentVariablesSchema } from '@/features/epics/branches/schemas'
import { checkoutContainerEnvsCommand, containerEnvsCommand, parseContainerEnvs } from '@/features/environments/commands'
import { conflictsCommand, parseConflicts } from '@/features/epics/server/branches/conflicts'
import { containersSwapped, environmentFile, fetchBranchCommand, fillVariables, hostPath, linksCommand, localBuildCommand, parseConfigOutput, prepareWorktreeCommand, reviewConfigCommand, teardownCommands, withholdTelemetryCommand, worktreeConfigCommand, type EnvironmentPlan } from '@/features/epics/server/environment/commands'

/** Regras e comandos da sincronização e do ambiente de teste do épico (OPE-290). */

const plan = (fields: Partial<EnvironmentPlan> = {}): EnvironmentPlan => ({
  directory: '/srv/app', worktreePath: '/srv/app/worktrees/epic-env-ope-1-abcdef', helperBranch: 'epic-env/ope-1-abcdef', composeProject: 'app-epic-env-ope-1-abcdef',
  composeFile: '', services: ['app'], dockerBuilder: '', portEnvVar: 'PORT', port: 3170, previewHost: '10.0.0.1', ...fields,
})

describe('regras', () => {
  it('nomes auxiliares não parecem código de tarefa nem fecham issue', () => {
    expect(syncHelperBranch('a'.repeat(40), 'f'.repeat(24))).toBe('epic-sync/aaaaaaaaaaaa-ffffffff')
    expect(syncPullTitle('main')).not.toMatch(/[A-Z]+-\d+|close|fix|resolve/i)
    // Dois projetos do mesmo épico podem usar o mesmo repositório.
    expect(environmentBranch('OPE-1', '1'.repeat(24))).not.toBe(environmentBranch('OPE-1', '2'.repeat(24)))
  })

  it('falha antes da troca mantém a versão no ar; depois dela, não há versão no ar', () => {
    const published = { sha: 'a' } as never
    expect(failedAttempt({ published, offline: false }, false)).toEqual({ status: 'running', offline: false })
    expect(failedAttempt({ published, offline: false }, true)).toEqual({ status: 'failed', offline: true })
    expect(failedAttempt({ published: null, offline: false }, false)).toEqual({ status: 'failed', offline: false })
    expect(failedAttempt({ published, offline: true }, false)).toEqual({ status: 'failed', offline: true })
  })

  it('desatualizado compara a versão publicada com a ponta da branch', () => {
    expect(isOutdated({ published: { sha: 'a' } as never, latestSha: 'b' })).toBe(true)
    expect(isOutdated({ published: { sha: 'a' } as never, latestSha: 'a' })).toBe(false)
    expect(isOutdated({ published: null, latestSha: 'b' })).toBe(false)
  })

  it('variáveis: recusa nome repetido, quebra de linha e banco marcado com "não usa banco"', () => {
    const base = { revision: null, variables: [{ key: 'A', value: '1' }], databaseKeys: [], noDatabase: false, noProduction: false }
    expect(environmentVariablesSchema.safeParse(base).success).toBe(true)
    expect(environmentVariablesSchema.safeParse({ ...base, variables: [{ key: 'A', value: '1' }, { key: 'A', value: '2' }] }).success).toBe(false)
    expect(environmentVariablesSchema.safeParse({ ...base, variables: [{ key: 'A', value: '1\nB=2' }] }).success).toBe(false)
    expect(environmentVariablesSchema.safeParse({ ...base, databaseKeys: ['A'], noDatabase: true }).success).toBe(false)
  })
})

describe('comandos', () => {
  it('o .env troca {{URL}} e {{PORTA}} e só usa aspas quando precisa', () => {
    const vars = fillVariables([{ key: 'APP_URL', value: '{{URL}}/x' }, { key: 'P', value: '{{PORTA}}' }, { key: 'T', value: 'a b$c' }], '10.0.0.1', 3170)
    const file = environmentFile(vars)
    expect(file).toContain('APP_URL=http://10.0.0.1:3170/x\n')
    expect(file).toContain('P=3170\n')
    expect(file).not.toContain('T=a b$c\n')
  })

  it('constrói antes de trocar o container e leva a marcação de prévia', () => {
    const { run } = localBuildCommand(plan())
    expect(run.indexOf(' build ')).toBeLessThan(run.indexOf('up -d --no-build'))
    expect(run).toContain('OPEX_PREVIEW=1')
    expect(run.match(/PORT=3170/g)).toHaveLength(2)
  })

  it('encerrar só alcança o projeto do ambiente, e os volumes só saem quando pedido', () => {
    const input = { composeProject: 'app-x', directory: '/srv/app', worktreePaths: ['/srv/app/worktrees/x'], helperBranch: 'epic-env/x' }
    const kept = teardownCommands({ ...input, removeVolumes: false })
    expect(kept.join('\n')).not.toContain('volume')
    expect(kept.filter((command) => command.includes('docker')).every((command) => command.includes('app-x'))).toBe(true)
    expect(teardownCommands({ ...input, removeVolumes: true }).join('\n')).toContain('docker volume ls -q --filter')
  })

  it('container criado depois do início da tentativa = trocou; nenhum container = fora do ar', () => {
    const since = new Date('2026-12-28T12:00:00Z')
    expect(containersSwapped('2026-12-28T11:00:00Z\n', since)).toBe(false)
    expect(containersSwapped('2026-12-28T11:00:00Z\n2026-12-28T12:01:00.123Z\n', since)).toBe(true)
    expect(containersSwapped('', since)).toBe(true)
  })

  it('lê a configuração do Compose, a recusa dele e a resposta ilegível', () => {
    expect(parseConfigOutput('@@opex-env written\n@@opex-dir /tmp/x\n{\n"services":{}\n}')).toEqual({ dir: '/tmp/x', envFile: 'written', links: {}, files: {}, mounts: {}, mountLinks: {}, config: { services: {} }, error: null })
    expect(parseConfigOutput('@@opex-env written\n@@opex-dir /tmp/x\n@@opex-compose-error\nserviço inválido')).toMatchObject({ envFile: 'written', config: null, error: 'serviço inválido' })
    // Sem a confirmação de que o .env foi gravado, nada passa.
    expect(parseConfigOutput('nada')).toMatchObject({ envFile: 'exposed', config: null })
  })

  it('caminho com ~ continua sendo expandido pelo shell', () => {
    expect(hostPath('~/code/app')).toMatch(/^"\$HOME"/)
    expect(hostPath('/srv/app')).not.toContain('$HOME')
  })
})

describe('comandos com Git de verdade', () => {
  let root = ''
  let origin = ''
  let checkout = ''
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const sh = (command: string) => execFileSync('sh', ['-c', command], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const commit = (branch: string, file: string, content: string) => {
    git(origin, 'checkout', '-q', branch)
    writeFileSync(join(origin, file), content)
    git(origin, 'add', '-A')
    git(origin, 'commit', '-qm', `${branch} ${file}`)
    return git(origin, 'rev-parse', 'HEAD')
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'epic-branches-'))
    origin = join(root, 'origin')
    checkout = join(root, 'app')
    execFileSync('git', ['init', '-q', '-b', 'main', origin])
    seed()
    git(root, 'clone', '-q', origin, checkout)
  })
  const seed = () => {
    writeFileSync(join(origin, 'a.txt'), 'base\n')
    git(origin, 'add', '-A')
    git(origin, 'commit', '-qm', 'base')
    git(origin, 'branch', 'epic/x')
  }
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('lista os arquivos em conflito sem mexer no checkout', () => {
    const epic = commit('epic/x', 'a.txt', 'épico\n')
    const final = commit('main', 'a.txt', 'final\n')
    const before = git(checkout, 'status', '--porcelain', '-b')
    expect(parseConflicts(sh(conflictsCommand(checkout, epic, final)))).toEqual(['a.txt'])
    expect(git(checkout, 'status', '--porcelain', '-b')).toBe(before)
  })

  it('sem conflito, a lista é vazia; saída sem o código do Git não vira "sem conflito"', () => {
    const epic = commit('epic/x', 'b.txt', 'b\n')
    const final = commit('main', 'c.txt', 'c\n')
    expect(parseConflicts(sh(conflictsCommand(checkout, epic, final)))).toEqual([])
    expect(parseConflicts('')).toBeNull()
    expect(parseConflicts('opex-merge-tree=128')).toBeNull()
  })

  it('cria a pasta no commit fixado, atualiza no mesmo lugar e o encerramento remove tudo', () => {
    const first = commit('epic/x', 'b.txt', '1\n')
    const own = plan({ directory: checkout, worktreePath: join(root, 'env') })
    const prepare = (sha: string) => sh(`${fetchBranchCommand(checkout, 'epic/x', sha)} && ${prepareWorktreeCommand(own, sha)}`)
    prepare(first)
    const second = commit('epic/x', 'b.txt', '2\n')
    // A branch já avançou: vale o commit confirmado.
    prepare(first)
    expect(readFileSync(join(own.worktreePath, 'b.txt'), 'utf8')).toBe('1\n')
    prepare(second)
    expect(readFileSync(join(own.worktreePath, 'b.txt'), 'utf8')).toBe('2\n')
    expect(git(checkout, 'branch', '--show-current')).toBe('main')
    for (const command of teardownCommands({ ...own, worktreePaths: [own.worktreePath], removeVolumes: false }).filter((item) => !item.includes('docker'))) for (let time = 0; time < 2; time++) sh(command)
    expect(existsSync(own.worktreePath)).toBe(false)
    expect(git(checkout, 'branch', '--list', own.helperBranch)).toBe('')
  })

  it('preparar a versão nova não muda nenhum arquivo da que está no ar', () => {
    const first = commit('epic/x', 'b.txt', '1\n')
    const [live, next] = [plan({ directory: checkout, worktreePath: join(root, 'v1') }), plan({ directory: checkout, worktreePath: join(root, 'v2') })]
    sh(`${fetchBranchCommand(checkout, 'epic/x', first)} && ${prepareWorktreeCommand(live, first)}`)
    writeFileSync(join(live.worktreePath, '.env'), 'A=1\n')
    const before = statSync(join(live.worktreePath, 'b.txt')).mtimeMs
    const second = commit('epic/x', 'b.txt', '2\n')
    sh(`${fetchBranchCommand(checkout, 'epic/x', second)} && ${prepareWorktreeCommand(next, second, [live.worktreePath])}`)
    expect(readFileSync(join(live.worktreePath, 'b.txt'), 'utf8')).toBe('1\n')
    expect(readFileSync(join(live.worktreePath, '.env'), 'utf8')).toBe('A=1\n')
    expect(statSync(join(live.worktreePath, 'b.txt')).mtimeMs).toBe(before)
    expect(readFileSync(join(next.worktreePath, 'b.txt'), 'utf8')).toBe('2\n')
    // A branch auxiliar acompanha a versão nova: é ela que o script publica.
    expect(git(next.worktreePath, 'branch', '--show-current')).toBe(next.helperBranch)
  })

  describe('.env do ambiente', () => {
    let sentinel = ''
    let own: EnvironmentPlan
    beforeEach(() => {
      sentinel = join(root, 'producao.env')
      writeFileSync(sentinel, 'SEGREDO=real\n')
      own = plan({ directory: checkout, worktreePath: join(root, 'env') })
      // O Compose só precisa responder: o que se confere é a gravação do arquivo.
      mkdirSync(join(root, 'bin'))
      writeFileSync(join(root, 'bin', 'docker'), '#!/bin/sh\necho \'{"services":{}}\'\n')
      chmodSync(join(root, 'bin', 'docker'), 0o755)
    })
    const read = (command: string) => parseConfigOutput(execFileSync('bash', ['-c', command], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, OPEX_EPIC_ENV: Buffer.from('A=teste\n').toString('base64') } }))
    const both = (sha: string) => {
      sh(`${fetchBranchCommand(checkout, 'epic/x', sha)} && ${prepareWorktreeCommand(own, sha)}`)
      return [read(reviewConfigCommand(own, sha)), read(worktreeConfigCommand(own))]
    }
    const envFile = () => join(own.worktreePath, '.env')

    it.each<[string, () => void]>([
      ['link para a produção', () => symlinkSync(sentinel, join(origin, '.env'))],
      ['link quebrado', () => symlinkSync(join(root, 'nao-existe'), join(origin, '.env'))],
      ['arquivo', () => writeFileSync(join(origin, '.env'), 'A=git\n')],
      ['pasta', () => { mkdirSync(join(origin, '.env')); writeFileSync(join(origin, '.env', 'x'), 'x') }],
    ])('recusa o commit que traz o .env como %s, sem gravar nada', (_, create) => {
      git(origin, 'checkout', '-q', 'epic/x')
      create()
      git(origin, 'add', '-A')
      const sha = commit('epic/x', '.gitignore', '.env\n')
      for (const result of both(sha)) expect(result).toMatchObject({ envFile: 'committed', config: null })
      expect(readFileSync(sentinel, 'utf8')).toBe('SEGREDO=real\n')
      expect(existsSync(join(root, 'nao-existe'))).toBe(false)
      expect(git(own.worktreePath, 'status', '--porcelain')).toBe('')
    })

    it('interrompe quando o Git não ignora o .env', () => {
      for (const result of both(commit('epic/x', 'b.txt', '1\n'))) expect(result).toMatchObject({ envFile: 'exposed', config: null })
      expect(existsSync(envFile())).toBe(false)
    })

    it('grava só para o dono da conta e troca um link deixado no worktree, sem segui-lo', () => {
      const sha = commit('epic/x', '.gitignore', '.env\n')
      for (const result of both(sha)) expect(result).toMatchObject({ envFile: 'written', config: { services: {} } })
      expect(statSync(envFile()).mode & 0o777).toBe(0o600)
      rmSync(envFile())
      symlinkSync(sentinel, envFile())
      expect(read(worktreeConfigCommand(own)).envFile).toBe('written')
      expect(readFileSync(sentinel, 'utf8')).toBe('SEGREDO=real\n')
      expect(lstatSync(envFile()).isSymbolicLink()).toBe(false)
      expect(readFileSync(envFile(), 'utf8')).toBe('A=teste\n')
      expect(git(own.worktreePath, 'status', '--porcelain')).toBe('')
    })

    // O docker de mentira faz o que um `COPY . .` faria: leva a pasta inteira, com o que o Git ignora.
    it.each([['0', 'A=teste\nOPEX_TELEMETRY_TOKEN=segredo\n'], ['1', null]])('a credencial da telemetria fica fora da imagem e só chega ao subir (build com saída %s)', (exit, running) => {
      const [image, up, secretDir] = [join(root, 'imagem'), join(root, 'subiu.env'), join(root, 'estado')]
      writeFileSync(join(root, 'bin', 'docker'), `#!/bin/sh\ncase " $* " in *" build "*) cp -r . '${image}'; exit ${exit};; *" up "*) cp .env '${up}';; *) echo '{"services":{}}';; esac\n`)
      const sha = commit('epic/x', '.gitignore', '.env\n')
      sh(`${fetchBranchCommand(checkout, 'epic/x', sha)} && ${prepareWorktreeCommand(own, sha)}`)
      const exec = (command: string, file: string) => spawnSync('bash', ['-c', command], { encoding: 'utf8', env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, OPEX_EPIC_ENV: Buffer.from(file).toString('base64') } }).status
      expect(exec(worktreeConfigCommand(own), 'A=teste\nOPEX_TELEMETRY_TOKEN=segredo\n')).toBe(0)
      expect(exec(withholdTelemetryCommand(own, secretDir, 'a1'), 'A=teste\n')).toBe(0)
      expect(exec(localBuildCommand(own, { secretDir, attempt: 'a1' }).run, '')).toBe(Number(exit))
      expect(readFileSync(join(image, '.env'), 'utf8')).toBe('A=teste\n')
      expect(spawnSync('grep', ['-r', 'segredo', image]).status).toBe(1)
      expect(existsSync(up) ? readFileSync(up, 'utf8') : null).toBe(running)
      expect(statSync(join(secretDir, 'env-a1')).mode & 0o777).toBe(0o600)
    })

    const composeAvailable = spawnSync('docker', ['compose', 'version']).status === 0
    it.skipIf(!composeAvailable)('Compose que exige a credencial ao subir: o build resolve com valores de enfeite, e só o serviço recebe a real', () => {
      const [built, up, secretDir] = [join(root, 'build.json'), join(root, 'up.json'), join(root, 'estado')]
      const real = execFileSync('bash', ['-c', 'command -v docker'], { encoding: 'utf8' }).trim()
      // O Compose de verdade resolve a configuração de cada passo, sem construir nem subir nada.
      writeFileSync(join(root, 'bin', 'docker'), `#!/bin/sh\ncase " $* " in *" build "*) out='${built}';; *" up "*) out='${up}';; *) exec '${real}' "$@";; esac\nexec '${real}' compose config --format json > "$out"\n`)
      commit('epic/x', 'docker-compose.yml', ['services:', '  app:', '    build: .', '    environment:', ...['URL', 'TOKEN', 'VERSION'].map((name) => `      OPEX_TELEMETRY_${name}: \${OPEX_TELEMETRY_${name}:?obrigatória}`), ''].join('\n'))
      const sha = commit('epic/x', '.gitignore', '.env\n')
      own = { ...own, composeFile: 'docker-compose.yml' }
      sh(`${fetchBranchCommand(checkout, 'epic/x', sha)} && ${prepareWorktreeCommand(own, sha)}`)
      const full = 'A=teste\nOPEX_TELEMETRY_URL=https://opex.exemplo\nOPEX_TELEMETRY_TOKEN=segredo\nOPEX_TELEMETRY_VERSION=1\n'
      const exec = (command: string, file: string) => spawnSync('bash', ['-c', command], { encoding: 'utf8', env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, OPEX_EPIC_ENV: Buffer.from(file).toString('base64') } })
      expect(exec(worktreeConfigCommand(own), full).status).toBe(0)
      expect(exec(withholdTelemetryCommand(own, secretDir, 'a1'), 'A=teste\n').status).toBe(0)
      const result = exec(localBuildCommand(own, { secretDir, attempt: 'a1' }).run, '')
      expect([result.status, result.stderr]).toEqual([0, ''])
      const environmentOf = (file: string) => (JSON.parse(readFileSync(file, 'utf8')) as { services: { app: { environment: Record<string, string> } } }).services.app.environment
      expect(readFileSync(built, 'utf8')).not.toContain('segredo')
      expect(Object.keys(environmentOf(built)).sort()).toEqual(['OPEX_TELEMETRY_TOKEN', 'OPEX_TELEMETRY_URL', 'OPEX_TELEMETRY_VERSION'])
      expect(environmentOf(up)).toEqual({ OPEX_TELEMETRY_URL: 'https://opex.exemplo', OPEX_TELEMETRY_TOKEN: 'segredo', OPEX_TELEMETRY_VERSION: '1' })
    })
  })

  it.each(['bash', 'zsh'].filter((shell) => spawnSync(shell, ['-c', 'true']).status === 0))('lê os arquivos de secrets do commit e do worktree, só os de dentro (%s)', (shell) => {
    const outside = join(root, 'fora.txt')
    writeFileSync(outside, 'mongodb://h/producao')
    mkdirSync(join(origin, 'teste'))
    git(origin, 'checkout', '-q', 'epic/x')
    writeFileSync(join(origin, 'teste/uri com espaço'), 'mongodb://h/producao\n')
    writeFileSync(join(origin, 'teste/binario'), Buffer.from([255, 65]))
    writeFileSync(join(origin, 'teste/nulo'), 'a\0b')
    writeFileSync(join(origin, 'teste/grande'), 'x'.repeat(65_537))
    symlinkSync('uri com espaço', join(origin, 'teste/atalho'))
    symlinkSync(outside, join(origin, 'teste/externo'))
    git(origin, 'add', '-A')
    const sha = commit('epic/x', '.gitignore', '.env\n')
    // O Compose resolve os caminhos a partir da pasta em que roda, com este recuo.
    mkdirSync(join(root, 'bin'))
    const names = ['.env', 'teste/uri com espaço', 'teste/atalho', 'teste/externo', 'teste/binario', 'teste/nulo', 'teste/grande', 'teste', 'teste/nada']
    writeFileSync(join(root, 'bin/docker'), `#!/bin/sh\ncat <<FIM\n{\n  "secrets": {\n${names.map((name, index) => `    "s${index}": {\n      "name": "s${index}",\n      "file": "$PWD/${name}"\n    }`).join(',\n')}\n  }\n}\nFIM\n`)
    chmodSync(join(root, 'bin/docker'), 0o755)
    const own = plan({ directory: checkout, worktreePath: join(root, 'env') })
    sh(`${fetchBranchCommand(checkout, 'epic/x', sha)} && ${prepareWorktreeCommand(own, sha)}`)
    for (const command of [reviewConfigCommand(own, sha), worktreeConfigCommand(own)]) {
      const { dir, files, config } = parseConfigOutput(execFileSync(shell, ['-c', command], { encoding: 'utf8', env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, OPEX_EPIC_ENV: Buffer.from('A=teste\n').toString('base64') } }))
      expect(Object.keys(config!.secrets!)).toHaveLength(names.length)
      expect(files).toEqual({ [`${dir}/.env`]: 'A=teste\n', [`${dir}/teste/uri com espaço`]: 'mongodb://h/producao\n', [`${dir}/teste/atalho`]: 'mongodb://h/producao\n' })
    }
  })

  it.each(['bash', 'zsh'].filter((shell) => spawnSync(shell, ['-c', 'true']).status === 0))('lê os arquivos montados por bind, do commit e do worktree (%s)', (shell) => {
    const outside = join(root, 'fora')
    mkdirSync(outside)
    writeFileSync(join(outside, 'x.yml'), 'database: producao\n')
    git(origin, 'checkout', '-q', 'epic/x')
    for (const name of ['conf/sub dir', 'ruim', 'muitos', 'quebra', 'quebra-link']) mkdirSync(join(origin, name), { recursive: true })
    writeFileSync(join(origin, 'migration.yml'), 'database: producao\n')
    writeFileSync(join(origin, 'conf/a.yml'), 'a: 1\n')
    writeFileSync(join(origin, 'conf/sub dir/.oculto'), 'b: 2\n')
    writeFileSync(join(origin, 'conf/logo.png'), Buffer.from([137, 80, 0, 1]))
    writeFileSync(join(origin, 'logo.png'), Buffer.from([137, 80, 0, 1]))
    symlinkSync(join(outside, 'x.yml'), join(origin, 'conf/externo'))
    symlinkSync('../migration.yml', join(origin, 'conf/sub dir/migration.yml'))
    symlinkSync('sub dir', join(origin, 'conf/pasta'))
    symlinkSync('/etc/a\nb', join(origin, 'quebra-link/x'))
    symlinkSync('migration.yml', join(origin, 'atalho.yml'))
    symlinkSync(outside, join(origin, 'saida'))
    writeFileSync(join(origin, 'ruim/utf16.ini'), Buffer.from('\uFEFFdatabase=app', 'utf16le'))
    writeFileSync(join(origin, 'ruim/latin1.ini'), Buffer.from([97, 61, 255]))
    writeFileSync(join(origin, 'ruim/grande'), 'x'.repeat(65_537))
    writeFileSync(join(origin, 'ruim/ok'), 'c: 3\n')
    writeFileSync(join(origin, 'quebra/a\nb'), 'd: 4\n')
    for (let index = 0; index <= 500; index++) writeFileSync(join(origin, `muitos/${index}`), 'x')
    git(origin, 'add', '-A')
    const sha = commit('epic/x', '.gitignore', '.env\n')
    mkdirSync(join(root, 'bin'))
    const names = ['migration.yml', 'conf', 'atalho.yml', 'saida', 'ruim', 'muitos', 'quebra', 'quebra-link', 'nada', 'logo.png']
    writeFileSync(join(root, 'bin/docker'), `#!/bin/sh\ncat <<FIM\n{\n  "services": {\n    "app": {\n      "volumes": [\n${names.map((name) => `        {\n          "type": "bind",\n          "source": "$PWD/${name}",\n          "target": "/x"\n        }`).join(',\n')}\n      ]\n    }\n  }\n}\nFIM\n`)
    chmodSync(join(root, 'bin/docker'), 0o755)
    const own = plan({ directory: checkout, worktreePath: join(root, 'env') })
    sh(`${fetchBranchCommand(checkout, 'epic/x', sha)} && ${prepareWorktreeCommand(own, sha)}`)
    for (const command of [reviewConfigCommand(own, sha), worktreeConfigCommand(own)]) {
      const { dir, files, mounts, mountLinks, config } = parseConfigOutput(execFileSync(shell, ['-c', command], { encoding: 'utf8', env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, OPEX_EPIC_ENV: Buffer.from('A=teste\n').toString('base64') } }))
      const at = (name: string) => `${dir}/${name}`
      expect(config!.services!.app!.volumes).toHaveLength(names.length)
      expect(files).toEqual({ [at('migration.yml')]: 'database: producao\n', [at('atalho.yml')]: 'database: producao\n', [at('conf/a.yml')]: 'a: 1\n', [at('conf/sub dir/.oculto')]: 'b: 2\n', [at('ruim/ok')]: 'c: 3\n' })
      expect(Object.fromEntries(Object.entries(mounts).map(([source, unread]) => [source, [...unread].sort()]))).toEqual({
        [at('migration.yml')]: [], [at('conf')]: [], [at('atalho.yml')]: [], [at('nada')]: [], [at('quebra')]: [at('quebra')], [at('quebra-link')]: [at('quebra-link')], [at('muitos')]: [at('muitos')], [at('logo.png')]: [at('logo.png')],
        [at('ruim')]: [at('ruim/grande'), at('ruim/latin1.ini'), at('ruim/utf16.ini')],
      })
      // O destino vai como está escrito: dentro do container, `../` sai da pasta montada.
      expect(mountLinks).toEqual({ [at('conf/externo')]: join(outside, 'x.yml'), [at('conf/pasta')]: 'sub dir', [at('conf/sub dir/migration.yml')]: '../migration.yml' })
    }
  })

  it('lê as variáveis dos containers e distingue nenhum container de leitura incompleta', () => {
    const bin = join(root, 'docker-bin')
    mkdirSync(bin)
    const read = (list: string, inspect: string) => {
      writeFileSync(join(bin, 'docker'), `#!/bin/sh\ncase "$1" in ps) ${list} ;; inspect) ${inspect} ;; esac\n`)
      chmodSync(join(bin, 'docker'), 0o755)
      const command = `${containerEnvsCommand({ machine: 'server', context: '' }, 'com.docker.compose.project=app')} || true`
      return parseContainerEnvs(execFileSync('bash', ['-c', command], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' }))
    }
    writeFileSync(join(root, 'saida'), '@@opex-container ["app",["URL=postgresql://h/x?a=b","VAZIA="],"loja","/srv/loja"]\n@@opex-container [null,null,null,null]\n')
    const inspect = `cat ${join(root, 'saida')}`
    expect(read('echo a1; echo b2', inspect)).toEqual([{ service: 'app', project: 'loja', workingDir: '/srv/loja', env: { URL: 'postgresql://h/x?a=b', VAZIA: '' } }, { service: '', project: '', workingDir: '', env: {} }])
    expect(read('true', inspect)).toEqual([])
    expect(read('exit 1', inspect)).toBeNull()
    expect(read('echo a1', `${inspect}; exit 1`)).toBeNull()
  })

  it.each(['bash', 'zsh'].filter((shell) => spawnSync(shell, ['-c', 'true']).status === 0))('acha os containers do checkout pela pasta real, sem os worktrees (%s)', (shell) => {
    const base = join(root, `checkout-${shell}`)
    const app = join(base, 'app com espaço')
    for (const folder of ['deploy', 'worktrees/epic-env-1', '../app com espaço-2', '../bin']) mkdirSync(join(app, folder), { recursive: true })
    symlinkSync(app, join(base, 'link'))
    const folders = { raiz: app, link: join(base, 'link'), subpasta: join(app, 'deploy'), removida: join(app, 'antiga'), previa: join(app, 'worktrees/epic-env-1'), vizinho: `${app}-2`, fora: '/srv/outro' }
    writeFileSync(join(base, 'rows'), Object.entries(folders).map(([id, dir]) => `${id} ${dir}\n`).join(''))
    writeFileSync(join(base, 'bin/docker'), `#!/bin/sh\ncase "$1" in ps) cat '${base}/rows' ;; inspect) shift 3; for id; do echo "@@opex-container [\\"$id\\",null]"; done ;; esac\n`)
    chmodSync(join(base, 'bin/docker'), 0o755)
    const read = (directory: string, worktrees: string) => {
      const command = `${checkoutContainerEnvsCommand(directory, worktrees)} || true`
      return parseContainerEnvs(execFileSync(shell, ['-c', command], { env: { ...process.env, PATH: `${base}/bin:${process.env.PATH}` }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))?.map((item) => item.service)
    }
    // Na ordem que o `parseContainerEnvs` lê: sem projeto e pasta, stacks diferentes virariam um só.
    const label = (name: string) => `{{json (index .Config.Labels "com.docker.compose.${name}")}}`
    expect(checkoutContainerEnvsCommand(app, base)).toContain(`[${label('service')},{{json .Config.Env}},${label('project')},${label('project.working_dir')}]`)
    const found = ['raiz', 'link', 'subpasta', 'removida']
    expect(read(app, join(app, 'worktrees'))).toEqual(found)
    expect(read(join(base, 'link'), join(base, 'link/worktrees'))).toEqual(found)
    expect(read(app, base)).toEqual([...found, 'previa'])
    expect(read(join(base, 'nada'), base)).toBeUndefined()
    writeFileSync(join(base, 'rows'), '')
    expect(read(app, join(app, 'worktrees'))).toEqual([])
  })

  it('resolve os links simbólicos da pasta e acha o que sai dela por outro link', () => {
    const folder = join(root, 'links')
    mkdirSync(join(folder, 'dentro'), { recursive: true })
    symlinkSync(join(root, 'app'), join(folder, 'dentro', 'externo'))
    symlinkSync('dentro', join(folder, 'atalho'))
    symlinkSync('.', join(folder, 'raiz'))
    const read = () => parseConfigOutput(execFileSync('bash', ['-c', linksCommand], { cwd: folder, encoding: 'utf8' })).links
    expect(read()).toEqual({ 'dentro/externo': null, atalho: 'dentro', raiz: '' })
    const blocked = (source: string) =>
      checkIsolation({ config: { services: { app: { volumes: [{ type: 'bind', source: join(folder, source) }] } } }, links: read(), files: {}, mounts: { [join(folder, source)]: [] }, mountLinks: {}, worktreePath: folder, composeProject: 'x', fileEnv: {}, port: 1, production: [], productionFiles: [], databaseKeys: [], noDatabase: true, noProduction: true }).blockers.length > 0
    expect([blocked('atalho'), blocked('atalho/externo'), blocked('raiz/atalho/externo')]).toEqual([false, true, true])
    // Um nome que não cabe numa linha não pode esconder um destino de fora.
    symlinkSync(join(root, 'app'), join(folder, 'dois\nnomes'))
    expect(blocked('dentro')).toBe(true)
  })
})
