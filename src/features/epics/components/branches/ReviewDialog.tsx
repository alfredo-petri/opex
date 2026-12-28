"use client"

import type { ReactNode } from "react"
import { Loader2, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"

interface ReviewDialogProps {
    title: string
    description: string
    confirmLabel: string
    loading: boolean
    /** Falha da revisão ou da confirmação. */
    error: string | null
    pending: boolean
    canConfirm: boolean
    onReview: () => void
    onConfirm: () => void
    onClose: () => void
    children: ReactNode
}

/** Revisão antes de confirmar: lê o estado agora, mostra o que vai acontecer e permite conferir de novo. */
export function ReviewDialog({ title, description, confirmLabel, loading, error, pending, canConfirm, onReview, onConfirm, onClose, children }: ReviewDialogProps) {
    return (
        <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
                <DialogHeader className="shrink-0 border-b p-6 pr-12">
                    <DialogTitle className="break-words">{title}</DialogTitle>
                    <DialogDescription className="break-words">{description}</DialogDescription>
                </DialogHeader>
                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6">
                    {loading ? (
                        <div role="status" aria-label="Conferindo" className="space-y-3">
                            <Skeleton className="h-4 w-2/3" />
                            <Skeleton className="h-16 w-full" />
                            <Skeleton className="h-4 w-1/2" />
                        </div>
                    ) : (
                        children
                    )}
                    {error && (
                        <p role="alert" className="break-words text-sm text-destructive">
                            {error}
                        </p>
                    )}
                </div>
                <DialogFooter className="shrink-0 gap-2 border-t px-6 py-4">
                    <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
                        Fechar
                    </Button>
                    <Button type="button" variant="outline" disabled={pending || loading} onClick={onReview}>
                        <RefreshCw aria-hidden /> Conferir de novo
                    </Button>
                    <Button type="button" disabled={pending || loading || !canConfirm} onClick={onConfirm}>
                        {pending && <Loader2 className="animate-spin" aria-hidden />} {confirmLabel}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
