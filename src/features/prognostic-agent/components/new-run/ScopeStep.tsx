"use client"

import { useRef } from "react"
import Link from "next/link"
import { AvailabilityNotice } from "@/components/feedback/AvailabilityNotice"
import { ErrorState } from "@/components/feedback/ErrorState"
import { VirtualStack } from "@/components/list/VirtualStack"
import { Field } from "@/components/ui/field"
import { SelectionCheckbox } from "@/components/ui/selection-checkbox"
import { Skeleton } from "@/components/ui/skeleton"
import { apiErrorMessage } from "@/lib/api"
import { prognosticRunPath } from "../../constants"
import { formatDay } from "../../format"
import { activeRunMessage, type NewRunState } from "../../hooks/useNewRun"
import type { DeliveryScopeDto } from "../../types"
import { EpicPicker } from "../EpicPicker"
import { OriginField } from "./OriginField"

const ROW = "flex items-start gap-3 px-3 py-2.5"

const publication = ({ publishedAt, lastPublishedAt }: DeliveryScopeDto) => {
    if (!publishedAt) return null
    const first = `Publicada em ${formatDay(publishedAt)}`
    return lastPublishedAt && formatDay(lastPublishedAt) !== formatDay(publishedAt) ? `${first}, atualizada em ${formatDay(lastPublishedAt)}` : first
}

/** Etapa 1: o épico, a origem dos dados e as entregas (na produção). Marcar uma entrega traz junto as que dependem dela. */
export function ScopeStep({ state }: { state: NewRunState }) {
    const { epicId, chooseEpic, origin, publicationId, query, preview, selection } = state
    return (
        <div className="space-y-4">
            <Field id="new-run-epic" label="Épico">
                <EpicPicker id="new-run-epic" value={epicId} onChange={chooseEpic} />
            </Field>
            {epicId && <OriginField state={state} />}
            {preview?.activeRun && (
                <p className="text-sm text-muted-foreground">
                    {activeRunMessage(origin)}.{" "}
                    <Link href={prognosticRunPath(preview.activeRun.id)} className="font-medium text-foreground underline underline-offset-4">
                        Acompanhar a análise
                    </Link>
                </p>
            )}
            {!epicId || (origin === "test" && !publicationId) ? null : preview ? (
                <>
                    <AvailabilityNotice reason={preview.blocked} />
                    {origin === "test" && preview.deliveries.length > 0 && (
                        <p className="break-words text-sm text-muted-foreground">
                            Entregas nesta versão: <span className="font-mono text-xs">{preview.deliveries.map(({ code }) => code).join(", ")}</span>. As medições são analisadas no nível do épico.
                        </p>
                    )}
                    {origin === "production" && preview.deliveries.length > 0 && <Deliveries state={state} deliveries={preview.deliveries} selected={new Set(selection.ids)} />}
                </>
            ) : query.isError ? (
                <ErrorState title="Não foi possível carregar o épico" description={apiErrorMessage(query.error, "Tente novamente.")} onRetry={() => void query.refetch()} />
            ) : (
                <div className="space-y-2" aria-label="Carregando as entregas">
                    <Skeleton className="h-5 w-full" />
                    <Skeleton className="h-14 w-full" />
                    <Skeleton className="h-14 w-full" />
                    <Skeleton className="h-14 w-full" />
                </div>
            )}
        </div>
    )
}

function Deliveries({ state, deliveries, selected }: { state: NewRunState; deliveries: readonly DeliveryScopeDto[]; selected: ReadonlySet<string> }) {
    const scrollRef = useRef<HTMLDivElement>(null)
    const available = deliveries.filter(({ selectable }) => selectable).length
    return (
        <div className="overflow-hidden rounded-lg border">
            <div className={`${ROW} items-center border-b text-sm`}>
                <SelectionCheckbox checked={state.selection.whole ? true : selected.size > 0 ? "mixed" : false} onToggle={state.toggleAll} disabled={available === 0} label="Escolher todas as entregas publicadas" />
                <span className="font-medium">Entregas publicadas</span>
                <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                    {selected.size} de {available}
                </span>
            </div>
            <div ref={scrollRef} className="max-h-72 overflow-y-auto">
                <VirtualStack
                    className="divide-y"
                    count={deliveries.length}
                    scrollRef={scrollRef}
                    estimateSize={60}
                    getKey={(index) => deliveries[index]!.taskId}
                    renderItem={(index) => {
                        const delivery = deliveries[index]!
                        return (
                            <div className={ROW}>
                                <SelectionCheckbox className="mt-0.5" checked={selected.has(delivery.taskId)} onToggle={() => state.toggle(delivery.taskId)} disabled={!delivery.selectable} label={`${delivery.code}: ${delivery.title}`} />
                                <div className="min-w-0 text-sm">
                                    <p className="break-words">
                                        <span className="font-mono text-xs text-muted-foreground">{delivery.code}</span> {delivery.title}
                                    </p>
                                    <p className="text-xs text-muted-foreground">{delivery.selectable ? publication(delivery) : delivery.reason}</p>
                                </div>
                            </div>
                        )
                    }}
                />
            </div>
        </div>
    )
}
