"use client"

import { AnimatePresence, motion } from "framer-motion"
import { ArrowRight, Loader2, RefreshCw } from "lucide-react"
import { fadeUp, listItem } from "@/components/motion/presets"
import { Badge, type BadgeProps } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ReasonButton } from "@/components/ui/reason-button"
import { formatDateTime } from "@/features/tasks/format"
import { cn } from "@/lib/utils"
import { promotionActionLabel, promotionActions, type ConfirmedPromotionAction } from "../../promotion/actions"
import { midSentence, PROMOTION_STAGE_LABELS, type PromotionStage } from "../../promotion/constants"
import type { RepoPromotionDto } from "../../promotion/types"
import { usePromotionAction } from "../../hooks/useEpicPromotions"
import { OutsideLink } from "./OutsideLink"
import { PROMOTION_CARD, PROMOTION_CARD_ACTIONS, PROMOTION_CARD_HEADER } from "./promotion-layout"
import { PromotionContent } from "./PromotionContent"
import { PromotionSteps } from "./PromotionSteps"

const TONES: Partial<Record<PromotionStage, BadgeProps["variant"]>> = { blocked: "destructive", closed: "destructive", ready: "default", approve: "default", github: "default", merge: "default" }

/** Verificações e revisão do PR, em uma linha. */
function pullText({ pull }: RepoPromotionDto): string | null {
    if (pull?.state !== "open") return null
    const passed = pull.checks.filter((check) => check.state === "ok").length
    const checks = pull.checks.length ? `${passed} de ${pull.checks.length} verificações aprovadas` : "Nenhuma verificação neste commit"
    const review = pull.changesRequested ? "revisão pediu mudanças" : pull.reviewDecision === "APPROVED" ? "revisão aprovada" : pull.reviewDecision === "REVIEW_REQUIRED" ? "revisão obrigatória pendente" : null
    return review ? `${checks} · ${review}` : checks
}

/** A frase vem do GitHub ou do Opex, com ou sem ponto final. */
const sentence = (text: string) => `${text.trim().replace(/[.\s]+$/, "")}.`

function Notices({ repo }: { repo: RepoPromotionDto }) {
    const { impediments, approvalLost, otherPulls, sharedWith, cleanup, error, checkedAt } = repo
    return (
        <AnimatePresence initial={false}>
            {error && (
                <motion.p key="error" role="alert" variants={fadeUp} initial="hidden" animate="visible" exit="exit" className="break-words text-xs text-destructive">
                    {sentence(error)} {checkedAt ? `Mostrando o estado de ${formatDateTime(checkedAt)}.` : "O Opex tenta de novo sozinho."}
                </motion.p>
            )}
            {approvalLost && (
                <motion.p key="lost" variants={fadeUp} initial="hidden" animate="visible" exit="exit" className="text-xs text-warning">
                    A aprovação anterior não vale mais: {midSentence(approvalLost.message)}.
                </motion.p>
            )}
            {impediments.length > 0 && (
                <motion.ul key="impediments" aria-label="O que falta para o merge" variants={fadeUp} initial="hidden" animate="visible" exit="exit" className="space-y-1">
                    {impediments.map((item) => (
                        <li key={item.id} className={cn("break-words text-xs", item.wait ? "text-muted-foreground" : "text-warning")}>
                            {item.message} {item.url && <OutsideLink href={item.url}>Ver no GitHub</OutsideLink>}
                        </li>
                    ))}
                </motion.ul>
            )}
            {otherPulls.map((pull) => (
                <motion.p key={`other-${pull.number}`} variants={fadeUp} initial="hidden" animate="visible" exit="exit" className="text-xs text-muted-foreground">
                    <OutsideLink href={pull.url}>{`PR #${pull.number}`}</OutsideLink> sai da mesma branch para <span className="font-mono">{pull.baseRef}</span> e não faz parte desta entrega.
                </motion.p>
            ))}
            {sharedWith.length > 0 && (
                <motion.p key="shared" variants={fadeUp} initial="hidden" animate="visible" exit="exit" className="text-xs text-warning">
                    A branch também é usada por {sharedWith.join(", ")}: o merge leva as entregas desses épicos junto.
                </motion.p>
            )}
            {cleanup && cleanup.state !== "available" && (
                <motion.p key="cleanup" variants={fadeUp} initial="hidden" animate="visible" exit="exit" className={cn("break-words text-xs", cleanup.state === "pending" ? "text-warning" : "text-muted-foreground")}>
                    {cleanup.state === "done" ? "Branch do épico apagada." : cleanup.state === "pending" ? `Limpeza pendente: a branch ainda não foi apagada.${cleanup.message ? ` ${sentence(cleanup.message)}` : ""}` : `A branch do épico fica: ${sentence(cleanup.message ?? "não pode ser apagada")}`}
                </motion.p>
            )}
        </AnimatePresence>
    )
}

export interface PromotionCardProps {
    epicId: string
    repo: RepoPromotionDto
    /** Por que nada pode ser feito aqui (épico arquivado, prévia). */
    readOnly: string | null
    onAction: (action: ConfirmedPromotionAction) => void
}

/** Entrega final de um repositório: onde está, o que leva, o que falta e um próximo passo. */
export function PromotionCard({ epicId, repo, readOnly, onAction }: PromotionCardProps) {
    const check = usePromotionAction(epicId, repo.projectId)
    const { primary, secondary, check: checkable } = promotionActions(repo)
    const { pull, merge, history } = repo
    const text = pullText(repo)
    const button = (action: ConfirmedPromotionAction, variant: "default" | "outline") => (
        <ReasonButton variant={variant} size="sm" disabledReason={readOnly} onClick={() => onAction(action)}>
            {promotionActionLabel(action, repo)}
        </ReasonButton>
    )
    return (
        <motion.li variants={listItem} initial="hidden" animate="visible" aria-label={repo.projectName} className={PROMOTION_CARD}>
            <div className="space-y-1">
                <div className={PROMOTION_CARD_HEADER}>
                    <h4 className="min-w-0 break-words text-sm font-medium">{repo.projectName}</h4>
                    <Badge variant={TONES[repo.stage] ?? "secondary"}>{PROMOTION_STAGE_LABELS[repo.stage]}</Badge>
                </div>
                <p className="flex flex-wrap items-center gap-1 font-mono text-xs text-muted-foreground">
                    <span className="break-all">{repo.branch}</span> <ArrowRight className="h-3 w-3 shrink-0" aria-label="para" /> <span className="break-all">{repo.target}</span>
                </p>
            </div>
            {(pull || merge || repo.stage !== "developing") && <PromotionSteps repo={repo} />}
            {(pull || merge) && (
                <p className="text-xs text-muted-foreground">
                    <OutsideLink href={merge?.url ?? pull!.url}>{pull ? `PR #${pull.number}` : "PR final"}</OutsideLink>
                    {merge ? ` · mergeado em ${formatDateTime(merge.at)}${merge.via === "github" ? " pelo GitHub" : ""}` : text && ` · ${text}`}
                </p>
            )}
            <Notices repo={repo} />
            <PromotionContent repo={repo} />
            {history.length > 0 && (
                <p className="text-xs text-muted-foreground">
                    Entregas anteriores:{" "}
                    {history.map((item, index) => (
                        <span key={`${item.prNumber}-${item.at}`}>
                            {index > 0 && ", "}
                            {item.prUrl ? <OutsideLink href={item.prUrl}>{`PR #${item.prNumber}`}</OutsideLink> : "sem PR"} em {formatDateTime(item.at)}
                        </span>
                    ))}
                </p>
            )}
            {(primary || secondary || checkable) && (
                <div className={PROMOTION_CARD_ACTIONS}>
                    {primary && button(primary, "default")}
                    {secondary && button(secondary, "outline")}
                    {checkable && (
                        <Button type="button" variant="ghost" size="sm" aria-label={`Conferir agora a entrega de ${repo.projectName}`} disabled={check.isPending || Boolean(readOnly)} onClick={() => check.mutate({ action: "check" })}>
                            {check.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />} Conferir agora
                        </Button>
                    )}
                </div>
            )}
        </motion.li>
    )
}
