"use client"

// Título, descrição e fechar vêm do diálogo da lib: o `DebugLogsDialog` usa o `radix-ui` dela (lib ≥ 0.6.0), e as
// partes do `@/components/ui/dialog` do Opex (outro `@radix-ui/react-dialog`) não enxergam esse contexto.
import { DialogClose, DialogDescription, DialogTitle } from "@nandobfer/integracoes/modules/react/ui/dialog"
import { DebugConsoleCloseButton } from "@nandobfer/integracoes/react"
import { DebugLogsDialog } from "@nandobfer/integracoes/react"
import { PluginDebugConsole } from "./PluginDebugConsole"

/** Modal de logs de um plugin (lista de `/plugins`), igual ao da lista de integrações. */
export function PluginDebugDialog({ plugin, onOpenChange }: { plugin: { id: string; name: string } | null; onOpenChange: (open: boolean) => void }) {
    return (
        <DebugLogsDialog openKey={plugin?.id ?? null} onOpenChange={onOpenChange}>
            {plugin && (
                <PluginDebugConsole
                    pluginId={plugin.id}
                    consoleClassName="h-[60vh]"
                    title={<DialogTitle>Logs — {plugin.name}</DialogTitle>}
                    description={<DialogDescription>Ativação, rotas, crons, ferramentas, `ctx.log` e erros de interface do plugin.</DialogDescription>}
                    actions={
                        <DialogClose asChild>
                            <DebugConsoleCloseButton />
                        </DialogClose>
                    }
                />
            )}
        </DebugLogsDialog>
    )
}
