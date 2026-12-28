"use client"

import { useState } from "react"
import { AnimatePresence, motion } from "framer-motion"
import { fadeUp } from "@/components/motion/presets"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { formatDateTime } from "@/features/tasks/format"
import { apiErrorMessage } from "@/lib/api"
import { stopTargets } from "../../branches/rules"
import type { EpicEnvironmentDto } from "../../branches/types"
import { useStopEnvironment } from "../../hooks/useEpicBranches"

interface StopEnvironmentDialogProps {
    epicId: string
    projectId: string
    projectName: string
    environment: EpicEnvironmentDto
    onClose: () => void
}

/** A confirmação vale só para o que o diálogo mostrou ao abrir: outra publicação no meio pede uma nova conferência. */
export function StopEnvironmentDialog({ epicId, projectId, projectName, environment, onClose }: StopEnvironmentDialogProps) {
    const stop = useStopEnvironment(epicId, projectId)
    const [seen, setSeen] = useState(environment)
    const [removeVolumes, setRemoveVolumes] = useState(false)
    const changed = !stop.isPending && environment.status !== "stopping" && environment.revision !== seen.revision
    const review = () => {
        setSeen(environment)
        setRemoveVolumes(false)
        stop.reset()
    }
    return (
        <ConfirmDialog
            open
            onOpenChange={(open) => !open && onClose()}
            title={`Encerrar o ambiente de teste de ${projectName}`}
            description="Derruba os containers, remove a pasta do ambiente no servidor, com o que o teste gravou nela, e libera a porta. Uma publicação em andamento é cancelada. A branch do épico, as variáveis e o banco de teste externo ficam como estão."
            items={stopTargets(seen, formatDateTime)}
            confirmLabel="Encerrar ambiente"
            variant="destructive"
            pending={stop.isPending}
            confirmDisabled={changed}
            onConfirm={() => stop.mutate({ removeVolumes, revision: seen.revision }, { onSuccess: onClose })}
        >
            <label className="flex items-start gap-2 text-sm">
                <Checkbox className="mt-0.5" checked={removeVolumes} disabled={stop.isPending} onCheckedChange={(on) => setRemoveVolumes(on === true)} />
                <span>Apagar também os volumes criados por este ambiente. Os dados de teste guardados neles são perdidos.</span>
            </label>
            <AnimatePresence initial={false}>
                {changed && (
                    <motion.div key="changed" role="alert" variants={fadeUp} initial="hidden" animate="visible" exit="exit" className="space-y-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
                        <p>O ambiente mudou depois que você abriu este diálogo.</p>
                        <Button type="button" variant="outline" size="sm" onClick={review}>
                            Ver a versão atual
                        </Button>
                    </motion.div>
                )}
            </AnimatePresence>
            {stop.isError && (
                <p role="alert" className="break-words text-sm text-destructive">
                    {apiErrorMessage(stop.error, "Não foi possível encerrar o ambiente.")}
                </p>
            )}
        </ConfirmDialog>
    )
}
