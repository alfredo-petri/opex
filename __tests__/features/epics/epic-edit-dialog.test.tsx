/** @vitest-environment happy-dom */

import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('framer-motion', async () => (await import('../../helpers/framer-motion')).framerMotionMock())
vi.mock('@/features/color-palette/components/ColorPaletteField', () => ({ ColorPaletteField: () => null }))
// A branch de cada repositório lê a API por conta própria (epic-integration-screen.test.tsx).
vi.mock('@/features/epics/components/integration/EpicIntegrationSection', () => ({ EpicIntegrationSection: ({ epicId }: { epicId: string }) => <section aria-label="Branch de cada repositório">{epicId}</section> }))

vi.mock('@/features/epics/components/fields/EpicModelsTab', () => ({ EpicModelsTab: ({ epicId }: { epicId: string }) => <p>modelos de {epicId}</p> }))

import { EpicEditDialog } from '@/features/epics/components/dialogs/EpicEditDialog'
import type { EpicSummaryDto } from '@/features/epics/types'

const epic = { id: 'e1', code: 'OPE-1', title: 'Campanhas', color: '#A78BFA', icon: 'star', columnName: 'Campanhas', execution: { mode: 'assisted', maxParallel: null, flow: null, state: 'idle' } } as unknown as EpicSummaryDto

function show(onSubmit = vi.fn(), initialTab?: 'general' | 'models') {
  render(<EpicEditDialog epic={epic} open initialTab={initialTab} submitting={false} onSubmit={onSubmit} onClose={vi.fn()} />)
  return onSubmit
}

describe('EpicEditDialog', () => {
  it('cabe na altura da janela: só os campos rolam, com o título e as ações fora da rolagem', () => {
    show()
    expect(screen.getByRole('dialog').classList.contains('max-h-[90dvh]')).toBe(true)
    const body = screen.getByLabelText('Título').closest('.overflow-y-auto')
    expect(body).not.toBeNull()
    expect(body!.contains(screen.getByLabelText('Limite de tarefas em paralelo'))).toBe(true)
    expect(body!.contains(screen.getByRole('region', { name: 'Branch de cada repositório' }))).toBe(true)
    expect(body!.contains(screen.getByRole('heading', { name: 'Editar o épico OPE-1' }))).toBe(false)
    expect(body!.contains(screen.getByRole('button', { name: 'Salvar' }))).toBe(false)
    expect(body!.contains(screen.getByRole('button', { name: 'Cancelar' }))).toBe(false)
  })

  it('o Salvar do rodapé fixo continua enviando o formulário', async () => {
    const onSubmit = show()
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Campanhas VTT' } })
    const save = screen.getByRole('button', { name: 'Salvar' }) as HTMLButtonElement
    await waitFor(() => expect(save.disabled).toBe(false))
    fireEvent.click(save)
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ title: 'Campanhas VTT' })))
  })

  it('Modelos por etapa: fica fora do formulário, sem Salvar, e o rascunho da Geral não se perde', async () => {
    const onSubmit = show()
    const openTab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }))
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Campanhas VTT' } })
    openTab('Modelos por etapa')
    const models = await screen.findByText('modelos de e1')
    expect(models.closest('form')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Salvar' })).toBeNull()
    expect(screen.getByText('A aba Geral tem mudanças não salvas.')).toBeTruthy()
    openTab('Geral')
    expect(((await screen.findByLabelText('Título')) as HTMLInputElement).value).toBe('Campanhas VTT')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('o atalho abre direto em Modelos por etapa', () => {
    show(vi.fn(), 'models')
    expect(screen.getByText('modelos de e1')).toBeTruthy()
  })
})
