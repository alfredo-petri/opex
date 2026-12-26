/** @vitest-environment happy-dom */

import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { Route } from 'lucide-react'
import { describe, expect, it, vi } from 'vitest'
import { ActionSheet, ActionSheetItem, ActionSheetSwitch } from '@/components/ui/action-sheet'

/** Folha de ações do celular: itens fecham, chaves não, e o bloqueio aparece em texto. */

function Sheet({ onChange = vi.fn(), onSelect = vi.fn(), blocked = null }: { onChange?: (checked: boolean) => void; onSelect?: () => void; blocked?: string | null }) {
  const [open, setOpen] = useState(true)
  const [checked, setChecked] = useState(false)
  return (
    <ActionSheet open={open} onOpenChange={setOpen} title="Mais ações">
      <ActionSheetSwitch id="critical" icon={Route} label="Caminho crítico" hint="Destaca a sequência" checked={checked} disabledReason={blocked} onCheckedChange={(next) => (setChecked(next), onChange(next))} />
      <ActionSheetItem icon={Route} label="Analisar" onSelect={onSelect} disabledReason={blocked} />
    </ActionSheet>
  )
}
const toggle = () => screen.getByRole('checkbox', { name: 'Caminho crítico' }) as HTMLInputElement

describe('ActionSheetSwitch', () => {
  it('tem ícone, explicação e estado; tocar no rótulo, que cobre a linha, alterna sem fechar a folha', () => {
    const onChange = vi.fn()
    render(<Sheet onChange={onChange} />)
    expect(toggle().closest('.relative.flex')!.querySelector('svg')).toBeTruthy()
    expect(document.getElementById(toggle().getAttribute('aria-describedby')!)!.textContent).toBe('Destaca a sequência')
    const label = screen.getByText('Caminho crítico')
    expect(label.className).toContain('after:inset-0')
    fireEvent.click(label)
    expect(onChange).toHaveBeenCalledExactlyOnceWith(true)
    expect(toggle().checked).toBe(true)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('bloqueada, mostra o motivo no lugar da explicação e não alterna', () => {
    const onChange = vi.fn()
    render(<Sheet onChange={onChange} blocked="Termine a edição" />)
    expect(document.getElementById('critical-hint')!.textContent).toBe('Termine a edição')
    expect(toggle().disabled).toBe(true)
    fireEvent.click(screen.getByText('Caminho crítico'))
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('ActionSheetItem', () => {
  it('escolher executa e fecha; bloqueado, faz nenhum dos dois', () => {
    const onSelect = vi.fn()
    const { unmount } = render(<Sheet onSelect={onSelect} blocked="Nada a analisar" />)
    fireEvent.click(screen.getByRole('button', { name: 'Analisar' }))
    expect(onSelect).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog').textContent).toContain('Nada a analisar')
    unmount()
    render(<Sheet onSelect={onSelect} />)
    fireEvent.click(screen.getByRole('button', { name: 'Analisar' }))
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
