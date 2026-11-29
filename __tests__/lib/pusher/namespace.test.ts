import { afterEach, describe, expect, it } from 'vitest'
import { dbNameFromMongoUri, namespacedChannel, stripChannelNamespace } from '@/lib/pusher/namespace'
import { channelNamespaceFromMongoUri, serverChannel, serverChannelNamespace } from '@/lib/pusher/server-namespace'

/**
 * Espaço de nomes dos canais por instância (OPE-226): instâncias com bancos diferentes no mesmo Soketi
 * não recebem os eventos umas das outras.
 */

const ORIGINAL_URI = process.env.MONGODB_URI

afterEach(() => {
  process.env.MONGODB_URI = ORIGINAL_URI
})

describe('dbNameFromMongoUri', () => {
  it('extrai o banco de URIs com credenciais, opções, vários hosts e srv', () => {
    expect(dbNameFromMongoUri('mongodb://burgos:s3nh%40@mongodb:27017/opex?authSource=admin')).toBe('opex')
    expect(dbNameFromMongoUri('mongodb://alfredo:x@mongodb:27017/opex-alfredo?authSource=admin')).toBe('opex-alfredo')
    expect(dbNameFromMongoUri('mongodb+srv://u:p@cluster0.abc.mongodb.net/producao?retryWrites=true')).toBe('producao')
    expect(dbNameFromMongoUri('mongodb://h1:27017,h2:27018,h3/replica?replicaSet=rs0')).toBe('replica')
  })

  it('sem banco no caminho vale o padrão do driver; URI ausente ou inválida, null', () => {
    expect(dbNameFromMongoUri('mongodb://localhost:27017')).toBe('test')
    expect(dbNameFromMongoUri('mongodb://localhost:27017/?authSource=admin')).toBe('test')
    expect(dbNameFromMongoUri(undefined)).toBeNull()
    expect(dbNameFromMongoUri('')).toBeNull()
    expect(dbNameFromMongoUri('postgres://localhost/opex')).toBeNull()
  })
})

describe('channelNamespaceFromMongoUri', () => {
  it('bancos diferentes geram espaços diferentes; o mesmo banco (prévia e produção), o mesmo', () => {
    const owner = channelNamespaceFromMongoUri('mongodb://burgos:a@mongodb:27017/opex?authSource=admin')
    const alfredo = channelNamespaceFromMongoUri('mongodb://alfredo:b@mongodb:27017/opex-alfredo?authSource=admin')
    expect(owner).toBe('4c5a2b52ca')
    expect(alfredo).toBe('80c2df163c')
    expect(channelNamespaceFromMongoUri('mongodb://outro:c@localhost:27017/opex')).toBe(owner)
  })

  it('não expõe o nome do banco e fica vazio sem URI', () => {
    expect(channelNamespaceFromMongoUri('mongodb://h/opex-alfredo')).not.toContain('alfredo')
    expect(channelNamespaceFromMongoUri(undefined)).toBe('')
  })
})

describe('namespacedChannel e stripChannelNamespace', () => {
  it('prefixa o canal privado e volta ao nome lógico', () => {
    expect(namespacedChannel('private-app', 'abc')).toBe('private-abc.app')
    expect(namespacedChannel('private-integration-smtp', 'abc')).toBe('private-abc.integration-smtp')
    expect(stripChannelNamespace('private-abc.app', 'abc')).toBe('private-app')
    expect(stripChannelNamespace('private-abc.opex-c1-u1', 'abc')).toBe('private-opex-c1-u1')
  })

  it('canal de outra instância ou sem prefixo não tem nome lógico aqui', () => {
    expect(stripChannelNamespace('private-xyz.app', 'abc')).toBeNull()
    expect(stripChannelNamespace('private-app', 'abc')).toBeNull()
    expect(stripChannelNamespace('private-abc.', 'abc')).toBeNull()
  })

  it('espaço vazio não altera o nome', () => {
    expect(namespacedChannel('private-app', '')).toBe('private-app')
    expect(stripChannelNamespace('private-app', '')).toBe('private-app')
  })
})

describe('serverChannel', () => {
  it('usa o banco do MONGODB_URI desta instância', () => {
    process.env.MONGODB_URI = 'mongodb://u:p@mongodb:27017/opex-alfredo?authSource=admin'
    expect(serverChannelNamespace()).toBe('80c2df163c')
    expect(serverChannel('private-integration-smtp')).toBe('private-80c2df163c.integration-smtp')
    process.env.MONGODB_URI = 'mongodb://u:p@mongodb:27017/opex'
    expect(serverChannel('private-app')).toBe('private-4c5a2b52ca.app')
  })
})
