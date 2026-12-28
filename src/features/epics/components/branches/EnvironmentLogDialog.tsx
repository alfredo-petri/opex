"use client"

import { useState } from "react"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { BuildLogView } from "@/features/agentic/components/workbench/BuildLogView"
import { environmentBuildsPath } from "../../hooks/useEpicBranches"

export function EnvironmentLogDialog({ epicId, projectId, projectName, environmentId, onClose }: { epicId: string; projectId: string; projectName: string; environmentId: string; onClose: () => void }) {
    const [selected, setSelected] = useState<string | null>(null)
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="flex h-[85dvh] flex-col gap-3 sm:max-w-4xl">
                <DialogHeader className="shrink-0 pr-8">
                    <DialogTitle className="break-words">Log do ambiente de teste: {projectName}</DialogTitle>
                    <DialogDescription>Saída do build de cada publicação.</DialogDescription>
                </DialogHeader>
                <div className="flex min-h-0 flex-1 flex-col">
                    <BuildLogView workbenchId={environmentId} path={environmentBuildsPath(epicId, projectId)} selectedId={selected} onSelect={setSelected} />
                </div>
            </DialogContent>
        </Dialog>
    )
}
