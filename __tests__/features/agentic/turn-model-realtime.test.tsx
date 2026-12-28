/** @vitest-environment happy-dom */
import React from 'react'
import { act, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { useAgenticRealtime, useWorkbenchByTask } from '@/features/agentic/hooks/useAgentic'

const channel = vi.hoisted(() => ({ bind: vi.fn(), unbind: vi.fn(), get: vi.fn() }))
vi.mock('@/lib/pusher/client', () => ({ acquireChannel: () => channel, releaseChannel: vi.fn(), isPusherClientAvailable: () => true }))
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api: { get: channel.get } }))

function OpenWorkbench() {
  useAgenticRealtime()
  const { data } = useWorkbenchByTask('t1')
  return <span>{data?.turnModel?.model}</span>
}

it('a consolidação atualiza a mesa aberta mesmo com uma leitura do turno anterior em andamento', async () => {
  const reply = (model: string) => ({ data: { success: true, data: { stage: 'refining', runState: 'running', turnModel: { model } } } })
  let finish = (_value: unknown) => {}
  channel.get.mockResolvedValueOnce(reply('A')).mockReturnValueOnce(new Promise(resolve => { finish = resolve })).mockResolvedValue(reply('B'))
  render(<QueryClientProvider client={new QueryClient()}><OpenWorkbench /></QueryClientProvider>)
  await screen.findByText('A')
  const notify = channel.bind.mock.calls.find(([event]) => event === 'agentic-updated')![1]
  const target = { centralId: 'c1', workbenchId: 'w1', taskId: 't1' }
  act(() => notify(target))
  expect(channel.get).toHaveBeenCalledTimes(2)
  act(() => notify({ ...target, turnModelChanged: true }))
  await screen.findByText('B')
  await act(async () => finish(reply('A')))
  expect(screen.getByText('B')).toBeTruthy()
})
