"use client"

import { useEffect, useId, useState } from "react"
import { Checkbox } from "@/components/ui/checkbox"
import { Switch } from "@/components/ui/switch"
import { apiErrorMessage } from "@/lib/api"
import type { EnvironmentDeliveryDto, EpicBranchRepoDto, PublishReviewRepoDto } from "../../branches/types"
import { usePublishMutations } from "../../hooks/useEpicBranches"
import { BRANCHES_LIST } from "./branches-layout"
import { ReviewDialog } from "./ReviewDialog"

export function DeliveryCodes({ label, items }: { label: string; items: readonly EnvironmentDeliveryDto[] }) {
    if (!items.length) return null
    return (
        <p className="break-words text-xs text-muted-foreground">
            {label}: {items.map((item) => item.code).join(", ")}
        </p>
    )
}

interface TelemetryOptionProps {
    repo: PublishReviewRepoDto
    checked: boolean
    disabled: boolean
    onChange: (on: boolean) => void
}

function TelemetryOption({ repo: { projectName, telemetry }, checked, disabled, onChange }: TelemetryOptionProps) {
    const id = useId()
    return (
        <div className="space-y-1 rounded-md border p-3">
            <div className="flex items-center justify-between gap-3 text-sm">
                <label htmlFor={id} className="min-w-0 break-words">
                    Receber telemetria desta versão
                </label>
                <Switch id={id} aria-label={`Receber telemetria desta versão de ${projectName}`} checked={checked} disabled={disabled || telemetry.blocked !== null} onCheckedChange={onChange} />
            </div>
            <p className="break-words text-xs text-muted-foreground">{telemetry.blocked ?? "A aplicação envia agregados de uso para análise, sem dados de quem usou."}</p>
            {checked && telemetry.delivered === false && <p className="break-words text-xs text-warning">O Compose não entrega OPEX_TELEMETRY_* a nenhum serviço: nada vai chegar. Acrescente env_file ou as variáveis ao serviço do servidor.</p>}
        </div>
    )
}

function RepoReview({ repo, telemetry }: { repo: PublishReviewRepoDto; telemetry: Omit<TelemetryOptionProps, "repo"> }) {
    const { projectName, sha, current, deliveries, pending, blockers, sharedVariables } = repo
    return (
        <li aria-label={projectName} className="space-y-1">
            <p className="text-sm">
                <span className="font-medium">{projectName}</span> <span className="font-mono text-xs">{[current?.sha, sha].flatMap((item) => (item ? [item.slice(0, 7)] : [])).join(" → ")}</span>
            </p>
            {current && sha && <p className="text-xs text-warning">Substitui a versão no ar.</p>}
            <DeliveryCodes label="Entregas incluídas" items={deliveries} />
            <DeliveryCodes label="Ainda fora" items={pending} />
            {sha && !deliveries.length && !blockers.length && <p className="text-xs text-muted-foreground">Nenhuma entrega comprovada neste commit.</p>}
            {blockers.length > 0 && (
                <ul aria-label={`Impedimentos de ${projectName}`} className="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs">
                    {blockers.map((blocker) => (
                        <li key={blocker} className="break-words">
                            {blocker}
                        </li>
                    ))}
                </ul>
            )}
            {sharedVariables.length > 0 && <p className="break-words text-xs text-warning">Iguais às da produção: {sharedVariables.join(", ")}</p>}
            {sha && !blockers.length && <TelemetryOption repo={repo} {...telemetry} />}
        </li>
    )
}

interface PublishDialogProps {
    epicId: string
    repos: readonly EpicBranchRepoDto[]
    /** Repositórios marcados ao abrir. */
    initial: readonly string[]
    onClose: () => void
}

/** Escolha dos repositórios, revisão com os commits fixados e confirmação da publicação. */
export function PublishDialog({ epicId, repos, initial, onClose }: PublishDialogProps) {
    const { review, publish } = usePublishMutations(epicId)
    const [chosen, setChosen] = useState<readonly string[]>(initial)
    const [accepted, setAccepted] = useState(false)
    /** Só o que a pessoa mudou; o resto segue a última escolha de cada ambiente. */
    const [telemetry, setTelemetry] = useState<Readonly<Record<string, boolean>>>({})
    const receives = ({ projectId, telemetry: { enabled, blocked: reason } }: PublishReviewRepoDto) => reason === null && (telemetry[projectId] ?? enabled)
    const { mutate: read } = review
    const refresh = (projectIds: readonly string[]) => {
        setAccepted(false)
        publish.reset()
        if (projectIds.length) read(projectIds)
    }
    // Só ao abrir; depois, cada mudança na escolha confere de novo.
    useEffect(() => {
        if (initial.length) read(initial)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [read])
    const data = chosen.length ? review.data : undefined
    const shared = data?.repos.some((repo) => repo.sharedVariables.length > 0) ?? false
    const blocked = data?.repos.some((repo) => repo.blockers.length > 0) ?? false
    const error = publish.error ?? (chosen.length ? review.error : null)
    const toggle = (projectId: string, on: boolean) => {
        const next = on ? [...chosen, projectId] : chosen.filter((item) => item !== projectId)
        setChosen(next)
        refresh(next)
    }

    return (
        <ReviewDialog
            title="Publicar ambiente de teste"
            description="Sobe o estado atual da branch do épico, com as variáveis de teste. Não publica em produção."
            confirmLabel={data?.repos.some((repo) => repo.current) ? "Atualizar ambiente" : "Publicar"}
            loading={chosen.length > 0 && (review.isPending || (!data && !review.isError))}
            error={error ? apiErrorMessage(error, "Não foi possível publicar. Confira de novo.") : null}
            pending={publish.isPending}
            canConfirm={Boolean(data?.repos.length && !blocked && !publish.isError && (!shared || accepted))}
            onReview={() => refresh(chosen)}
            onConfirm={() => data && publish.mutate({ projectIds: chosen, token: data.token, acceptShared: accepted, telemetry: data.repos.filter(receives).map((repo) => repo.projectId) }, { onSuccess: onClose })}
            onClose={onClose}
        >
            {repos.length > 1 && (
                <fieldset className="space-y-2">
                    <legend className="text-xs font-medium">Repositórios</legend>
                    {repos.map((repo) => (
                        <label key={repo.projectId} className="flex items-center gap-2 text-sm">
                            <Checkbox checked={chosen.includes(repo.projectId)} disabled={publish.isPending} onCheckedChange={(on) => toggle(repo.projectId, on === true)} />
                            <span className="min-w-0 break-words">{repo.projectName}</span>
                        </label>
                    ))}
                </fieldset>
            )}
            {!chosen.length && <p className="text-sm text-muted-foreground">Escolha ao menos um repositório.</p>}
            {data && (
                <>
                    <ul aria-label="O que será publicado" className="space-y-3">
                        {data.repos.map((repo) => (
                            <RepoReview key={repo.projectId} repo={repo} telemetry={{ checked: receives(repo), disabled: publish.isPending, onChange: (on) => setTelemetry((current) => ({ ...current, [repo.projectId]: on })) }} />
                        ))}
                    </ul>
                    {data.excluded.length > 0 && (
                        <ul aria-label="Fora desta publicação" className={BRANCHES_LIST}>
                            {data.excluded.map((item) => (
                                <li key={item.projectId} className="break-words text-muted-foreground">
                                    {item.projectName}: {item.reason}
                                </li>
                            ))}
                        </ul>
                    )}
                    {shared && !blocked && (
                        <label className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
                            <Checkbox className="mt-0.5" checked={accepted} disabled={publish.isPending} onCheckedChange={(on) => setAccepted(on === true)} />
                            <span className="min-w-0 break-words">O teste vai usar esses serviços da produção: pode gravar arquivos, enviar e-mails e disparar eventos de verdade. Quero continuar assim.</span>
                        </label>
                    )}
                </>
            )}
        </ReviewDialog>
    )
}
