import { describe, expect, it } from 'vitest'
import { checkIsolation, databasesOf, type IsolationConfig, type IsolationInput } from '@/features/epics/branches/isolation'

/** Isolamento do ambiente de teste do épico (OPE-290): o que bloqueia e o que só avisa. */

const PROD = { MONGODB_URI: 'mongodb://u:segredo@mongodb:27017/app?authSource=admin', S3_BUCKET: 'arquivos', PORT: '3000' }
const config = (service: NonNullable<IsolationConfig['services']>[string] = {}, volumes?: IsolationConfig['volumes']): IsolationConfig => ({ services: { app: { ports: [{ published: '3170' }], ...service } }, volumes })
type Fields = Partial<Omit<IsolationInput, 'production'>> & { production?: Record<string, string>[] }
/** Por padrão, tudo que é montado por bind foi conferido no servidor. */
const allRead = (value: IsolationConfig) => Object.fromEntries(Object.values(value.services ?? {}).flatMap(({ volumes = [] }) => (volumes ?? []).map(({ source = '' }) => [source, [] as string[]])))
/** `production`: as variáveis de cada container. */
const check = ({ production = [PROD], ...fields }: Fields = {}) =>
  checkIsolation({
    config: config(), fileEnv: { MONGODB_URI: 'mongodb://u:p@mongodb:27017/app_teste' }, composeProject: 'app-env', worktreePath: '/srv/env', links: {}, files: {}, mounts: allRead(fields.config ?? {}), mountLinks: {}, port: 3170, production: production.map((env, index) => ({ name: `servico-${index} de app`, env })), productionFiles: [],
    databaseKeys: [], noDatabase: false, noProduction: false, ...fields,
  })

describe('banco', () => {
  it('banco de teste com outro nome no mesmo servidor passa', () => {
    expect(check()).toEqual({ blockers: [], shared: [] })
  })

  it.each([
    ['mesmo endereço', 'mongodb://u:p@mongodb:27017/app'],
    ['outro nome para o mesmo host', 'mongodb://localhost:27017/app'],
    ['conjunto de réplicas', 'mongodb://a:27017,b:27017/app?replicaSet=rs0'],
    ['maiúsculas', 'mongodb://mongodb:27017/APP'],
  ])('bloqueia o banco da produção: %s', (_, uri) => {
    const { blockers } = check({ fileEnv: { MONGODB_URI: uri } })
    expect(blockers).toHaveLength(1)
    expect(blockers[0]).toContain('MONGODB_URI')
    expect(blockers[0]).not.toContain('segredo')
  })

  it('o que o Compose injeta no serviço vale, mesmo com o .env certo', () => {
    expect(check({ config: config({ environment: { DATABASE_URL: PROD.MONGODB_URI } }) }).blockers[0]).toContain('DATABASE_URL')
  })

  it('banco da produção no build bloqueia, mesmo com o de teste no serviço', () => {
    const build = (args: Record<string, unknown>, fields: Fields = {}) => check({ config: config({ environment: { DATABASE_URL: 'mongodb://h/teste' }, build: { args } }), ...fields })
    const { blockers } = build({ DATABASE_URL: PROD.MONGODB_URI })
    expect(blockers).toHaveLength(1)
    expect(blockers[0]).toContain('DATABASE_URL (build.args')
    expect(blockers[0]).not.toContain('segredo')
    expect(build({ BANCO: 'app' }, { databaseKeys: ['BANCO'], production: [{ BANCO: 'app' }] }).blockers.join()).toContain('BANCO (build.args')
    expect(build({ DATABASE_URL: 'mongodb://h/teste', VERSAO: 1, VAZIO: null })).toEqual({ blockers: [], shared: [] })
    expect(build({ S3_BUCKET: 'arquivos' }).shared).toEqual(['S3_BUCKET'])
  })

  it('banco só no build não vale como banco do ambiente, e exige reconhecer o da produção', () => {
    const own = config({ build: { args: { DATABASE_URL: 'mongodb://h/teste' } } })
    expect(check({ config: own, fileEnv: {} }).blockers[0]).toContain('Nenhuma variável de banco')
    expect(check({ config: own, fileEnv: {}, noDatabase: true, production: [{ X: '1' }] }).blockers[0]).toContain('banco que a produção usa em execução não foi reconhecido')
  })

  it('URI do Mongo sem nome usa `test`, como o driver', () => {
    expect(databasesOf({ A: 'mongodb://h:27017' }, [])).toMatchObject([{ name: 'test' }])
    expect(check({ fileEnv: { MONGO: 'mongodb://h' }, production: [{ MONGO: 'mongodb://h/' }] }).blockers).toHaveLength(1)
  })

  it('Redis: só outro índice comprova que não é o da produção', () => {
    const redis = (own: string, live: string) => check({ fileEnv: { R: own }, production: [{ R: live }] }).blockers.length
    expect(redis('redis://cache:6379/0', 'redis://cache')).toBe(1)
    expect(redis('redis://cache:6379/1', 'redis://cache')).toBe(0)
    expect(redis('redis://localhost:6379', 'redis://cache:6379')).toBe(1)
    // Dois nomes na rede do Docker podem ser o mesmo container, e a porta publicada muda.
    expect(redis('redis://cache:6379/0', 'redis://redis:6379/0')).toBe(1)
    expect(redis('redis://cache:6380', 'redis://redis:6379?db=0')).toBe(1)
    for (const index of ['00', '0/', 'x']) expect(redis(`redis://cache:6379/${index}`, 'redis://redis:6379/0')).toBe(1)
    expect(redis('redis://cache:6379/1', 'redis://redis:6379/0')).toBe(0)
  })

  it.each([
    ['caminho e query diferentes', 'redis://cache:6379/1?db=0'],
    ['query sem caminho, que parte dos clientes ignora', 'redis://cache:6379?db=1'],
    ['query repetida', 'redis://cache:6379/1?db=1&db=0'],
    ['parâmetro database', 'redis://cache:6379/1?database=0'],
    ['barra no meio do índice', 'redis://cache:6379/1/0'],
  ])('Redis com índice que depende do cliente bloqueia: %s', (_, uri) => {
    const live = { MONGODB_URI: PROD.MONGODB_URI, REDIS_URL: 'redis://redis:6379/0' }
    const own = { MONGODB_URI: 'mongodb://h/teste' }
    const { blockers } = check({ fileEnv: { ...own, REDIS_URL: uri }, production: [live] })
    expect(blockers).toHaveLength(1)
    expect(blockers[0]).toContain('REDIS_URL depende do cliente')
    expect(check({ fileEnv: own, config: config({ build: { args: { REDIS_URL: uri } } }), production: [live] }).blockers.join()).toContain('REDIS_URL (build.args')
  })

  it('Redis com caminho e query iguais passa, e a produção ambígua conta por todos os índices', () => {
    const redis = (own: string, live: string) => check({ fileEnv: { R: own }, production: [{ R: live }] }).blockers.length
    expect(redis('redis://cache:6379/1?db=1&protocol=3#x', 'redis://redis:6379/0')).toBe(0)
    for (const index of [0, 1]) expect(redis(`redis://cache:6379/${index}`, 'redis://redis:6379/1?db=0')).toBe(1)
    expect(redis('redis://cache:6379/2', 'redis://redis:6379/1?db=0')).toBe(0)
  })

  it.each([
    ['dbname', 'postgresql://app@postgres/teste?dbname=producao'],
    ['database', 'postgres://app@postgres/teste?sslmode=require&database=producao'],
    ['dbname sem caminho, que parte dos clientes ignora', 'postgresql://app@postgres?dbname=teste'],
    ['dbname repetido', 'postgresql://app@postgres/teste?dbname=teste&dbname=producao'],
    ['MySQL', 'mysql://app@mysql/teste?database=producao'],
  ])('SQL com nome de banco que depende do cliente bloqueia: %s', (_, uri) => {
    const { blockers } = check({ fileEnv: { DATABASE_URL: uri }, production: [{ DATABASE_URL: 'postgresql://app@postgres/producao' }] })
    expect(blockers).toHaveLength(1)
    expect(blockers[0]).toContain('DATABASE_URL depende do cliente')
  })

  it('Postgres: compara o banco efetivo dos dois lados', () => {
    const sql = (own: string, live: string) => check({ fileEnv: { D: own }, production: [{ D: live }] }).blockers.length
    expect(sql('postgresql://app@postgres/teste?dbname=teste&sslmode=require', 'postgresql://app@postgres/producao')).toBe(0)
    for (const name of ['producao', 'antigo']) expect(sql(`postgresql://app@postgres/${name}`, 'postgresql://app@postgres/antigo?dbname=producao')).toBe(1)
    // Sem nome na URL, o libpq usa o do usuário.
    expect(sql('postgresql://app:senha@postgres', 'postgresql://postgres/app')).toBe(1)
    expect(sql('postgresql://postgres?user=app', 'postgresql://postgres/app')).toBe(1)
    expect(sql('postgresql://teste:senha@postgres', 'postgresql://postgres/app')).toBe(0)
  })

  it('banco reconhecido só no build da produção não vale pelo que ela usa em execução', () => {
    const fields = { production: [{ BANCO_HOST: 'postgres' }], productionFiles: [{ MONGODB_URI: 'mongodb://h/outro' }] }
    expect(check(fields).blockers.join()).toContain('em execução não foi reconhecido')
    // Só os arquivos da produção não dizem o banco em uso; quem marca que ela não existe ainda não pode usar o banco deles.
    expect(check({ ...fields, production: [] }).blockers.join()).toContain('Nenhum container da produção')
    expect(check({ ...fields, production: [], noProduction: true }).blockers).toEqual([])
    expect(check({ production: [], productionFiles: [{ X: 'mongodb://h/app_teste' }], noProduction: true }).blockers.join()).toContain('Banco igual')
    expect(check({ ...fields, production: [{ MONGODB_URI: 'mongodb://h/app' }] }).blockers).toEqual([])
    expect(check({ productionFiles: [{ X: 'mongodb://h/app_teste' }] }).blockers[0]).toContain('Banco igual')
  })

  it('PGHOST e PGUSER sem PGDATABASE são o banco com o nome do usuário', () => {
    const live = { PGHOST: 'postgres', PGUSER: 'app' }
    expect(check({ fileEnv: { D: 'postgresql://app@postgres/app' }, production: [live] }).blockers[0]).toContain('Banco igual')
    // Outro banco reconhecido, no .env ou em outro serviço, não esconde este.
    expect(check({ fileEnv: { D: 'postgresql://app@postgres/app' }, production: [PROD, live] }).blockers[0]).toContain('Banco igual')
    expect(check({ fileEnv: live, production: [{ D: 'postgresql://postgres/app' }] }).blockers[0]).toContain('PGUSER')
    expect(check({ fileEnv: { ...live, PGDATABASE: 'teste' }, production: [live] }).blockers).toEqual([])
  })

  it.each([
    ['PGSERVICE com host e usuário', { PGHOST: 'postgres', PGUSER: 'app', PGSERVICE: 'principal' }],
    ['PGSERVICE vale mais que PGDATABASE', { PGHOST: 'postgres', PGDATABASE: 'outro', PGSERVICE: 'principal' }],
    ['PGSERVICE sozinho', { PGSERVICE: 'principal' }],
    ['service na URL', { D: 'postgresql://app@postgres?service=principal' }],
  ])('banco que vem do arquivo de serviços do Postgres bloqueia dos dois lados: %s', (_, env) => {
    const own = { D: 'postgresql://app@postgres/producao' }
    const text = 'vem do arquivo de serviços'
    for (const fields of [
      { fileEnv: own, production: [env] },
      // Outro banco reconhecido na produção não esconde este, nem marcar a variável.
      { fileEnv: own, production: [PROD, env], databaseKeys: ['PGSERVICE'] },
      { fileEnv: own, production: [PROD], productionFiles: [env] },
      { fileEnv: env, production: [PROD] },
      { fileEnv: { ...own, ...env }, production: [PROD] },
      { config: config({ build: { args: env } }), production: [PROD] },
    ]) {
      const { blockers } = check(fields)
      expect(blockers).toHaveLength(1)
      expect(blockers[0]).toContain(text)
    }
  })

  it('nome escrito na URL vale mais que o service dela, e projeto sem banco não depende do serviço da produção', () => {
    const live = { D: 'postgresql://app@postgres/producao?service=principal' }
    expect(check({ fileEnv: { D: 'postgresql://app@postgres/teste?service=principal' }, production: [live] }).blockers).toEqual([])
    expect(check({ fileEnv: { D: 'postgresql://app@postgres/producao' }, production: [live] }).blockers[0]).toContain('Banco igual')
    expect(check({ fileEnv: {}, noDatabase: true, production: [{ PGSERVICE: 'principal' }] }).blockers).toEqual([])
  })

  it('sem banco reconhecido, exige marcar a variável ou dizer que não usa', () => {
    expect(check({ fileEnv: { X: 'app' } }).blockers[0]).toContain('Nenhuma variável de banco')
    expect(check({ fileEnv: { X: 'app' }, noDatabase: true }).blockers).toEqual([])
    expect(check({ fileEnv: { BANCO: 'app' }, production: [{ BANCO: 'app' }], databaseKeys: ['BANCO'] }).blockers[0]).toContain('BANCO')
  })

  it('"não usa banco" não libera um banco igual ao da produção', () => {
    expect(check({ fileEnv: { MONGODB_URI: PROD.MONGODB_URI }, noDatabase: true }).blockers).toHaveLength(1)
  })

  it('o banco de um serviço não vale pelo de outro, nem no mesmo stack', () => {
    const web = (env: Record<string, string>) => check({ production: [env, { MONGODB_URI: 'mongodb://h/metricas' }] }).blockers
    expect(web({ PATH: '/bin' })).toEqual([expect.stringContaining('não foi reconhecido em servico-0 de app, e não dá')])
    expect(web({ DATABASE_NAME: 'app_teste' })[0]).toContain('Banco igual')
    expect(web({ DATABASE_NAME: 'app' })).toEqual([])
    expect(check({ production: [PROD, { X: 'mongodb://h/app_teste' }] }).blockers[0]).toContain('Banco igual')
  })

  it('proxy que declara não usar banco passa, inclusive com o mesmo Compose no teste', () => {
    const proxy = { OPEX_SEM_BANCO: '1' }
    const own = { services: { ...config().services, proxy: { environment: proxy } } }
    expect(check({ production: [PROD, proxy], config: own }).blockers).toEqual([])
    // A declaração não é um banco: não serve como o do teste nem esconde o que a mesma produção mostra.
    expect(check({ production: [PROD, proxy], config: own, fileEnv: {} }).blockers[0]).toContain('Nenhuma variável de banco')
    expect(check({ production: [{ ...proxy, URL: 'mongodb://h/app_teste' }] }).blockers[0]).toContain('Banco igual')
  })

  it('banco que se chama mesmo "nenhum" é comparado como qualquer outro', () => {
    const live = { DATABASE_HOST: 'mongodb', DATABASE_NAME: 'nenhum' }
    expect(check({ production: [live], fileEnv: { MONGODB_URI: 'mongodb://mongodb/nenhum' } }).blockers).toEqual([expect.stringContaining('Banco igual ao da produção em MONGODB_URI')])
    expect(check({ production: [PROD], fileEnv: { DATABASE_NAME: 'nenhum' } }).blockers).toEqual([])
    expect(check({ production: [live] }).blockers).toEqual([])
    expect(check({ production: [{ OPEX_SEM_BANCO: '0' }] }).blockers[0]).toContain('não foi reconhecido')
  })

  it('produção não encontrada ou sem banco reconhecido bloqueia', () => {
    expect(check({ production: [] }).blockers[0]).toContain('Nenhum container da produção')
    expect(check({ production: [], noProduction: true }).blockers).toEqual([])
    expect(check({ production: [{ X: '1' }] }).blockers[0]).toContain('banco que a produção usa em execução não foi reconhecido')
  })
})

describe('Compose', () => {
  it.each<[string, IsolationConfig, string]>([
    ['container_name fixo', config({ container_name: 'app' }), 'container_name'],
    ['rede do host', config({ network_mode: 'host' }), 'rede do host'],
    ['outra porta', config({ ports: [{ published: 3000 }] }), 'porta 3000'],
    ['pasta de fora', config({ volumes: [{ type: 'bind', source: '/srv/env/../producao' }] }), 'fora do ambiente'],
    ['pasta com o mesmo prefixo', config({ volumes: [{ type: 'bind', source: '/srv/env-producao' }] }), 'fora do ambiente'],
    ['volume externo', config({}, { dados: { external: true } }), 'externo'],
    ['volume de nome fixo', config({}, { dados: { name: 'app_dados' } }), 'nome fixo'],
    ['volume local apoiado em pasta da produção', config({}, { dados: { name: 'app-env_dados', driver: 'local', driver_opts: { type: 'none', o: 'bind', device: '/srv/app/dados' } } }), 'driver_opts'],
    ['volume apoiado em pasta do ambiente, que sai com a versão', config({}, { dados: { name: 'app-env_dados', driver: 'local', driver_opts: { type: 'none', o: 'bind', device: '/srv/env/dados' } } }), 'volume comum do Docker'],
    ['volume em servidor de arquivos', config({}, { dados: { name: 'app-env_dados', driver_opts: { type: 'nfs', o: 'addr=10.0.0.9,rw', device: ':/dados' } } }), 'driver_opts'],
    ['volume com driver próprio', config({}, { dados: { name: 'app-env_dados', driver: 'rclone' } }), 'driver próprio'],
    ['volume "em memória" que monta pasta da produção', config({}, { dados: { name: 'app-env_dados', driver_opts: { type: 'tmpfs', o: 'bind', device: '/srv/app/dados' } } }), 'driver_opts'],
    ['volume "em memória" que monta pasta do ambiente, apagada ao encerrar', config({}, { dados: { name: 'app-env_dados', driver_opts: { type: 'tmpfs', o: 'size=1g,rbind', device: '/srv/env/dados' } } }), 'driver_opts'],
    ['volume em memória por driver_opts', config({}, { cache: { name: 'app-env_cache', driver_opts: { type: 'tmpfs', device: 'tmpfs' } } }), 'tmpfs do serviço'],
    ['volume com opção desconhecida', config({}, { dados: { name: 'app-env_dados', driver_opts: { device: '/srv/env/dados' } } }), 'driver_opts'],
    ['volumes de outro container', config({ volumes_from: ['container:app'] }), 'container de fora'],
    ['sem serviços', {}, 'não tem serviços'],
  ])('bloqueia %s', (_, value, text) => {
    expect(check({ config: value }).blockers.join(' ')).toContain(text)
  })

  it('aceita volume do próprio projeto e pasta de dentro do ambiente', () => {
    expect(check({ config: config({ volumes: [{ type: 'bind', source: '/srv/env/dados' }] }, { dados: { name: 'app-env_dados' } }) }).blockers).toEqual([])
  })

  it('volume comum e tmpfs do serviço passam', () => {
    const volumes = { dados: { name: 'app-env_dados', driver: 'local', driver_opts: {} } }
    expect(check({ config: config({ volumes: [{ type: 'tmpfs' }] }, volumes) }).blockers).toEqual([])
  })

  it('link simbólico que sai do ambiente não conta como pasta de dentro', () => {
    const bind = config({ volumes: [{ type: 'bind', source: '/srv/env/dados/banco' }] })
    expect(check({ config: bind, links: { dados: null } }).blockers.join()).toContain('fora do ambiente')
    expect(check({ config: bind, links: { outros: null } }).blockers).toEqual([])
  })

  it.each<[string, string, boolean]>([
    ['link de dentro que leva a outro link para fora', '/srv/env/atalho/externo/banco', false],
    ['`..` vale a partir do destino do link', '/srv/env/atalho/../sub/externo', false],
    ['`..` depois do link sai da raiz', '/srv/env/raiz/../env/dados', false],
    ['link de dentro para pasta de dentro', '/srv/env/atalho/dados', true],
    ['a própria raiz', '/srv/env', true],
  ])('segue os links como o servidor: %s', (_, source, allowed) => {
    const links = { atalho: 'config/sub', 'config/sub/externo': null, raiz: '' }
    expect(check({ config: config({ volumes: [{ type: 'bind', source }] }), links }).blockers.length === 0).toBe(allowed)
  })
})

it('serviço igual ao da produção só avisa, pelo nome da variável', () => {
  const report = check({ fileEnv: { MONGODB_URI: 'mongodb://h/teste', S3_BUCKET: 'arquivos', PORT: '3000', SMTP_HOST: 'outro' } })
  expect(report).toEqual({ blockers: [], shared: ['S3_BUCKET'] })
})

describe('secrets e configs', () => {
  const FORA = '/srv/segredos/uri'
  const secret = (origin: NonNullable<IsolationConfig['secrets']>[string] | undefined, fields: Fields = {}) =>
    check({ config: { ...config({ secrets: [{ source: 'uri' }] }), secrets: origin === undefined ? {} : { uri: origin } }, ...fields }).blockers

  it.each([
    ['arquivo de fora', { file: FORA }, 'fora do ambiente de teste'],
    ['arquivo com o mesmo prefixo', { file: '/srv/env-producao/uri' }, 'fora do ambiente de teste'],
    ['link do repositório que sai dele', { file: '/srv/env/link/uri' }, 'fora do ambiente de teste'],
    ['externo', { external: true } as object, 'não confere'],
    ['driver', { file: '/srv/env/uri', driver: 'cofre' }, 'não confere'],
    ['template_driver', { file: '/srv/env/uri', template_driver: 'golang' }, 'não confere'],
    ['sem origem', undefined, 'não confere'],
    ['variável que não é do teste', { environment: 'URI_REAL' }, 'URI_REAL'],
  ])('bloqueia, mesmo com o banco de teste na variável: %s', (_, origin, text) => {
    const blockers = secret(origin, { links: { link: null } })
    expect(blockers).toEqual([expect.stringContaining(text)])
    expect(blockers[0]).toContain('O secret uri do serviço app')
    expect(blockers[0]).not.toContain('/srv/')
  })

  it('arquivo do repositório e variável do teste passam; o que nenhum serviço usa não conta', () => {
    expect(secret({ file: '/srv/env/teste/uri' }, { files: { '/srv/env/teste/uri': 'mongodb://app:p@h/app_teste\n' } })).toEqual([])
    expect(secret({ environment: 'MONGODB_URI' })).toEqual([])
    expect(check({ config: { ...config(), secrets: { sobra: { file: FORA } } } }).blockers).toEqual([])
  })

  describe('conteúdo de um arquivo do repositório', () => {
    const FILE = '/srv/env/teste/uri'
    const content = (text: string, fields: Fields = {}) => secret({ file: FILE }, { files: { [FILE]: text }, ...fields })

    it.each([
      ['URI', 'mongodb://u:segredo@h/app\n'],
      ['.env', 'TEMA=escuro\nURL="mongodb://h/app"\n'],
      ['URI com escape do JSON', '{"url":"mongodb:\\/\\/h\\/%61pp"}'],
      ['nome do banco em .env', 'DATABASE_NAME=app'],
    ])('conexão da produção bloqueia: %s', (_, text) => {
      expect(content(text)).toEqual([expect.stringContaining('Banco igual ao da produção em secret uri')])
    })

    it.each([
      ['só o nome', 'app\n'],
      ['JSON', '{"mongo":{"host":"h","name":"\\u0061pp"}}'],
      ['YAML', 'mongo:\n  database: App\n'],
      ['conexão do libpq', 'host=h dbname=app'],
      ['esquema que o Opex não conhece', 'postgresql+psycopg2://u:segredo@h/app'],
      ['depois de uma URI de teste', 'url=mongodb://h/app_teste;database=app'],
    ])('nome do banco da produção bloqueia: %s', (_, text) => {
      const blockers = content(text)
      expect(blockers).toEqual([expect.stringContaining('O conteúdo de secret uri cita o nome do banco da produção')])
      expect(blockers[0]).not.toContain('segredo')
    })

    it.each([
      ['JSON', '{"host":"mongodb","database":"123"}'],
      ['JSON com número', '{"host":"mongodb","database":123}'],
      ['JSON sem dizer que é banco', '{"host":"mongodb","name":"123"}'],
      ['JSON dentro de JSON', '{"config":"{\\"database\\":\\"123\\"}"}'],
      ['YAML', 'mongo:\n  host: h\n  name: 123\n'],
      ['lista de variáveis', 'env:\n  - name: DATABASE_NAME\n    value: 123\n'],
      ['TOML', '[database]\nhost = "h"\nname = "123"\n'],
      ['conexão do libpq', 'host=h dbname=123'],
      ['só o nome', '123\n'],
      ['formato que o Opex não conhece', 'h:5432:123:u:p'],
    ])('nome de banco só com números é comparado como outro qualquer: %s', (_, text) => {
      const production = [{ DATABASE_NAME: '123' }]
      expect(content(text, { production })).toEqual([expect.stringContaining('cita o nome do banco da produção')])
      expect(content(text.replace('123', '124'), { production })).toEqual([])
    })

    it('número igual ao nome do banco em campo que não escolhe banco passa', () => {
      expect(content('{"port":123,"db":{"host":"123","port":123,"poolSize":123,"name":"teste"}}', { production: [{ DATABASE_NAME: '123' }] })).toEqual([])
    })

    it.each([
      ['Nginx', 'server {\n  listen 80;\n  server_name app; # banco app\n  location / {\n    proxy_pass http://backend;\n    proxy_set_header Host app;\n  }\n}\n'],
      ['Nginx numa linha', 'server { server_name app; location / { proxy_pass http://app; } }'],
      ['Caddy', 'app {\n  reverse_proxy app:3000\n}\n'],
      ['HAProxy', 'frontend web\n  bind *:80\n  default_backend app\nbackend app\n  server app app:3000 check\n'],
      ['Traefik', 'http:\n  routers:\n    app:\n      rule: Host(`app`)\n      service: app\n'],
      ['JSON', '{"title":"app","database":{"host":"app","user":"app","appName":"app","database":"app_teste"}}'],
      ['serviços em YAML', 'services:\n  - name: app\n    host: app\n    port: 80\n'],
      ['opções da conexão', '{"url":"mongodb://h/app_teste?authSource=app&appName=app","fila":"amqp://app:p@app/app"}'],
      ['.env', 'APP_NAME=app\nDB_HOST=app\nDB_USER=app\nDB_NAME=app_teste\n'],
    ])('nome do banco em campo que não escolhe banco passa: %s', (_, text) => {
      expect(content(text)).toEqual([])
    })

    it.each([
      ['Nginx que passa o banco adiante', 'server {\n  server_name site;\n  fastcgi_param DB_NAME app;\n  proxy_pass http://backend;\n}\n'],
      ['Nginx com variável', 'server { server_name site; set $db_name "app"; proxy_pass http://backend; }'],
      ['Lua no Nginx', 'server { server_name site; content_by_lua_block { db:connect{host="h",database="app"} } }'],
      ['argumento', '{"command":["migrar","--database","app"]}'],
      ['serviço com usuário e senha', '{"services":[{"host":"h","user":"u","password":"p","name":"app"}]}'],
      ['tabela do TOML', 'db = { host = "h", name = "app" }'],
      ['XML com dois-pontos', '<conexao nome="app" obs="a: b">\n'],
      ['chave dentro de databases', '{"databases":{"app":{"host":"h"}}}'],
      ['driver do Go', 'DSN_LEITURA=u:p@tcp(h:3306)/app'],
      ['esquema desconhecido num campo comum', '{"endereco":"postgresql+psycopg2://u:p@h/app"}'],
      ['query de um endereço da web', '{"consulta":"http://clickhouse:8123/?database=app"}'],
      ['arquivo dentro do arquivo', 'data:\n  app.ini: |\n    [mongo]\n    name=app\n'],
      ['formato que o Opex não conhece', 'USE app;\nSELECT 1;\n'],
    ])('campo que escolhe o banco da produção bloqueia: %s', (_, text) => {
      expect(content(text)).toEqual([expect.stringContaining('cita o nome do banco da produção')])
    })

    it.each([
      ['usuário numa conexão do libpq', 'host=h user=app'],
      ['seção do Postgres', '{"postgres":{"host":"h","user":"app"}}'],
      ['seção sem nome de banco', '{"connection":{"host":"postgres","user":"app"}}'],
      ['objeto solto', '{"host":"postgres","username":"app","password":"p"}'],
      ['só usuário e senha', '{"connection":{"user":"app","password":"p"}}'],
      ['credenciais num objeto próprio', 'conexao:\n  host: postgres\n  credentials:\n    username: app\n'],
      ['nome do banco vazio', '{"connection":{"host":"postgres","user":"app","database":""}}'],
      ['nome do banco nulo em YAML', 'connection:\n  host: postgres\n  user: app\n  database: ~\n'],
      ['name, que pode ser só um rótulo', '{"connection":{"name":"principal","host":"postgres","user":"app"}}'],
      ['name dentro de postgres', '{"postgres":{"name":"principal","host":"postgres","user":"app"}}'],
      ['name com ponto', 'postgres.name=principal\npostgres.host=h\npostgres.user=app\n'],
      ['nome da conexão', 'DB_CONNECTION_NAME=principal\nDB_HOST=h\nDB_USER=app\n'],
      ['mapa com etiqueta do YAML', 'connection: !Connection\n  host: postgres\n  user: app\n'],
      ['banco de outra conexão', 'REPORTS_DB_HOST=h\nREPORTS_DB_USER=app\nDB_NAME=app_teste\n'],
      ['URL sem o banco', '{"url":"jdbc:postgresql://h:5432/","user":"app"}'],
      ['lista de variáveis', 'env:\n  - name: PGHOST\n    value: h\n  - name: PGUSER\n    value: app\n'],
    ])('conexão sem o nome do banco usa o do usuário e bloqueia: %s', (_, text) => {
      expect(content(text)).toEqual([expect.stringContaining('tem uma conexão sem o nome do banco')])
      expect(content(text.replace('app', 'outro'))).toEqual([])
    })

    it.each([
      ['banco de teste ao lado', '{"connection":{"host":"app","user":"app","database":"app_teste"}}'],
      ['banco fora das credenciais', '{"host":"h","database":"app_teste","credentials":{"user":"app","password":"p"}}'],
      ['banco na URL', '{"url":"jdbc:postgresql://h:5432/app_teste","user":"app","password":"p"}'],
      ['lista de variáveis', 'env:\n  - name: DB_USER\n    value: app\n  - name: DB_NAME\n    value: app_teste\n'],
      ['e-mail', '{"smtp":{"host":"h","port":587,"user":"app","password":"p"}}'],
      ['e-mail em .env', 'MAIL_HOST=h\nMAIL_USERNAME=app\nMAIL_PASSWORD=p\n'],
      ['login da aplicação', 'ADMIN_USER=app\nADMIN_PASSWORD=p\n'],
      ['MySQL', '{"mysql":{"host":"h","user":"app"}}'],
      ['usuário do Nginx', 'user app;\nhttp { server { server_name site; location / { proxy_pass http://b; } } }'],
    ])('usuário igual ao banco da produção passa: %s', (_, text) => {
      expect(content(text)).toEqual([])
    })

    it.each([
      ['.env', 'APP_NAME=app\nPGDATABASE=${APP_NAME}\n'],
      ['.env sem chaves', 'APP_NAME=app\nPGDATABASE=$APP_NAME\n'],
      ['valor padrão', 'DB_NAME=${NOME:-teste}\n'],
      ['JSON', '{"connection":{"host":"h","database":"${APP_NAME}"}}'],
      ['JSON dentro de JSON', '{"config":"{\\"database\\":\\"${APP_NAME}\\"}"}'],
      ['YAML', 'mongo:\n  name: "{{ nome }}"\n'],
      ['usuário na query', 'APP_NAME=app\nTARGET="postgresql://postgres?user=${APP_NAME}"\n'],
      ['usuário na query, com barra e outro no endereço', 'TARGET=postgresql://outro@postgres/?sslmode=disable&user=${APP_NAME}'],
      ['usuário na query de um esquema desconhecido', '{"alvo":"postgresql+psycopg2://h?user=${APP_NAME}"}'],
      ['servidor na query', 'TARGET=postgresql://?host=${SERVIDOR}'],
      ['banco vazio no mapa com etiqueta', 'database: !Connection\n  host: h\n  database: ""\n'],
      ['query inteira', 'TARGET=postgresql://postgres/app_teste?${OPCOES}'],
      ['lista com etiqueta do YAML', 'mongo:\n  name: !Join ["", [ap, p]]\n'],
      ['mapa com etiqueta do YAML', 'database: !Escolher\n  partes: [ap, p]\n'],
      ['name montado por etiqueta', 'conexao:\n  host: h\n  name: !Join ["", [ap, p]]\n'],
      ['etiqueta com URL de documentação', "database: !env {variable: APP_NAME, docs: 'https://docs.example.org/config'}\n"],
      ['etiqueta só com database', 'database: !env {database: APP_NAME}\n'],
      ['etiqueta com URI de banco num detalhe', "database: !env {schema: 'postgres://h/app_teste'}\n"],
      ['etiqueta com URL da web em url', "database: !env {url: 'https://docs.example.org/config'}\n"],
      ['etiqueta com URI de banco num campo auxiliar', "database: !env {variable: APP_NAME, exemplo: 'postgres://h/app_teste'}\n"],
      ['etiqueta com banco num campo auxiliar', 'database: !env {variable: APP_NAME, database: app_teste, host: h}\n'],
      ['etiqueta com o acompanhamento em outro nível', "database: !env {variable: APP_NAME, extra: {host: h, database: app_teste}}\n"],
      ['etiqueta dentro de outra', 'conexao: !Connection\n  host: h\n  database: !env APP_NAME\n'],
      ['etiqueta reaproveitada', 'nome: &n !env APP_NAME\nmongo:\n  name: *n\n'],
      ['etiqueta do Python', 'database: !!python/object/apply:os.getenv [APP_NAME]\n'],
      ['etiqueta do YAML', 'mongo:\n  name: !env APP_NAME\n'],
      ['INI', '[database]\nname = %(nome)s\n'],
      ['Windows', 'DB_NAME=%APP_NAME%'],
      ['comando', 'DB_NAME=$(cat /run/nome)'],
      ['caminho da URI', 'URL=mongodb://h/${APP_NAME}'],
      ['URI inteira', 'DATABASE_URL=${OUTRA}'],
      ['servidor sem o banco', 'URL=mongodb://${SERVIDOR}'],
      ['usuário no lugar do banco', '{"connection":{"host":"h","user":"${APP_NAME}"}}'],
      ['conexão do libpq', 'host=h dbname=${APP_NAME}'],
      ['driver do Go', 'DSN=u:p@tcp(h:3306)/${APP_NAME}'],
      ['esquema desconhecido', '{"endereco":"postgresql+psycopg2://u:p@h/${APP_NAME}"}'],
      ['Nginx', 'server { server_name site; fastcgi_param DB_NAME ${NOME}; proxy_pass http://b; }'],
      ['script', 'set -e\nexport PGDATABASE="${NOME}"\nmigrar\n'],
      ['módulo JavaScript', 'module.exports = {\n  database: process.env.NOME,\n}\n'],
    ])('referência no campo que escolhe o banco bloqueia: %s', (_, text) => {
      const blockers = content(text)
      expect(blockers).toEqual([expect.stringContaining('O banco em secret uri depende de uma referência (como ${VARIAVEL})')])
      expect(blockers[0]).not.toContain('NOME')
    })

    it.each([
      ['usuário, senha e servidor da URI', 'DATABASE_URL=postgres://${USUARIO}:${SENHA}@${SERVIDOR}/app_teste'],
      ['modelo na URI', 'DATABASE_URL=postgres://{{ usuario }}:{{ senha }}@h/app_teste'],
      ['conexão do libpq', 'DATABASE_DSN=host=${H} user=${U} password=${P} dbname=app_teste'],
      ['driver do Go', 'DATABASE_DSN=${U}:${P}@tcp(h:3306)/app_teste'],
      ['campos ao lado do banco', '{"database":{"host":"${H}","user":"${U}","password":"${P}","database":"app_teste"}}'],
      ['usuário na query, com o banco no caminho', 'TARGET=postgresql://postgres/app_teste?user=${U}'],
      ['usuário na query, com o banco nela', '{"alvo":"postgresql+psycopg2://h?user=${U}&dbname=app_teste"}'],
      ['mapa etiquetado com o banco na URL', 'database: !Connection\n  url: postgres://h/app_teste\n'],
      ['referência numa lista com etiqueta', 'titulo: !Join ["${SITE}", novo]\n'],
      ['mapa etiquetado com o banco de teste', 'postgres: !Connection\n  host: !env H\n  user: !env U\n  database: app_teste\n'],
      ['mapa etiquetado com detalhes da conexão', 'database: !Connection\n  driver: pg\n  host: h\n  database: app_teste\n  sslmode: require\n  pool_size: 5\n'],
      ['etiqueta em campo que não escolhe banco', 'titulo: !Join ["", [site, novo]]\nidioma: !env IDIOMA\n'],
      ['campo que não escolhe banco', 'TEMA=${TEMA}\nSITE=https://${DOMINIO}/app\n'],
      ['log do Nginx', 'log_format j \'{"user":"$remote_user","host":"$host"}\';\nserver { server_name $host; location / { proxy_pass http://b; } }'],
    ])('referência fora do nome do banco passa: %s', (_, text) => {
      expect(content(text)).toEqual([])
    })

    it.each([
      ['mapa', 'connection: !Connection\n  host: postgres\n  database: app\n'],
      ['mapa numa lista', 'conexoes:\n  - !Connection {host: postgres, database: app}\n'],
      ['mapa com prefixo próprio', '%TAG !e! tag:exemplo.com,2000:\n---\nconnection: !e!Connection {host: postgres, database: app}\n'],
      ['lista', 'connection: !Connection [postgres, app]\n'],
      ['texto', 'connection: !Connection "host=postgres dbname=app"\n'],
      ['etiqueta com nome de banco', 'principal: !Database app\n'],
    ])('conteúdo com etiqueta própria do YAML é lido: %s', (_, text) => {
      expect(content(text)).toEqual([expect.stringContaining('cita o nome do banco da produção')])
      expect(content(text.replace('app', 'app_teste'))).toEqual([])
    })

    it('referência na query da URI bloqueia, junto com o aviso de nome fora do caminho', () => {
      expect(content('URL=postgres://h/teste?dbname=${APP_NAME}')).toEqual([expect.stringContaining('depende do cliente que lê a URL'), expect.stringContaining('depende de uma referência')])
    })

    it('base por referência com o banco da produção no fim bloqueia', () => {
      expect(content('{"url":"${BASE}/app"}')).toEqual([expect.stringContaining('cita o nome do banco da produção')])
      expect(content('{"url":"${BASE}/app_teste"}')).toEqual([])
    })

    it('índice do Redis por referência bloqueia só quando a produção usa Redis', () => {
      const text = '{"redis":{"host":"h","db":"${INDICE}"}}'
      expect(content(text, { production: [{ REDIS_URL: 'redis://h/0', DATABASE_NAME: 'app' }] })).toEqual([expect.stringContaining('depende de uma referência')])
      expect(content(text)).toEqual([])
      expect(content('FILA=redis://:${SENHA}@h:6379/1', { production: [{ REDIS_URL: 'redis://h/0', DATABASE_NAME: 'app' }] })).toEqual([])
    })

    it.each(['aB+9', '${', '{{', '$(', 'a=', 'a@', '${a}'])('arquivo grande com %s repetido é lido sem travar', (piece) => {
      const started = performance.now()
      content(`CERTIFICADO=${piece.repeat(64_000 / piece.length)}`)
      expect(performance.now() - started).toBeLessThan(2_000)
    })

    it('arquivo grande sem espaços é lido sem travar', () => {
      const started = performance.now()
      expect(content(`CERTIFICADO=${'aB+9'.repeat(16_000)}`)).toEqual([])
      expect(performance.now() - started).toBeLessThan(2_000)
    })

    it('variável marcada pelo dono escolhe o banco também no arquivo', () => {
      expect(content('{"ACERVO":"app"}')).toEqual([])
      expect(content('{"ACERVO":"app"}', { databaseKeys: ['ACERVO'] })).toEqual([expect.stringContaining('cita o nome do banco da produção')])
    })

    it('usuário, servidor e endereço da web com o mesmo nome do banco não bloqueiam', () => {
      expect(content('url=mongodb://app:p@app:27017/app_teste\nsite=http://app:3000/app\nsenha=x9-app-2')).toEqual([])
    })

    it('Redis compara o índice, sem confundir com outros números', () => {
      const production = [{ REDIS_URL: 'redis://h/0', DATABASE_NAME: 'app' }]
      expect(content('redis://h:6379/0', { production })).toEqual([expect.stringContaining('Banco igual ao da produção em secret uri')])
      expect(content('redis://h:6379/1\ntentativas=0', { production })).toEqual([])
      expect(content('{"redis":{"host":"h","db":0}}', { production })).toEqual([expect.stringContaining('secret uri')])
      expect(content('{"redis":{"host":"h","db":1,"maxRetries":0},"porta":0}', { production })).toEqual([])
    })

    it('serviço do Postgres e arquivo que não pôde ser lido bloqueiam', () => {
      expect(content('PGSERVICE=principal')).toEqual([expect.stringContaining('secret uri vem do arquivo de serviços')])
      expect(secret({ file: FILE })).toEqual([expect.stringContaining('O secret uri do serviço app não pôde ser lido')])
    })
  })

  describe('arquivo montado por bind', () => {
    const DIR = '/srv/env/teste'
    const FILE = `${DIR}/migration.yml`
    const mount = (text: string, { source = FILE, path = FILE, ...fields }: Fields & { source?: string; path?: string } = {}) =>
      check({ config: config({ volumes: [{ type: 'bind', source }] }), files: { [path]: text }, ...fields }).blockers

    it.each([
      ['campo', 'database: app\nhost: h\n', 'O conteúdo de arquivo teste/migration.yml cita o nome do banco da produção'],
      ['URI', 'url: mongodb://u:segredo@h/app\n', 'Banco igual ao da produção em arquivo teste/migration.yml'],
      ['referência', 'database: ${APP_NAME}\n', 'O banco em arquivo teste/migration.yml depende de uma referência'],
      ['etiqueta', "database: !env {variable: APP_NAME, docs: 'https://docs.example.org/config'}\n", 'O banco em arquivo teste/migration.yml depende de uma referência'],
    ])('com a conexão da produção bloqueia, sozinho ou numa pasta: %s', (_, text, problem) => {
      for (const source of [FILE, DIR, '/srv/env']) {
        const blockers = mount(text, { source })
        expect(blockers).toEqual([expect.stringContaining(problem)])
        expect(blockers[0]).not.toMatch(/segredo|\/srv\//)
      }
    })

    it('com o banco de teste, sem banco ou fora do que é montado passa', () => {
      expect(mount('database: app_teste\nhost: h\n')).toEqual([])
      expect(mount('server { listen 80; server_name app; location / { proxy_pass http://backend; } }')).toEqual([])
      expect(mount('database: app\n', { path: '/srv/env/teste/migration.yml.antigo' })).toEqual([])
      expect(mount('database: app\n', { source: DIR, path: '/srv/env/teste-2/x.yml' })).toEqual([])
    })

    it('página conta pelos campos e pela URI de banco, não pelo nome solto', () => {
      expect(mount('<div id="app">app</div>', { source: DIR, path: `${DIR}/index.html` })).toEqual([])
      expect(mount('<p>mongodb://h/app</p>', { source: DIR, path: `${DIR}/index.html` })).toEqual([expect.stringContaining('Banco igual ao da produção')])
      expect(mount('<div id="app">app</div>', { source: DIR, path: `${DIR}/index.tpl` })).toEqual([expect.stringContaining('cita o nome do banco')])
    })

    const page = (text: string, name = 'migration.md') => mount(text, { source: DIR, path: `${DIR}/${name}` })
    const CITES = 'cita o nome do banco'
    it.each([
      ['arquivo todo', 'host: h\ndatabase: app\n', CITES],
      ['cabeçalho YAML', '---\nhost: h\ndatabase: app\n---\n\n# Migração\n\nTexto: livre, com vírgula\n', CITES],
      ['cabeçalho com CRLF e BOM', '\uFEFF---\r\nconexao:\r\n  database: app\r\n---\r\n# Migração\r\n', CITES],
      ['cabeçalho TOML', '+++\n[banco]\nnome = "app"\n+++\nTexto\n', CITES],
      ['cabeçalho em formato não reconhecido', '---\nliga em app\n---\nTexto\n', CITES],
      ['cabeçalho depois de BOM e linha vazia', '\uFEFF\n---\nliga em app\n---\nTexto\n', CITES],
      ['etiqueta', '---\ndatabase: !env APP_NAME\n---\nTexto\n', 'depende de uma referência'],
      ['referência', '---\ndatabase: ${APP_NAME}\n---\nTexto\n', 'depende de uma referência'],
      ['referência no meio do texto', 'Migrador\n<b>x</b> database=${APP_NAME}\n', 'depende de uma referência'],
      ['URI com referência', '# x\n\npostgresql://h/${APP_NAME}\n', 'depende de uma referência'],
      ['usuário sem o banco', '# x\n\n```yaml\nhost: h\n\nuser: app\n```\n', 'usa o nome do usuário'],
      ['parágrafo', '# x\n\n    host: h\n    user: app\n\nfim\n', 'usa o nome do usuário'],
      ['parágrafo com CRLF', '# x\r\n\r\n    host: h\r\n    user: app\r\n\r\nfim\r\n', 'usa o nome do usuário'],
      ['depois do cabeçalho', '+++\na = 1\n+++\npostgres:\n\n  principal: app\n', CITES],
      ['bloco de código', '# x\n\n```yaml\npostgres:\n\n  principal: app\n```\n', CITES],
      ['JSON em script', '<html><script type="application/json">{"postgres":\n{"principal":"app"}}</script></html>', CITES],
      ['comentário', '<!--\npostgres:\n  principal: app\n-->\n<p>x</p>\n', CITES],
      ['elemento', '<svg><database>app</database></svg>', CITES],
      ['atributos', '<svg><property name="database" value="app"/></svg>', CITES],
      ['atributos na outra ordem', '<svg><add value="app" key="database"/></svg>', CITES],
      ['campo no meio do texto', 'Migrador\n<b>x</b> database=app\n', CITES],
      ['conexão de outro esquema', '# x\n\nUse sqlanywhere://h/app agora\n', CITES],
    ])('extensão de documentação não dispensa os campos: %s', (_, text, problem) => {
      for (const name of ['migration.md', 'x.html', 'x.css', 'x.svg']) expect(page(text, name)).toEqual([expect.stringContaining(problem)])
    })

    it.each([
      ['cabeçalho com o banco de teste', '---\ntitle: app\ndatabase: app_teste\n---\nO app roda em https://exemplo.org/app\n'],
      ['texto', '# app\n\nInstale o app: abra `app` e informe user: x, port: 80 e id: app.\n\n- app\n'],
      ['campos de linhas distantes', '# x\n\nAbra <b>host: h</b>, a: b: c\n\noutro texto\n\nEntre com <b>user: app</b>, a: b: c\n'],
      ['página', '<!doctype html><html><head><meta name="application-name" content="app"><title>app</title></head><body><form user="x" port="1"><div id="app" class="app"></div></form></body></html>'],
      ['estilo', '.app { color: red; --nome: app }\n#app::before { content: "app" }\n'],
      ['imagem', '<svg xmlns="http://www.w3.org/2000/svg"><g id="app"><text>app</text></g></svg>'],
    ])('nome solto numa página passa: %s', (_, text) => {
      for (const name of ['x.md', 'x.html', 'x.css', 'x.svg']) expect(page(text, name)).toEqual([])
    })

    const TOML = 'database = """\napp"""\n'
    it.each([
      ['texto em várias linhas', TOML],
      ['com aspas simples e CRLF', "database = '''\r\napp'''\r\n"],
      ['linha continuada', 'database = """\\\n   app"""\n'],
      ['numa tabela em linha', 'conexao = { database = """\napp""" }\n'],
      ['chave entre aspas', '"database" = """\napp"""\n'],
      ['ao lado de um inteiro grande', `limite = 9007199254740993\n${TOML}`],
      ['no cabeçalho', `+++\n${TOML}+++\n# Migração\n`],
      ['num bloco de código', `# Migração\n\n\`\`\`toml\n${TOML}\`\`\`\n`],
    ])('TOML com o valor em outra linha é lido mesmo numa página: %s', (_, text) => {
      expect(page(text)).toEqual([expect.stringContaining(CITES)])
      expect(page(text.replace('app', 'app_teste'))).toEqual([])
    })

    it('TOML é comparado pelos campos, e o texto puro de um número também conta', () => {
      expect(mount('servidor = """\napp"""\ndatabase = "app_teste"\n')).toEqual([])
      expect(mount('# app\ntitulo = [\n  "app",\n]\n[banco]\nnome = "app_teste"\n')).toEqual([])
      // Sem nenhum campo, não dá para dizer que é TOML.
      expect(mount('# app\n')).toEqual([expect.stringContaining(CITES)])
      expect(mount('[banco]\nnome=1e3\n', { production: [{ DATABASE_NAME: '1e3' }] })).toEqual([expect.stringContaining(CITES)])
    })

    const URL_TOML = 'url = """postgresql://migrator@db/\\\n  app"""\n'
    it.each([
      ['TOML com a linha continuada', URL_TOML],
      ['TOML com CRLF', URL_TOML.replaceAll('\n', '\r\n')],
      ['TOML com BOM', `\uFEFF${URL_TOML}`],
      ['TOML com escape', 'url = "postgresql://migrator@db/\\U00000061pp"\n'],
      ['TOML com aspas escapadas ao lado', `titulo = "\\u0022"\n${URL_TOML}`],
      ['TOML com o servidor em outra linha', 'url = """mongodb://\\\n  h/app"""\n'],
      ['YAML com a linha continuada', 'url: "postgresql://migrator@db/\\\n  app"\n'],
      ['YAML com escape', 'url: "postgresql://migrator@db/\\x61pp"\n'],
      ['YAML com espaço numa chave entre aspas', '"log level": info\nurl: "postgresql://migrator@db/\\x61pp"\n'],
      ['YAML com espaço numa chave sem aspas', 'log level: info\nurl: "postgresql://migrator@db/\\x61pp"\n'],
      ['YAML com a URL sob a chave com espaço', '"banco principal":\n  - "postgresql://migrator@db/\\x61pp"\n'],
      ['YAML só com o texto', '"postgresql://migrator@db/\\x61pp"\n'],
      ['Nginx, com o ponto e vírgula da diretiva', 'server {\n  server_name site;\n  location / {\n    fastcgi_param MIGRATION_URL postgresql://migrator@db/app;\n  }\n}\n'],
      ['Nginx numa linha', 'server { server_name site; fastcgi_param MIGRATION_URL postgresql://migrator@db/app; }'],
      ['Nginx dentro de YAML', 'data:\n  nginx.conf: |\n    server_name site;\n    fastcgi_param MIGRATION_URL postgresql://migrator@db/app;\n'],
      ['YAML dentro de YAML', 'data:\n  x.yml: |\n    url: "postgresql://migrator@db/\\\n      app"\n'],
      ['YAML em linha dentro de YAML', `x: '{url: "postgresql://migrator@db/\\x61pp"}'\n`],
    ])('URL é comparada como a aplicação a recebe: %s', (_, text) => {
      const SAME = [expect.stringContaining('Banco igual ao da produção em ')]
      expect(mount(text)).toEqual(SAME)
      expect(secret({ file: FILE }, { files: { [FILE]: text } })).toEqual(SAME)
      const other = text.replace(/app(?=["\r\n;]*)|(?<=61)pp/, '$&_teste')
      expect(other).not.toBe(text)
      expect(mount(other)).toEqual([])
    })

    it.each([
      ['entre aspas', 'fastcgi_param MIGRATION_URL "postgresql://migrator@db/app;teste";'],
      ['entre aspas simples', "fastcgi_param MIGRATION_URL 'postgresql://migrator@db/app;teste';"],
      ['numa variável de banco', 'fastcgi_param DATABASE_URL "postgresql://migrator@db/app;teste";'],
      ['depois de uma aspa escapada', 'fastcgi_param MIGRATION_URL "a\\" postgresql://migrator@db/app;teste";'],
      ['escapado, numa variável de banco', 'fastcgi_param DATABASE_URL postgresql://migrator@db/app\\;teste;'],
      ['escapado, sem aspas', 'fastcgi_param MIGRATION_URL postgresql://migrator@db/app\\;teste;'],
      ['num script', 'content_by_lua_block { u="postgresql://migrator@db/app;teste" }'],
      ['chave entre aspas', 'fastcgi_param MIGRATION_URL "postgresql://migrator@db/app{teste";'],
    ])('o que faz parte do argumento do Nginx não encerra a diretiva: %s', (_, directive) => {
      const conf = (value: string) => `server {\n  server_name teste.exemplo;\n  ${value}\n}\n`
      expect(mount(conf(directive))).toEqual([])
      expect(mount(conf(directive.replace(/app(?:\\?;|\{)teste/, 'app')))).toEqual([expect.stringContaining('Banco igual ao da produção em ')])
    })

    it.each([
      ['aspa solta no meio da palavra', "set $a it's; URL set $b it's;"],
      ['aspa sem par', 'set $a "x; URL'],
      ['aspa que só fecha em outra linha', 'set $a "x;\n  URL\n  set $b y";'],
      ['texto entre aspas antes', 'set $a "x;y"; URL set $b "z";'],
      ['barra escapada antes do ponto e vírgula', 'set $a x\\\\; URL'],
    ])('a diretiva seguinte continua conferida: %s', (_, text) => {
      const conf = (name: string) => `server_name site;\n${text.replace('URL', `fastcgi_param U postgresql://migrator@db/${name};`)}\n`
      expect(mount(conf('app'))).toEqual([expect.stringContaining('Banco igual ao da produção em ')])
      expect(mount(conf('app_teste'))).toEqual([])
    })

    it('numa variável de banco, os campos e os nomes separados por ponto e vírgula continuam conferidos', () => {
      for (const value of ['sqlserver://outro;database=app', 'app;outro', 'postgresql://outro/x;dbname=app', 'mysql://outro/app;ssl=true']) {
        expect(mount(`server_name site;\nfastcgi_param DATABASE_URL "${value}";\n`)).toHaveLength(1)
      }
    })

    it.each([
      ['entre aspas', '"postgresql://migrator@db/app;teste"', 'app;teste'],
      ['chave entre aspas', '"postgresql://migrator@db/app{teste"', 'app{teste'],
      ['com mais de um', '"postgresql://migrator@db/app;teste;b"', 'app;teste;b'],
      ['com espaço codificado', '"postgresql://migrator@db/app;teste%20b"', 'app;teste b'],
      ['com query', '"postgresql://migrator@db/app;teste?sslmode=require"', 'app;teste'],
      ['escapado', 'postgresql://migrator@db/app\\;teste', 'app\\;teste'],
    ])('o nome com ponto e vírgula só é igual a ele mesmo: %s', (_, url, name) => {
      for (const variable of ['DATABASE_URL', 'MIGRATION_URL']) {
        const conf = `server_name site;\nfastcgi_param ${variable} ${url};\n`
        const against = (database: string) => mount(conf, { production: [{ DATABASE_NAME: database }] })
        for (const other of [name.replace(/\\?[;{]/g, '-'), 'app', 'teste', 'b']) expect(against(other)).toEqual([])
        expect(against(name)).toEqual([expect.stringContaining('Banco igual ao da produção em ')])
      }
    })

    it('depois do nome com ponto e vírgula, o campo que escolhe outro banco continua conferido', () => {
      for (const url of ['postgresql://outro/x;y;dbname=app', 'postgresql://outro/x;y?dbname=app']) {
        expect(mount(`server_name site;\nfastcgi_param DATABASE_URL "${url}";\n`)).not.toEqual([])
      }
    })

    it('texto com muitas linhas em branco não é relido uma vez por linha', () => {
      const start = performance.now()
      expect(mount(`Aviso${'\n'.repeat(20_000)}fim`)).toEqual([])
      expect(performance.now() - start).toBeLessThan(3_000)
    })

    it('chave YAML com espaço não esconde os outros campos', () => {
      const LEVEL = '"log level": info\n'
      for (const read of [mount, page]) {
        expect(read(`${LEVEL}database: "\\x61pp"\n`)).toEqual([expect.stringContaining(CITES)])
        expect(read(`${LEVEL}database: "\\x61pp_teste"\n`)).toEqual([])
        expect(read(`${LEVEL}database: !env APP_NAME\n`)).toHaveLength(1)
      }
    })

    it('aspas escapadas não impedem a leitura dos campos', () => {
      const text = 'titulo = "\\u0022"\ndatabase = """a\\\n  pp"""\n'
      expect(mount(text)).toEqual([expect.stringContaining(CITES)])
      expect(mount(text.replace('pp', 'pp_teste'))).toEqual([])
    })

    it('URL em várias linhas também é lida numa página, e as outras regras da URL valem para ela', () => {
      for (const text of [URL_TOML, `+++\n${URL_TOML}+++\n# Migração\n`, `# Migração\n\n\`\`\`toml\n${URL_TOML}\`\`\`\n`]) {
        expect(page(text)).toEqual([expect.stringContaining('Banco igual ao da produção')])
        expect(page(text.replace('app', 'app_teste'))).toEqual([])
      }
      expect(mount('url = """postgresql://m@db/\\\n?service=principal"""\n')).toEqual([expect.stringContaining('vem do arquivo de serviços')])
      expect(mount('url = """postgresql://m@db/x?\\\ndbname=y"""\n')).toEqual([expect.stringContaining('depende do cliente que lê a URL')])
      const production = [{ REDIS_URL: 'redis://h/2', DATABASE_NAME: 'app' }]
      expect(mount('url = """redis://h/\\\n2"""\n', { production })).toEqual([expect.stringContaining('Banco igual ao da produção')])
      expect(mount('url = """redis://h/\\\n3"""\n', { production })).toEqual([])
    })

    it('página montada com outro nome no container é lida como o que ela é lá', () => {
      const PAGE = `${DIR}/migration.md`
      const text = 'liga em app\n'
      const as = (target: string, source = PAGE, body = text) => check({ config: config({ volumes: [{ type: 'bind', source, target }] }), files: { [PAGE]: body } }).blockers
      for (const target of ['/etc/app/migration.toml', '/etc/app/migration']) expect(as(target)).toEqual([expect.stringContaining(CITES)])
      for (const target of ['/etc/app/migration.md', '/srv/www/index.HTML']) expect(as(target)).toEqual([])
      expect(as('/etc/app', DIR)).toEqual([])
      expect(as('/etc/app/migration.toml', PAGE, TOML)).toEqual([expect.stringContaining(CITES)])
      expect(as('/etc/app/migration.toml', PAGE, TOML.replace('app', 'app_teste'))).toEqual([])
      // O cabeçalho continua valendo, mesmo que o resto do arquivo não seja de um formato conhecido.
      expect(as('/etc/app/migration.yml', PAGE, '---\ndatabase: !env NOME\n---\nTexto, livre\n')).toEqual([expect.stringContaining('depende de uma referência')])
      expect(as('/etc/app/migration.yml', PAGE, '---\ndatabase: app_teste\n---\n# Migração do app\n')).toEqual([])
    })

    it('link com outro nome também muda como a página é lida', () => {
      const linked = (mountLinks: Record<string, string>) =>
        check({
          config: config({ volumes: [{ type: 'bind', source: DIR, target: '/etc/app' }] }),
          files: { [`${DIR}/doc.md`]: 'liga em app\n' },
          mountLinks: Object.fromEntries(Object.entries(mountLinks).map(([path, target]) => [`${DIR}/${path}`, target])),
        }).blockers
      expect(linked({ 'migration.toml': 'doc.md' })).toEqual([expect.stringContaining('arquivo teste/doc.md')])
      expect(linked({ 'migration.toml': 'outro.md', 'outro.md': '/etc/app/doc.md' })).toEqual([expect.stringContaining('arquivo teste/doc.md')])
      expect(linked({ 'outro.md': 'doc.md', 'x.toml': 'a.yml' })).toEqual([])
    })

    it('página feita para travar a leitura é conferida em pouco tempo', () => {
      const start = performance.now()
      for (const piece of ['<a name="b" ', 'name="a" ', '<!--', '```\n', 'a = """\n', 'a=[']) page(`<a ${piece.repeat(65_000 / piece.length)}`, 'x.html')
      expect(performance.now() - start).toBeLessThan(5000)
    })

    describe('link dentro da pasta montada', () => {
      const linked = (mountLinks: Record<string, string>, volumes: object[] = [], service: object = {}) =>
        check({ config: config({ volumes: [{ type: 'bind', source: DIR, target: '/etc/app' }, ...volumes], ...service }), mountLinks: Object.fromEntries(Object.entries(mountLinks).map(([path, target]) => [`${DIR}/${path}`, target])) }).blockers
      const LOST = [expect.stringMatching(/O serviço app monta teste, e dentro do container estes links .*: teste\/x\. Troque/)]

      it.each([
        ['acima da montagem', '../migration.yml'],
        ['sai e volta', '../app/a.yml'],
        ['absoluto da imagem', '/etc/migration.yml'],
        ['caminho do servidor', `${DIR}/a.yml`],
        ['pasta de nome parecido', '/etc/app-2/a.yml'],
        ['para ele mesmo', 'x'],
      ])('que sai dela ou não termina bloqueia: %s', (_, target) => expect(linked({ x: target })).toEqual(LOST))

      it.each([
        ['irmão', 'a.yml'],
        ['acima, ainda dentro', 'sub/../a.yml'],
        ['absoluto dentro dela', '/etc/app/a.yml'],
      ])('que fica nela passa: %s', (_, target) => expect(linked({ x: target })).toEqual([]))

      it('segue os links do caminho, e a pasta de cima é a do destino', () => {
        expect(linked({ x: 'pasta/a.yml', pasta: 'sub' })).toEqual([])
        expect(linked({ x: 'pasta/a.yml', pasta: '/opt/imagem' })).toEqual([expect.stringContaining('teste/x, teste/pasta.')])
        expect(linked({ x: 'pasta/../a.yml', pasta: '/etc/app' })).toEqual(LOST)
      })

      it('que cai em outra montagem vale pelo que ela é', () => {
        const file = { type: 'bind', source: FILE, target: '/etc/migration.yml' }
        expect(linked({ x: '/etc/migration.yml' }, [file])).toEqual([])
        // Montado sozinho, o arquivo já é o destino do link que ele era no projeto.
        expect(linked({ x: '/etc/migration.yml', 'migration.yml': '../fora' }, [file])).toEqual([expect.stringContaining(': teste/migration.yml. Troque')])
        expect(linked({ x: 'dados/a.yml' }, [{ type: 'volume', source: 'dados', target: '/etc/app/dados' }])).toEqual(LOST)
        const secret = { secrets: [{ source: 'uri', target: '/run/secrets/uri' }] }
        expect(check({ config: { ...config({ volumes: [{ type: 'bind', source: DIR, target: '/etc/app' }], ...secret }), secrets: { uri: { file: `${DIR}/uri` } } }, files: { [`${DIR}/uri`]: 'mongodb://h/app_teste' }, mountLinks: { [`${DIR}/x`]: '/run/secrets/uri' } }).blockers).toEqual([])
      })

      it('fora do que é montado não conta', () => {
        expect(check({ config: config({ volumes: [{ type: 'bind', source: DIR, target: '/etc/app' }] }), mountLinks: { '/srv/env/teste-2/x': '../y' } }).blockers).toEqual([])
      })
    })

    it('o que não foi conferido bloqueia com orientação', () => {
      const blockers = mount('', { source: DIR, mounts: { [DIR]: ['a', 'b', 'c', 'd'].map((name) => `${DIR}/${name}`) } })
      expect(blockers).toEqual([expect.stringMatching(/O serviço app monta teste, .*teste\/a, teste\/b, teste\/c e mais 1 .*secrets ou configs/)])
      expect(mount('', { mounts: {} })).toEqual([expect.stringContaining('não foi possível conferir a conexão em teste/migration.yml')])
      expect(mount('', { source: '/srv/env', mounts: {} })).toEqual([expect.stringContaining('monta a raiz do projeto')])
    })

    it('URI num arquivo montado não vale como banco do ambiente', () => {
      expect(mount('url: mongodb://h/app_teste\n', { fileEnv: {} })).toEqual([expect.stringContaining('Nenhuma variável de banco')])
    })
  })

  it('vale para o build e para configs', () => {
    expect(check({ config: { ...config({ build: { secrets: [{ source: 'uri' }] } }), secrets: { uri: { file: FORA } } } }).blockers).toEqual([expect.stringContaining('secret uri')])
    expect(check({ config: { ...config({ configs: [{ source: 'uri' }] }), configs: { uri: { file: FORA } } } }).blockers).toEqual([expect.stringContaining('config uri')])
  })

  it('conexão escrita no conteúdo de um config entra na comparação', () => {
    const inline = (content: string) => check({ config: { ...config({ configs: [{ source: 'conf' }] }), configs: { conf: { content } } } }).blockers
    expect(inline('tema=escuro\nurl="mongodb://u:segredo@h/app"\n')).toEqual([expect.stringContaining('Banco igual ao da produção em config conf')])
    expect(inline('tema=escuro\nurl="mongodb://h/app_teste"\n')).toEqual([])
  })
})
