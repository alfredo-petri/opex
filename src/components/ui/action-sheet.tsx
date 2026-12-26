"use client"

import { useId, type ReactNode, type RefObject } from "react"
import { ExternalLink, type LucideIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { cn } from "@/lib/utils"

interface ActionSheetProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    title: string
    description?: string
    children: ReactNode
    testId?: string
    /** Botão que recebe o foco quando a folha fecha: aberta por estado, ela não tem um gatilho próprio. */
    returnFocus?: RefObject<HTMLElement | null>
}

/**
 * Folha de ações que sobe do pé da tela no celular (OPE-166): "Mais ações" da mesa e do épico, pedidos do agente,
 * filtros. O `SheetContent` já é a folha de baixo (borda arredondada, rola por dentro e nunca passa de 85% da
 * altura visível, OPE-208).
 */
export function ActionSheet({ open, onOpenChange, title, description, children, testId, returnFocus }: ActionSheetProps) {
    const restoreFocus = () => {
        // O item escolhido pode ter aberto outro diálogo, que já está com o foco.
        const focused = document.activeElement
        if (!focused || focused === document.body) returnFocus?.current?.focus()
    }
    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetContent className="p-4" data-testid={testId} onCloseAutoFocus={restoreFocus}>
                <SheetHeader className="mb-3 pr-8 text-left">
                    <SheetTitle className="text-base">{title}</SheetTitle>
                    <SheetDescription className={cn(!description && "sr-only")}>{description ?? title}</SheetDescription>
                </SheetHeader>
                <div className="space-y-4">{children}</div>
            </SheetContent>
        </Sheet>
    )
}

/** Grupo de itens da folha, com título discreto. */
export function ActionSheetSection({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section className="space-y-1.5" aria-label={title}>
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{title}</h3>
            <div className="space-y-1.5">{children}</div>
        </section>
    )
}

interface ActionSheetItemProps {
    icon: LucideIcon
    label: string
    /** Explicação curta abaixo do rótulo. */
    hint?: string | null
    /** Bloqueado: o motivo aparece em texto (no toque não há dica). */
    disabledReason?: string | null
    destructive?: boolean
    /** Link externo (prévia, PR): abre em nova guia. */
    href?: string
    onSelect?: () => void
}

/**
 * Item da folha: alvo de toque de 44 px, ícone, rótulo e o motivo do bloqueio em texto. Escolher um item
 * sempre fecha a folha (inclusive os links), para o que vem depois não ficar coberto.
 */
export function ActionSheetItem({ icon: Icon, label, hint, disabledReason, destructive = false, href, onSelect }: ActionSheetItemProps) {
    const blocked = Boolean(disabledReason)
    const description = disabledReason ?? hint ?? null
    const descriptionId = useId()
    const body = (
        <>
            <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", destructive && !blocked && "text-destructive")} aria-hidden />
            <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left">
                <span className={cn("text-sm font-medium", destructive && !blocked && "text-destructive")}>{label}</span>
                {description && <span id={descriptionId} className={cn("whitespace-normal text-xs font-normal", blocked ? "text-amber-300" : "text-muted-foreground")}>{description}</span>}
            </span>
            {href && <ExternalLink className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />}
        </>
    )
    const classes = "h-auto min-h-11 w-full items-start justify-start gap-3 px-3 py-2.5"
    if (href && !blocked)
        return (
            <SheetClose asChild>
                <Button asChild variant="outline" className={classes}>
                    <a href={href} target="_blank" rel="noreferrer noopener" aria-label={label}>
                        {body}
                    </a>
                </Button>
            </SheetClose>
        )
    if (blocked)
        return (
            <Button type="button" variant="outline" className={cn(classes, "opacity-60")} aria-disabled aria-label={label} aria-describedby={descriptionId}>
                {body}
            </Button>
        )
    return (
        <SheetClose asChild>
            <Button type="button" variant="outline" className={classes} aria-label={label} onClick={onSelect}>
                {body}
            </Button>
        </SheetClose>
    )
}

interface ActionSheetSwitchProps {
    id: string
    icon?: LucideIcon
    label: string
    hint: string
    checked: boolean
    disabled?: boolean
    /** Bloqueada: o motivo aparece em texto, no lugar da explicação. */
    disabledReason?: string | null
    onCheckedChange: (checked: boolean) => void
}

/** Chave da folha (ex.: "Gerar prévia"): rótulo, explicação visível e o `Switch` à direita. A linha inteira alterna e a folha continua aberta. */
export function ActionSheetSwitch({ id, icon: Icon, label, hint, checked, disabled = false, disabledReason, onCheckedChange }: ActionSheetSwitchProps) {
    const blocked = Boolean(disabledReason)
    return (
        <div className={cn("relative flex min-h-11 items-start gap-3 rounded-md border px-3 py-2.5", blocked && "opacity-60")}>
            {Icon && <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <label htmlFor={id} className={cn("text-sm font-medium after:absolute after:inset-0 after:z-10", disabled || blocked ? "cursor-not-allowed" : "cursor-pointer")}>
                    {label}
                </label>
                <span id={`${id}-hint`} className={cn("text-xs", blocked ? "text-amber-300" : "text-muted-foreground")}>
                    {disabledReason ?? hint}
                </span>
            </span>
            <Switch id={id} checked={checked} disabled={disabled || blocked} onCheckedChange={onCheckedChange} aria-describedby={`${id}-hint`} />
        </div>
    )
}
