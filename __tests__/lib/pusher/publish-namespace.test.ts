import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Publicação do app no espaço de nomes da instância (OPE-226): `publishAppEvent`, `publishClientEvent` e
 * `publishToChannels` disparam no nome físico (`private-<ns>.<resto>`), não no nome lógico compartilhado
 * por todas as instâncias do mesmo Soketi. Banco `opex-test` do setup → espaço `132397eb5f`.
 */

const mocks = vi.hoisted(() => ({ trigger: vi.fn(async () => ({ status: 200 })) }))

vi.mock('@/lib/pusher/server', () => ({ isPusherServerConfigured: async () => true, pusher: { trigger: mocks.trigger } }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/integrations/runtime', () => ({}))
vi.mock('@nandobfer/integracoes/pusher/server', () => ({ getPusherPublicConfig: async () => ({ key: 'k', mode: 'host', url: 'wss://pusher.exemplo' }) }))

import { publishAppEvent, publishClientEvent, publishToChannels } from '@/lib/pusher/channels'
import { getPusherClientConfig } from '@/lib/pusher/public-config'

beforeEach(() => mocks.trigger.mockClear())

describe('publicação no espaço de nomes da instância', () => {
  it('publishAppEvent dispara no canal do app desta instância', async () => {
    await publishAppEvent('tasks-updated', { ids: ['t1'] })
    expect(mocks.trigger).toHaveBeenCalledWith(['private-132397eb5f.app'], 'tasks-updated', { ids: ['t1'] })
  })

  it('publishClientEvent dispara no canal do cliente desta instância', async () => {
    await publishClientEvent('c1', 'orcamentos-updated', { id: 'o1' })
    expect(mocks.trigger).toHaveBeenCalledWith(['private-132397eb5f.client-c1'], 'orcamentos-updated', { id: 'o1' })
  })

  it('publishToChannels prefixa cada canal e mantém os lotes de 100', async () => {
    const channels = Array.from({ length: 101 }, (_, i) => `private-client-c${i}`)
    await publishToChannels(channels, 'x', {})
    expect(mocks.trigger).toHaveBeenCalledTimes(2)
    const [first, second] = mocks.trigger.mock.calls.map((call) => (call as unknown as [string[]])[0])
    expect(first).toHaveLength(100)
    expect(first![0]).toBe('private-132397eb5f.client-c0')
    expect(second).toEqual(['private-132397eb5f.client-c100'])
  })

  it('o layout entrega ao navegador o mesmo espaço de nomes da publicação', async () => {
    expect(await getPusherClientConfig()).toEqual({ key: 'k', mode: 'host', url: 'wss://pusher.exemplo', namespace: '132397eb5f' })
  })
})
