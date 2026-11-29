/** @vitest-environment happy-dom */
import React, { type ReactNode } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IntegrationHealthDto, IntegrationListItemDto } from '@nandobfer/integracoes/modules/core/dto'
import { framerMotionMock } from '../../helpers/framer-motion'

/**
 * Regra do status na lista de integrações (OPE-226), para as duas origens (Biblioteca e Próprio):
 * `ok` → Conectado (verde), `error` → Falha na conexão (vermelho), `unknown` → Ainda não verificado (neutro).
 * O status ao vivo chega pelo canal da integração NO ESPAÇO DE NOMES DESTA INSTÂNCIA: a lista assina só os
 * canais `private-<ns>.integration-<id>` desta instância (os de outra instância no mesmo Soketi nunca
 * chegam) e um teste bem-sucedido publicado ali deixa a bolinha verde sem recarregar.
 */

const pusherMock = vi.hoisted(() => {
  const handlers = new Map<string, Map<string, (data: unknown) => void>>()
  const channelFor = (name: string) => ({
    bind: (event: string, handler: (data: unknown) => void) => {
      const byEvent = handlers.get(name) ?? new Map()
      byEvent.set(event, handler)
      handlers.set(name, byEvent)
    },
    unbind: (event: string) => handlers.get(name)?.delete(event),
  })
  const subscribe = vi.fn((name: string) => channelFor(name))
  const unsubscribe = vi.fn()
  return { handlers, subscribe, unsubscribe, client: { subscribe, unsubscribe, connection: { state: 'connected', bind: vi.fn(), unbind: vi.fn() } } }
})

vi.mock('pusher-js', () => ({ default: vi.fn(function () { return pusherMock.client }) }))
vi.mock('next/link', () => ({ default: ({ children, ...props }: { children: ReactNode }) => <a {...props}>{children}</a> }))
vi.mock('framer-motion', () => framerMotionMock())

import { IntegrationsProvider } from '@nandobfer/integracoes/react'
import { IntegrationList } from '@nandobfer/integracoes/modules/react/central/IntegrationList'
import { integrationsRegistry } from '@/features/integrations/registry/definitions'
import { acquireChannel, configurePusherClient, isPusherClientAvailable, releaseChannel } from '@/lib/pusher/client'

/** Espaço de nomes do banco `opex` (o Opex do dono); o do `opex-alfredo` é `80c2df163c`. */
const NS = '4c5a2b52ca'

const item = (id: string, source: IntegrationListItemDto['source'], health: IntegrationHealthDto): IntegrationListItemDto => ({
  id,
  name: id,
  description: `Descrição de ${id}`,
  source,
  health,
  configured: true,
})

const ITEMS: IntegrationListItemDto[] = [
  item('smtp', 'library', { status: 'ok', message: 'SMTP pronto', checkedAt: '2026-11-29T04:00:00.000Z', source: 'scheduler' }),
  item('gotenberg', 'library', { status: 'error', message: 'Gotenberg fora do ar', checkedAt: '2026-11-29T04:00:00.000Z', source: 'scheduler' }),
  item('pusher', 'library', { status: 'unknown' }),
  item('evolution-api', 'app', { status: 'ok', message: 'Evolution conectada', checkedAt: '2026-11-29T04:00:00.000Z', source: 'scheduler' }),
  item('builder_machine', 'app', { status: 'error', message: 'Túnel fechado', checkedAt: '2026-11-29T04:00:00.000Z', source: 'scheduler' }),
  item('engramind', 'app', { status: 'unknown' }),
]

function renderList() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const api = { get: vi.fn(async () => ({ data: { data: ITEMS } })) }
  const realtime = { isAvailable: isPusherClientAvailable, acquire: acquireChannel, release: releaseChannel, useConnectionState: () => 'connected' as const }
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <IntegrationsProvider registry={integrationsRegistry} api={api as never} realtime={realtime as never}>
        {children}
      </IntegrationsProvider>
    </QueryClientProvider>
  )
  return render(<IntegrationList />, { wrapper })
}

const dotOf = (id: string) => screen.getByText(id, { selector: 'a span span' }).closest('li')!.querySelector('[data-status]')!

beforeEach(() => {
  pusherMock.handlers.clear()
  pusherMock.subscribe.mockClear()
  configurePusherClient({ key: 'k', mode: 'host', url: 'ws://localhost:6001', namespace: NS })
  window.history.replaceState(null, '', '/integracoes')
})

describe('IntegrationList — status por origem (OPE-226)', () => {
  it.each([
    ['library', 'smtp', 'ok', 'Conectado', 'bg-emerald-500'],
    ['library', 'gotenberg', 'error', 'Falha na conexão', 'bg-red-500'],
    ['library', 'pusher', 'unknown', 'Ainda não verificado', 'bg-slate-400'],
    ['app', 'evolution-api', 'ok', 'Conectado', 'bg-emerald-500'],
    ['app', 'builder_machine', 'error', 'Falha na conexão', 'bg-red-500'],
    ['app', 'engramind', 'unknown', 'Ainda não verificado', 'bg-slate-400'],
  ])('%s · %s: %s → %s', async (_source, id, status, label, color) => {
    renderList()
    await screen.findByText('smtp', { selector: 'a span span' })
    const dot = dotOf(id)
    expect(dot.getAttribute('data-status')).toBe(status)
    expect(dot.getAttribute('aria-label')).toBe(label)
    expect(dot.querySelector(`.${color}`)).not.toBeNull()
    // Só verde é verde e só vermelho é vermelho: o neutro não pinta de falha.
    for (const other of ['bg-emerald-500', 'bg-red-500', 'bg-slate-400'].filter((c) => c !== color)) {
      expect(dot.querySelector(`.${other}`)).toBeNull()
    }
  })
})

describe('IntegrationList — status ao vivo no espaço de nomes da instância (OPE-226)', () => {
  it('assina só os canais desta instância, nunca o nome compartilhado nem o de outra instância', async () => {
    renderList()
    await screen.findByText('smtp', { selector: 'a span span' })
    await waitFor(() => expect(pusherMock.subscribe).toHaveBeenCalledTimes(ITEMS.length))
    const names = pusherMock.subscribe.mock.calls.map(([name]) => name)
    expect([...names].sort()).toEqual(ITEMS.map((i) => `private-${NS}.integration-${i.id}`).sort())
    expect(names).not.toContain('private-integration-smtp')
    expect(names.some((name) => name.startsWith('private-80c2df163c.'))).toBe(false)
  })

  it.each([
    ['library', 'gotenberg'],
    ['app', 'builder_machine'],
  ])('%s · %s: teste bem-sucedido publicado no canal desta instância deixa a bolinha verde sem recarregar', async (_source, id) => {
    renderList()
    await screen.findByText('smtp', { selector: 'a span span' })
    expect(dotOf(id).getAttribute('data-status')).toBe('error')
    const channel = `private-${NS}.integration-${id}`
    await waitFor(() => expect(pusherMock.handlers.get(channel)?.get('status-updated')).toBeTruthy())

    act(() => {
      pusherMock.handlers.get(channel)!.get('status-updated')!({
        id,
        checking: false,
        health: { status: 'ok', message: 'Teste ok', checkedAt: '2026-11-29T05:00:00.000Z', source: 'manual', checking: false },
      })
    })

    await waitFor(() => expect(dotOf(id).getAttribute('data-status')).toBe('ok'))
    expect(dotOf(id).getAttribute('aria-label')).toBe('Conectado')
    expect(dotOf(id).querySelector('.bg-emerald-500')).not.toBeNull()
    expect(dotOf(id).querySelector('.bg-red-500')).toBeNull()
  })
})
