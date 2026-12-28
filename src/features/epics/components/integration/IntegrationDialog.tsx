"use client"

import { useState, type FormEvent } from "react"
import { AnimatePresence, motion } from "framer-motion"
import { zodResolver } from "@hookform/resolvers/zod"
import { Controller, useForm } from "react-hook-form"
import { Loader2 } from "lucide-react"
import { tabSwap } from "@/components/motion/presets"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { OptionTabs } from "@/components/ui/option-tabs"
import { apiErrorCode, apiErrorMessage } from "@/lib/api"
import { INTEGRATION_ERROR, INTEGRATION_MODE_LABELS, INTEGRATION_MODES, type IntegrationConfirmation, type IntegrationMode } from "../../integration/constants"
import { integrationChoiceSchema, type IntegrationChoice } from "../../integration/schemas"
import type { EpicRepoIntegrationDto, IntegrationPreviewDto } from "../../integration/types"
import { useIntegrationMutations } from "../../hooks/useEpicIntegrations"
import { BranchPicker } from "./BranchPicker"
import { IntegrationReview } from "./IntegrationReview"

interface FormValues {
    mode: IntegrationMode
    branch: string
}

interface Review {
    choice: IntegrationChoice
    /** Configuração que a pessoa viu: se outra tela mudar antes de confirmar, o servidor recusa. */
    current: string | null
    preview: IntegrationPreviewDto
}

const MODES = INTEGRATION_MODES.map((value) => ({ value, label: INTEGRATION_MODE_LABELS[value] }))

const HINTS: Record<IntegrationMode, (repo: EpicRepoIntegrationDto) => string> = {
    inherit: ({ central }) => (central ? `As mesas saem de ${central.base} e os PRs vão para ${central.target}, como na central.` : "Usa a base e o destino da central."),
    existing: () => "Escolha uma branch que já existe no GitHub.",
    create: ({ central }) => `O Opex cria a branch no GitHub a partir de ${central?.target ?? "o destino da central"}.`,
}

const choiceOf = ({ mode, branch }: FormValues): IntegrationChoice => (mode === "inherit" ? { mode } : { mode, branch: branch.trim() })

/** Escolhe a branch de um repositório e mostra as consequências antes de gravar. */
export function IntegrationDialog({ epicId, repo, onClose }: { epicId: string; repo: EpicRepoIntegrationDto; onClose: () => void }) {
    const { integration } = repo
    const { preview, configure } = useIntegrationMutations(epicId, repo.projectId)
    const form = useForm<FormValues>({ resolver: zodResolver(integrationChoiceSchema) as never, mode: "onChange", defaultValues: { mode: integration ? "existing" : "inherit", branch: integration?.branch ?? "" } })
    const [review, setReview] = useState<Review | null>(null)
    const [accepted, setAccepted] = useState<IntegrationConfirmation[]>([])
    const mode = form.watch("mode")
    const branch = form.watch("branch")
    const pending = preview.isPending || configure.isPending
    const unchanged = integration ? mode === "existing" && branch === integration.branch && integration.check?.status === "ok" && integration.state === "active" : mode === "inherit"

    const changeMode = (next: IntegrationMode) => {
        form.setValue("mode", next)
        form.setValue("branch", next === "create" ? repo.suggestion : next === "existing" ? (integration?.branch ?? "") : "")
        form.clearErrors()
        preview.reset()
    }
    const submit = (values: FormValues) => {
        const input = { choice: choiceOf(values), current: integration?.id ?? null }
        preview.mutate(input, {
            onSuccess: (result) => {
                setAccepted([])
                configure.reset()
                setReview({ ...input, preview: result })
            },
        })
    }
    const confirm = () => {
        if (!review) return
        configure.mutate(
            { choice: review.choice, current: review.current, confirmations: accepted, preview: review.preview.token },
            {
                onSuccess: onClose,
                // Algo mudou depois da prévia (rota ou avisos): mostra de novo para a pessoa decidir.
                onError: (error) => {
                    const code = apiErrorCode(error)
                    if (code !== INTEGRATION_ERROR.confirm && code !== INTEGRATION_ERROR.changed) return
                    preview.mutate(
                        { choice: review.choice, current: review.current },
                        {
                            onSuccess: (result) => {
                                setAccepted([])
                                setReview({ ...review, preview: result })
                            },
                        },
                    )
                },
            },
        )
    }
    // O diálogo do épico também é um formulário: sem isto, o envio daqui subiria até ele pelo React.
    const onSubmit = (event: FormEvent<HTMLFormElement>) => {
        event.stopPropagation()
        void form.handleSubmit(submit)(event)
    }
    const waiting = review ? review.preview.blockers.length > 0 || review.preview.confirmations.some((item) => !accepted.includes(item.id)) : false

    return (
        <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
                <form className="flex min-h-0 flex-1 flex-col" onSubmit={onSubmit}>
                    <DialogHeader className="shrink-0 border-b p-6 pr-12">
                        <DialogTitle>{review ? "Confirmar a mudança" : `Branch de ${repo.projectName}`}</DialogTitle>
                        <DialogDescription>{review ? `O que muda em ${repo.projectName} ao confirmar.` : "Base das próximas mesas deste repositório e destino dos PRs delas."}</DialogDescription>
                    </DialogHeader>
                    <div className="min-h-0 flex-1 overflow-y-auto p-6">
                        <AnimatePresence mode="wait" initial={false}>
                            {review ? (
                                <motion.div key="review" variants={tabSwap} initial="hidden" animate="visible" exit="exit">
                                    <IntegrationReview preview={review.preview} accepted={accepted} disabled={pending} onAccept={(id, on) => setAccepted((current) => (on ? [...current, id] : current.filter((item) => item !== id)))} />
                                </motion.div>
                            ) : (
                                <motion.div key="choose" variants={tabSwap} initial="hidden" animate="visible" exit="exit" className="space-y-4">
                                    <div className="space-y-1.5">
                                        <OptionTabs aria-label="Branch do repositório" size="md" options={MODES} value={mode} onChange={changeMode} disabled={pending} className="max-sm:flex-col" />
                                        <p className="text-xs text-muted-foreground">{HINTS[mode](repo)}</p>
                                    </div>
                                    {mode !== "inherit" && (
                                        <Field id="epic-integration-branch" label={mode === "create" ? "Nome da branch" : "Branch"} error={form.formState.errors.branch?.message}>
                                            {mode === "create" ? (
                                                <Input id="epic-integration-branch" className="font-mono text-xs" autoComplete="off" spellCheck={false} aria-invalid={form.formState.errors.branch ? true : undefined} disabled={pending} {...form.register("branch")} />
                                            ) : (
                                                <Controller
                                                    control={form.control}
                                                    name="branch"
                                                    render={({ field }) => <BranchPicker id="epic-integration-branch" epicId={epicId} projectId={repo.projectId} value={field.value} invalid={Boolean(form.formState.errors.branch)} onChange={field.onChange} />}
                                                />
                                            )}
                                        </Field>
                                    )}
                                </motion.div>
                            )}
                        </AnimatePresence>
                        {(review ? configure.error : preview.error) && (
                            <p role="alert" className="mt-4 text-sm text-destructive">
                                {apiErrorMessage(review ? configure.error : preview.error, "Não foi possível conferir a branch no GitHub")}
                            </p>
                        )}
                    </div>
                    <DialogFooter className="shrink-0 border-t px-6 py-4">
                        <Button type="button" variant="ghost" disabled={pending} onClick={() => (review ? setReview(null) : onClose())}>
                            {review ? "Voltar" : "Cancelar"}
                        </Button>
                        {review ? (
                            <Button key="confirm" type="button" disabled={pending || waiting} onClick={confirm}>
                                {pending && <Loader2 className="animate-spin" aria-hidden />} {review.choice.mode === "create" ? "Criar branch" : "Confirmar"}
                            </Button>
                        ) : (
                            <Button key="continue" type="submit" disabled={pending || unchanged}>
                                {pending && <Loader2 className="animate-spin" aria-hidden />} Continuar
                            </Button>
                        )}
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}
