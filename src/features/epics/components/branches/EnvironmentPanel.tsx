"use client"

import { useState } from "react"
import { AnimatePresence, motion } from "framer-motion"
import { Check, Loader2, Settings2, Square, Terminal } from "lucide-react"
import { fadeUp } from "@/components/motion/presets"
import { Badge, type BadgeProps } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ReasonButton } from "@/components/ui/reason-button"
import { formatDateTime } from "@/features/tasks/format"
import { cn } from "@/lib/utils"
import { ENVIRONMENT_STATUS_LABELS, ENVIRONMENT_STEPS, isEnvironmentBusy } from "../../branches/rules"
import type { EpicBranchRepoDto, EpicEnvironmentDto } from "../../branches/types"
import { OutsideLink } from "../promotion/OutsideLink"
import { BRANCHES_ACTIONS, BRANCHES_BLOCK } from "./branches-layout"
import { EnvironmentLogDialog } from "./EnvironmentLogDialog"
import { EnvironmentTelemetry } from "./EnvironmentTelemetry"
import { DeliveryCodes } from "./PublishDialog"
import { StopEnvironmentDialog } from "./StopEnvironmentDialog"
import { VariablesDialog } from "./VariablesDialog"

const TONES: Partial<Record<EpicEnvironmentDto["status"], BadgeProps["variant"]>> = { running: "default", failed: "destructive" }

function Progress({ status }: { status: EpicEnvironmentDto["status"] }) {
    const current = (ENVIRONMENT_STEPS as readonly string[]).indexOf(status)
    if (current < 0) return null
    return (
        <ol aria-label="Etapas da publicação" className="grid grid-cols-1 gap-1 text-xs sm:grid-cols-2">
            {ENVIRONMENT_STEPS.map((step, index) => (
                <li key={step} aria-current={index === current ? "step" : undefined} className={cn("flex items-center gap-1.5", index > current && "text-muted-foreground")}>
                    {index < current ? <Check className="h-3.5 w-3.5 text-success" aria-hidden /> : index === current ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <span className="h-3.5 w-3.5 rounded-full border" aria-hidden />}
                    {ENVIRONMENT_STATUS_LABELS[step]}
                    {index < current && <span className="sr-only">: feito</span>}
                </li>
            ))}
        </ol>
    )
}

function Details({ environment }: { environment: EpicEnvironmentDto }) {
    const { published, target, outdated, offline, latestSha, url, warnings, message, status } = environment
    const busy = isEnvironmentBusy(status)
    return (
        <>
            {published && (
                <div className="space-y-1">
                    <p className="text-xs">
                        No ar: <span className="font-mono">{published.sha.slice(0, 7)}</span>, publicado em {formatDateTime(published.at)}. {url && <OutsideLink href={url}>Abrir ambiente</OutsideLink>}
                    </p>
                    <DeliveryCodes label="Entregas incluídas" items={published.deliveries} />
                    <DeliveryCodes label="Fora desta versão" items={published.pending} />
                </div>
            )}
            {busy && target && status !== "stopping" && (
                <p className="text-xs text-muted-foreground">
                    Publicando <span className="font-mono">{target.sha.slice(0, 7)}</span>
                </p>
            )}
            <Progress status={status} />
            <AnimatePresence initial={false}>
                {outdated && !busy && (
                    <motion.p key="outdated" variants={fadeUp} initial="hidden" animate="visible" exit="exit" className="text-xs text-warning">
                        A branch do épico avançou{latestSha && ` para ${latestSha.slice(0, 7)}`}. A versão no ar continua a mesma até você atualizar.
                    </motion.p>
                )}
                {offline && !busy && (
                    <motion.p key="offline" variants={fadeUp} initial="hidden" animate="visible" exit="exit" className="text-xs text-warning">
                        O ambiente está fora do ar.
                    </motion.p>
                )}
                {message && (
                    <motion.p key="message" role="alert" variants={fadeUp} initial="hidden" animate="visible" exit="exit" className="break-words text-xs text-destructive">
                        {message}
                    </motion.p>
                )}
            </AnimatePresence>
            {warnings.length > 0 && status !== "stopped" && <p className="break-words text-xs text-warning">Usa serviços da produção: {warnings.join(", ")}</p>}
        </>
    )
}

interface EnvironmentPanelProps {
    epicId: string
    repo: EpicBranchRepoDto
    /** Por que nada pode ser gravado. */
    locked: string | null
    /** Encerrar vale também com o épico concluído ou arquivado. */
    stopLocked: string | null
    onPublish: () => void
}

export function EnvironmentPanel({ epicId, repo, locked, stopLocked, onPublish }: EnvironmentPanelProps) {
    const [dialog, setDialog] = useState<"variables" | "stop" | "log" | null>(null)
    const { environment, variables, excluded, projectName } = repo
    const status = environment?.status ?? "idle"
    const busy = isEnvironmentBusy(status)
    const close = () => setDialog(null)
    const action = environment?.published ? "Atualizar" : status === "failed" ? "Publicar de novo" : "Publicar"

    return (
        <section aria-label={`Ambiente de teste de ${projectName}`} className={BRANCHES_BLOCK}>
            <div className="flex flex-wrap items-center gap-2">
                <h5 className="text-xs font-medium">Ambiente de teste</h5>
                <Badge variant={TONES[status] ?? "secondary"} aria-live="polite">
                    {ENVIRONMENT_STATUS_LABELS[status]}
                </Badge>
                {environment?.outdated && <Badge variant="outline">Desatualizado</Badge>}
            </div>
            {environment ? <Details environment={environment} /> : <p className="text-xs text-muted-foreground">Reúne as entregas da branch do épico em um endereço só, com um banco de teste.</p>}
            {environment?.published && status !== "stopping" && <EnvironmentTelemetry epicId={epicId} projectId={repo.projectId} projectName={projectName} enabled={environment.telemetry} />}
            {excluded && <p className="text-xs text-muted-foreground">{excluded}</p>}
            <div className={BRANCHES_ACTIONS}>
                {!excluded && (
                    <ReasonButton size="sm" disabledReason={locked ?? (busy ? "Há uma operação em andamento." : null)} onClick={onPublish}>
                        {action}
                    </ReasonButton>
                )}
                {!excluded && (
                    <Button type="button" variant="outline" size="sm" onClick={() => setDialog("variables")}>
                        <Settings2 aria-hidden /> Variáveis ({variables.keys.length})
                    </Button>
                )}
                {environment && (
                    <Button type="button" variant="outline" size="sm" onClick={() => setDialog("log")}>
                        <Terminal aria-hidden /> Log
                    </Button>
                )}
                {environment && status !== "stopped" && (
                    <ReasonButton size="sm" variant="outline" disabledReason={stopLocked ?? (status === "stopping" ? "O ambiente já está sendo encerrado." : null)} onClick={() => setDialog("stop")}>
                        <Square aria-hidden /> Encerrar
                    </ReasonButton>
                )}
            </div>
            {dialog === "variables" && <VariablesDialog epicId={epicId} repo={repo} locked={locked ?? (busy ? "Há uma operação em andamento." : null)} onClose={close} />}
            {dialog === "log" && environment && <EnvironmentLogDialog epicId={epicId} projectId={repo.projectId} projectName={projectName} environmentId={environment.id} onClose={close} />}
            {dialog === "stop" && environment && <StopEnvironmentDialog epicId={epicId} projectId={repo.projectId} projectName={projectName} environment={environment} onClose={close} />}
        </section>
    )
}
