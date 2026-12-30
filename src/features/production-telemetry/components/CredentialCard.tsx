"use client"

import { useState } from "react"
import { KeyRound } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { CopyButton } from "@/components/ui/copy-button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { ReasonButton } from "@/components/ui/reason-button"
import { formatMoment } from "@/features/observability/format"
import { apiErrorMessage } from "@/lib/api"
import { useIssueCredential, useRevokeCredential } from "../hooks/useProductionTelemetry"
import type { IssuedCredentialDto, ProductionTelemetryDto } from "../types"

type Asking = "create" | "replace" | "revoke"

const TEXTS: Record<Asking, { title: string; description: string; confirm: string; failed: string }> = {
    create: { title: "Gerar a credencial de produção", description: "O Opex passa a aceitar a telemetria detalhada enviada com ela. O valor aparece uma única vez.", confirm: "Gerar credencial", failed: "Não foi possível gerar a credencial." },
    replace: { title: "Trocar a credencial de produção", description: "A credencial atual ainda vale por 24 horas, para dar tempo de publicar a nova no servidor da aplicação. Se já havia uma troca em andamento, a mais antiga para de valer agora.", confirm: "Trocar credencial", failed: "Não foi possível trocar a credencial." },
    revoke: { title: "Revogar a credencial de produção", description: "O Opex para de receber na hora, inclusive com a credencial anterior. O que já chegou continua disponível. Para voltar a receber, gere outra e atualize o servidor da aplicação.", confirm: "Revogar credencial", failed: "Não foi possível revogar a credencial." },
}

function situationOf({ configured, credentialSince, previousUntil, revokedAt }: ProductionTelemetryDto): string {
    if (configured) return `Em uso desde ${formatMoment(credentialSince)}.${previousUntil ? ` A anterior vale até ${formatMoment(previousUntil)}.` : ""}`
    return revokedAt ? `Revogada em ${formatMoment(revokedAt)}.` : "Nenhuma credencial gerada."
}

/** Gerar, trocar e revogar a credencial. O segredo existe só no estado desta tela, até fechar a janela. */
export function CredentialCard({ project, data }: { project: string; data: ProductionTelemetryDto }) {
    const { configured, blocked, revokeBlocked, revision } = data
    // A revisão que a pessoa viu ao abrir: uma mudança feita em outra janela é recusada pelo servidor.
    const [asking, setAsking] = useState<{ action: Asking; revision: number } | null>(null)
    const [issued, setIssued] = useState<IssuedCredentialDto | null>(null)
    const issue = useIssueCredential(project)
    const revoke = useRevokeCredential(project)
    const change = asking?.action === "revoke" ? revoke : issue
    const ask = (action: Asking) => setAsking({ action, revision })
    const close = () => {
        setAsking(null)
        issue.reset()
        revoke.reset()
    }
    const confirm = () => {
        if (!asking) return
        if (asking.action === "revoke") return revoke.mutate(asking.revision, { onSuccess: close })
        issue.mutate(asking.revision, {
            onSuccess: (credential) => {
                setIssued(credential)
                close()
            },
        })
    }
    return (
        <Card>
            <CardHeader className="pb-2">
                <CardTitle className="text-sm">Credencial de envio</CardTitle>
                <CardDescription className="text-xs">Só para a produção deste projeto. A do ambiente de teste não serve aqui.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 pt-2 text-sm">
                <p>{situationOf(data)}</p>
                {blocked && <p className="text-xs text-muted-foreground">{blocked}</p>}
                <div className="flex flex-wrap gap-2">
                    <ReasonButton size="sm" variant={configured ? "outline" : "default"} disabledReason={blocked} onClick={() => ask(configured ? "replace" : "create")}>
                        <KeyRound aria-hidden /> {configured ? "Trocar credencial" : "Gerar credencial"}
                    </ReasonButton>
                    {configured && (
                        <ReasonButton size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabledReason={revokeBlocked} onClick={() => ask("revoke")}>
                            Revogar
                        </ReasonButton>
                    )}
                </div>
            </CardContent>
            {asking && (
                <ConfirmDialog
                    open
                    onOpenChange={(open) => !open && close()}
                    title={TEXTS[asking.action].title}
                    description={TEXTS[asking.action].description}
                    confirmLabel={TEXTS[asking.action].confirm}
                    variant={asking.action === "revoke" ? "destructive" : "default"}
                    pending={change.isPending}
                    onConfirm={confirm}
                >
                    {change.isError && (
                        <p role="alert" className="break-words text-sm text-destructive">
                            {apiErrorMessage(change.error, TEXTS[asking.action].failed)}
                        </p>
                    )}
                </ConfirmDialog>
            )}
            {issued && <IssuedDialog issued={issued} onClose={() => setIssued(null)} />}
        </Card>
    )
}

function IssuedDialog({ issued: { variables, previousUntil }, onClose }: { issued: IssuedCredentialDto; onClose: () => void }) {
    const block = variables.map(({ key, value }) => `${key}=${value}`).join("\n")
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            {/* Um clique fora perderia o valor, que não aparece de novo. */}
            <DialogContent className="max-w-2xl" onInteractOutside={(event) => event.preventDefault()}>
                <DialogHeader>
                    <DialogTitle>Copie as variáveis agora</DialogTitle>
                    <DialogDescription>O valor não aparece de novo. Coloque as variáveis no servidor da aplicação, nunca no código do navegador, e publique uma versão.</DialogDescription>
                </DialogHeader>
                <div className="flex items-start gap-2 rounded-md border bg-muted/40 p-3">
                    <pre className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-xs" aria-label="Variáveis da telemetria">
                        {block}
                    </pre>
                    <CopyButton value={block} label="Copiar variáveis" successMessage="Variáveis copiadas." resetMs={null} />
                </div>
                {previousUntil && <p className="text-sm text-muted-foreground">A credencial anterior vale até {formatMoment(previousUntil)}.</p>}
                <DialogFooter>
                    <Button type="button" onClick={onClose}>
                        Já copiei
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
