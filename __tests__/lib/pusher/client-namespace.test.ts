// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Assinatura no espaço de nomes da instância (OPE-226): os hooks pedem o nome lógico (`private-app`) e o
 * cliente assina o nome físico que o layout recebeu do servidor (`PusherConfigBridge`), mantendo o
 * ref-count por nome lógico.
 */

const pusherMock = vi.hoisted(() => {
  const subscribe = vi.fn((name: string) => ({ name }))
  const unsubscribe = vi.fn()
  return { subscribe, unsubscribe, client: { subscribe, unsubscribe } }
})

vi.mock('pusher-js', () => ({ default: vi.fn(function () { return pusherMock.client }) }))

import { acquireChannel, configurePusherClient, releaseChannel } from '@/lib/pusher/client'

beforeEach(() => {
  pusherMock.subscribe.mockClear()
  pusherMock.unsubscribe.mockClear()
})

describe('acquireChannel/releaseChannel com espaço de nomes', () => {
  it('assina e solta o nome físico desta instância', () => {
    configurePusherClient({ key: 'k', mode: 'host', url: 'ws://localhost:6001', namespace: '4c5a2b52ca' })
    acquireChannel('private-app')
    expect(pusherMock.subscribe).toHaveBeenCalledWith('private-4c5a2b52ca.app')
    expect(pusherMock.subscribe).not.toHaveBeenCalledWith('private-app')

    acquireChannel('private-app')
    releaseChannel('private-app')
    expect(pusherMock.unsubscribe).not.toHaveBeenCalled()
    releaseChannel('private-app')
    expect(pusherMock.unsubscribe).toHaveBeenCalledTimes(1)
    expect(pusherMock.unsubscribe).toHaveBeenCalledWith('private-4c5a2b52ca.app')
  })

  it('o canal de status de uma integração também é o desta instância', () => {
    configurePusherClient({ namespace: '4c5a2b52ca' })
    acquireChannel('private-integration-smtp')
    expect(pusherMock.subscribe).toHaveBeenCalledWith('private-4c5a2b52ca.integration-smtp')
    releaseChannel('private-integration-smtp')
    expect(pusherMock.unsubscribe).toHaveBeenCalledWith('private-4c5a2b52ca.integration-smtp')
  })
})
