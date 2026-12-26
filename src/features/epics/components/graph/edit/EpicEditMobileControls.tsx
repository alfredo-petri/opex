"use client"

import { useRef, useState } from "react"
import { Link2, MoreHorizontal, Plus, Redo2, Trash2, Undo2 } from "lucide-react"
import { ActionSheet, ActionSheetItem } from "@/components/ui/action-sheet"
import { Button } from "@/components/ui/button"
import { draftCountText } from "../../../graph/draft"
import { GraphTool } from "../EpicGraphToolbar"
import type { EpicEditBarProps } from "./EpicEditBar"

/** Edição da estrutura no celular: o que mudou numa linha; desfazer, refazer, o resto na folha e a ação principal na outra. */
export function EpicEditMobileControls({ draft, onCreate, onLink, onDiscard, onReview }: Omit<EpicEditBarProps, "mobile">) {
    const [more, setMore] = useState(false)
    const moreRef = useRef<HTMLButtonElement>(null)
    const { count, canUndo, canRedo, canSave, stale, undo, redo } = draft
    return (
        <>
            <p className="text-xs text-muted-foreground" aria-live="polite">
                {draftCountText(count)}
                {count > 0 && !canSave && ", sem efeito na estrutura"}
            </p>
            <div className="flex items-center gap-1.5">
                <GraphTool label="Desfazer" className="h-11 w-11" disabled={!canUndo} onClick={undo}>
                    <Undo2 className="h-4 w-4" aria-hidden />
                </GraphTool>
                <GraphTool label="Refazer" className="h-11 w-11" disabled={!canRedo} onClick={redo}>
                    <Redo2 className="h-4 w-4" aria-hidden />
                </GraphTool>
                <Button ref={moreRef} type="button" variant="outline" size="icon" className="h-11 w-11 shrink-0 bg-transparent" aria-label="Mais ações da edição" aria-haspopup="dialog" onClick={() => setMore(true)}>
                    <MoreHorizontal aria-hidden />
                </Button>
                {count === 0 ? (
                    <Button type="button" variant="outline" className="h-11 min-w-0 flex-1" onClick={onDiscard}>
                        Sair da edição
                    </Button>
                ) : (
                    <Button type="button" className="h-auto min-h-11 min-w-0 flex-1 whitespace-normal px-2 leading-tight" disabled={!canSave || stale} onClick={onReview}>
                        Revisar e salvar
                    </Button>
                )}
            </div>
            <ActionSheet open={more} onOpenChange={setMore} returnFocus={moreRef} title="Edição da estrutura" testId="epic-edit-sheet">
                <div className="space-y-1.5">
                    <ActionSheetItem icon={Plus} label="Nova tarefa" hint="Só nasce, no Opex e no GitHub, ao salvar" onSelect={onCreate} />
                    <ActionSheetItem icon={Link2} label="Vincular tarefa" hint="Traz uma tarefa que já existe para o épico" onSelect={onLink} />
                    {count > 0 && <ActionSheetItem icon={Trash2} label="Descartar" hint="Sai da edição sem gravar as mudanças" destructive onSelect={onDiscard} />}
                </div>
            </ActionSheet>
        </>
    )
}
