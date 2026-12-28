import { describe, expect, it } from 'vitest'
import { checkIsolation, databasesOf, type IsolationConfig, type IsolationInput } from '@/features/epics/branches/isolation'

/** Isolamento do ambiente de teste do épico (OPE-290): o que bloqueia e o que só avisa. */

const PROD = { MONGODB_URI: 'mongodb://u:segredo@mongodb:27017/app?authSource=admin', S3_BUCKET: 'arquivos', PORT: '3000' }
const config = (service: NonNullable<IsolationConfig['services']>[string] = {}, volumes?: IsolationConfig['volumes']): IsolationConfig => ({ services: { app: { ports: [{ published: '3170' }], ...service } }, volumes })
const check = (fields: Partial<IsolationInput> = {}) =>
  checkIsolation({
    config: config(), fileEnv: { MONGODB_URI: 'mongodb://u:p@mongodb:27017/app_teste' }, composeProject: 'app-env', worktreePath: '/srv/env', outsideLinks: [], port: 3170, envIgnored: true, production: [PROD],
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

  it('URI do Mongo sem nome usa `test`, como o driver', () => {
    expect(databasesOf({ A: 'mongodb://h:27017' }, [])).toMatchObject([{ name: 'test' }])
    expect(check({ fileEnv: { MONGO: 'mongodb://h' }, production: [{ MONGO: 'mongodb://h/' }] }).blockers).toHaveLength(1)
  })

  it('Redis compara endereço e índice', () => {
    const redis = (own: string, live: string) => check({ fileEnv: { R: own }, production: [{ R: live }] }).blockers.length
    expect(redis('redis://cache:6379/0', 'redis://cache')).toBe(1)
    expect(redis('redis://cache:6379/1', 'redis://cache')).toBe(0)
    expect(redis('redis://localhost:6379', 'redis://cache:6379')).toBe(1)
  })

  it('sem banco reconhecido, exige marcar a variável ou dizer que não usa', () => {
    expect(check({ fileEnv: { X: 'app' } }).blockers[0]).toContain('Nenhuma variável de banco')
    expect(check({ fileEnv: { X: 'app' }, noDatabase: true }).blockers).toEqual([])
    expect(check({ fileEnv: { BANCO: 'app' }, production: [{ BANCO: 'app' }], databaseKeys: ['BANCO'] }).blockers[0]).toContain('BANCO')
  })

  it('"não usa banco" não libera um banco igual ao da produção', () => {
    expect(check({ fileEnv: { MONGODB_URI: PROD.MONGODB_URI }, noDatabase: true }).blockers).toHaveLength(1)
  })

  it('produção não encontrada ou sem banco reconhecido bloqueia', () => {
    expect(check({ production: [] }).blockers[0]).toContain('produção não foi encontrada')
    expect(check({ production: [], noProduction: true }).blockers).toEqual([])
    expect(check({ production: [{ X: '1' }] }).blockers[0]).toContain('banco da produção não foi reconhecido')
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
    ['volume local apoiado em pasta da produção', config({}, { dados: { name: 'app-env_dados', driver: 'local', driver_opts: { type: 'none', o: 'bind', device: '/srv/app/dados' } } }), 'fora do ambiente'],
    ['volume em servidor de arquivos', config({}, { dados: { name: 'app-env_dados', driver_opts: { type: 'nfs', o: 'addr=10.0.0.9,rw', device: ':/dados' } } }), 'fora do ambiente'],
    ['volume com driver próprio', config({}, { dados: { name: 'app-env_dados', driver: 'rclone' } }), 'driver próprio'],
    ['volume com opção desconhecida', config({}, { dados: { name: 'app-env_dados', driver_opts: { device: '/srv/env/dados' } } }), 'fora do ambiente'],
    ['volumes de outro container', config({ volumes_from: ['container:app'] }), 'container de fora'],
    ['sem serviços', {}, 'não tem serviços'],
  ])('bloqueia %s', (_, value, text) => {
    expect(check({ config: value }).blockers.join(' ')).toContain(text)
  })

  it('aceita volume do próprio projeto e pasta de dentro do ambiente', () => {
    expect(check({ config: config({ volumes: [{ type: 'bind', source: '/srv/env/dados' }] }, { dados: { name: 'app-env_dados' } }) }).blockers).toEqual([])
  })

  it('volume apoiado em pasta do próprio ambiente ou em memória passa', () => {
    const volumes = { dados: { name: 'app-env_dados', driver: 'local', driver_opts: { type: 'none', o: 'bind', device: '/srv/env/dados' } }, cache: { name: 'app-env_cache', driver_opts: { type: 'tmpfs', device: 'tmpfs' } } }
    expect(check({ config: config({}, volumes) }).blockers).toEqual([])
  })

  it('link simbólico que sai do ambiente não conta como pasta de dentro', () => {
    const bind = config({ volumes: [{ type: 'bind', source: '/srv/env/dados/banco' }] })
    const volume = config({}, { dados: { name: 'app-env_dados', driver_opts: { type: 'none', o: 'bind', device: '/srv/env/dados' } } })
    for (const value of [bind, volume]) expect(check({ config: value, outsideLinks: ['dados'] }).blockers.join()).toContain('fora do ambiente')
    expect(check({ config: bind, outsideLinks: ['outros'] }).blockers).toEqual([])
  })

  it('.env fora do .gitignore bloqueia', () => {
    expect(check({ envIgnored: false }).blockers[0]).toContain('.gitignore')
  })
})

it('serviço igual ao da produção só avisa, pelo nome da variável', () => {
  const report = check({ fileEnv: { MONGODB_URI: 'mongodb://h/teste', S3_BUCKET: 'arquivos', PORT: '3000', SMTP_HOST: 'outro' } })
  expect(report).toEqual({ blockers: [], shared: ['S3_BUCKET'] })
})
