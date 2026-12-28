"use client"

import { useState } from "react"
import { Checkbox } from "@/components/ui/checkbox"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { apiErrorMessage } from "@/lib/api"
import { useStopEnvironment } from "../../hooks/useEpicBranches"

export function StopEnvironmentDialog({ epicId, projectId, projectName, onClose }: { epicId: string; projectId: string; projectName: string; onClose: () => void }) {
    const stop = useStopEnvironment(epicId, projectId)
    const [removeVolumes, setRemoveVolumes] = useState(false)
    return (
        <ConfirmDialog
            open
            onOpenChange={(open) => !open && onClose()}
            title={`Encerrar o ambiente de teste de ${projectName}`}
            description="Derruba os containers, remove os arquivos do servidor e libera a porta. Uma publicação em andamento é cancelada. A branch do épico, as variáveis e o banco de teste externo ficam como estão."
            confirmLabel="Encerrar ambiente"
            variant="destructive"
            pending={stop.isPending}
            onConfirm={() => stop.mutate({ removeVolumes }, { onSuccess: onClose })}
        >
            <label className="flex items-start gap-2 text-sm">
                <Checkbox className="mt-0.5" checked={removeVolumes} disabled={stop.isPending} onCheckedChange={(on) => setRemoveVolumes(on === true)} />
                <span>Apagar também os volumes criados por este ambiente. Os dados de teste guardados neles são perdidos.</span>
            </label>
            {stop.isError && (
                <p role="alert" className="break-words text-sm text-destructive">
                    {apiErrorMessage(stop.error, "Não foi possível encerrar o ambiente.")}
                </p>
            )}
        </ConfirmDialog>
    )
}
