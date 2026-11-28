/** @vitest-environment happy-dom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { framerMotionMock } from '../../helpers/framer-motion'

/** Cartão de arquivo nas respostas do chat (OPE-222): detalhes, Baixar pela rota do dono, erro e miniatura. */

const net = vi.hoisted(() => ({ get: vi.fn(), toastError: vi.fn() }))

vi.mock('framer-motion', () => framerMotionMock())
vi.mock('sonner', () => ({ toast: { error: net.toastError, success: vi.fn() } }))
vi.mock('@/lib/api', () => ({
  api: { get: net.get, post: vi.fn(), delete: vi.fn() },
  unwrapApi: (response: { data: unknown }) => response.data,
  apiErrorMessage: (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback),
}))

import { OpexFileCard } from '@/features/opex-agent/components/chat/OpexFileCard'
import { AssistantMessage } from '@/features/opex-agent/components/chat/OpexMessageItem'
import type { AgentFileCardRef } from '@/features/agent-documents/chat-files'

const FILE_ID = '6af650affbe1defce0845967'
const PNG_ID = '6af650affbe1defce0845968'
const file = (overrides: Partial<AgentFileCardRef> = {}): AgentFileCardRef => ({ id: FILE_ID, nome: 'cv-acme.pdf', tamanho: 120 * 1024, paginas: 1, tipo: 'application/pdf', previaId: null, ...overrides })

const wrap = (node: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>)
const assign = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, assign } })
})
afterEach(cleanup)

describe('OpexFileCard (OPE-222)', () => {
  it('mostra o nome e "tamanho · páginas · PDF", sem link no cartão', () => {
    wrap(<OpexFileCard file={file()} />)
    const card = screen.getByTestId('opex-file-card')
    expect(card.textContent).toContain('cv-acme.pdf')
    expect(card.textContent).toContain('120 KB · 1 página · PDF')
    expect(card.querySelector('a')).toBeNull()
    expect(screen.queryByTestId('opex-file-card-thumbnail')).toBeNull()
  })

  it('Baixar pede a URL assinada à rota do dono na hora do clique e abre o download', async () => {
    net.get.mockResolvedValue({ data: { success: true, data: { url: 'https://s3.publico/cv.pdf?X-Amz-Signature=x', expiraEm: '2026-11-28T18:15:00.000Z' } } })
    wrap(<OpexFileCard file={file()} />)
    expect(net.get).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Baixar/ }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://s3.publico/cv.pdf?X-Amz-Signature=x'))
    expect(net.get).toHaveBeenCalledWith(`/agent-files/${FILE_ID}/download`)
  })

  it('falha ao preparar o download vira toast em pt-BR e não navega', async () => {
    net.get.mockRejectedValue(new Error('Network Error'))
    wrap(<OpexFileCard file={file()} />)
    fireEvent.click(screen.getByRole('button', { name: /Baixar/ }))
    await waitFor(() => expect(net.toastError).toHaveBeenCalledWith('Não consegui preparar o download agora. Tente novamente em instantes.'))
    expect(assign).not.toHaveBeenCalled()
  })

  it('com prévia PNG, mostra a miniatura pela rota do dono e volta ao ícone se não carregar', () => {
    wrap(<OpexFileCard file={file({ previaId: PNG_ID })} />)
    const img = screen.getByTestId('opex-file-card-thumbnail')
    expect(img.getAttribute('src')).toContain(`/api/agent-files/${PNG_ID}/thumbnail`)
    fireEvent.error(img)
    expect(screen.queryByTestId('opex-file-card-thumbnail')).toBeNull()
  })

  it('AssistantMessage mostra um cartão por arquivo logo depois do card da ferramenta', () => {
    const second = file({ id: PNG_ID, nome: 'cv-beta.pdf' })
    wrap(
      <AssistantMessage
        parts={[
          { type: 'tool', id: 't1', name: 'obter_curriculo', group: 'documents', label: 'Obter currículos', state: 'done', input: '{}', output: '{}', error: null, confirmation: null, durationMs: 10, files: [file(), second] },
          { type: 'text', text: 'Aqui estão os currículos.' },
        ]}
      />,
    )
    const cards = screen.getAllByTestId('opex-file-card')
    expect(cards.map((card) => card.textContent?.includes('cv-acme.pdf') || card.textContent?.includes('cv-beta.pdf'))).toEqual([true, true])
    expect(document.body.textContent).toContain('Obter currículos')
    expect(document.body.textContent).not.toMatch(/https?:\/\//)
  })
})
