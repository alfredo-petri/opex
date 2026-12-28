"use client"

import { Checkbox } from "@/components/ui/checkbox"
import type { IntegrationConfirmation } from "../../integration/constants"
import type { IntegrationPreviewDto } from "../../integration/types"
import { CodeRoute } from "./CodeRoute"

interface IntegrationReviewProps {
    preview: IntegrationPreviewDto
    accepted: readonly IntegrationConfirmation[]
    disabled: boolean
    onAccept: (id: IntegrationConfirmation, accepted: boolean) => void
}

/** Rota nova, consequências, impedimentos e os avisos que pedem aceite. */
export function IntegrationReview({ preview, accepted, disabled, onAccept }: IntegrationReviewProps) {
    const { route, consequences, confirmations, blockers } = preview
    return (
        <div className="space-y-4">
            {blockers.length > 0 ? (
                <div role="alert" className="space-y-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                    <p className="font-medium">Não é possível fazer esta mudança agora</p>
                    <ul className="list-disc space-y-1 pl-5">
                        {blockers.map((blocker) => (
                            <li key={blocker} className="break-words">
                                {blocker}
                            </li>
                        ))}
                    </ul>
                </div>
            ) : (
                <>
                    <CodeRoute route={route} />
                    <ul aria-label="O que acontece" className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                        {consequences.map((consequence) => (
                            <li key={consequence} className="break-words">
                                {consequence}
                            </li>
                        ))}
                    </ul>
                    {confirmations.map(({ id, message }) => (
                        <div key={id} className="flex items-start gap-3 rounded-md border border-warning/40 p-3">
                            <Checkbox id={`epic-integration-${id}`} checked={accepted.includes(id)} disabled={disabled} onCheckedChange={(checked) => onAccept(id, checked)} />
                            <label htmlFor={`epic-integration-${id}`} className="min-w-0 break-words text-sm">
                                {message} Entendi e quero continuar.
                            </label>
                        </div>
                    ))}
                </>
            )}
        </div>
    )
}
