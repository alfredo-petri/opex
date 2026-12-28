"use client"

import { useEffect, useState } from "react"
import { AnimatePresence, motion } from "framer-motion"
import { useForm, type Control, type FieldErrors } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { epicExecutionConfigSchema } from "../../execution/schemas"
import type { EpicEditValues } from "../../hooks/useSaveEpic"
import { epicIdentitySchema } from "../../schemas"
import type { EpicSummaryDto } from "../../types"
import { EpicAppearanceFields, type EpicAppearanceValues } from "../fields/EpicAppearanceFields"
import { EpicExecutionFields, type EpicExecutionValues } from "../fields/EpicExecutionFields"
import { EpicIntegrationSection } from "../integration/EpicIntegrationSection"
import { EpicModelsTab } from "../fields/EpicModelsTab"

export type EpicEditTab = "general" | "models"

const schema = epicIdentitySchema.pick({ title: true, color: true, icon: true, columnName: true }).extend({ execution: epicExecutionConfigSchema })

const valuesOf = ({ title, color, icon, columnName, execution: { mode, maxParallel, flow } }: EpicSummaryDto): EpicEditValues => ({ title, color, icon, columnName, execution: { mode, maxParallel, flow } })

interface EpicEditDialogProps {
    epic: EpicSummaryDto
    open: boolean
    /** Aba mostrada ao abrir. */
    initialTab?: EpicEditTab
    submitting: boolean
    onSubmit: (values: EpicEditValues) => Promise<void> | void
    onClose: () => void
}

const PANE = { initial: { opacity: 0, y: 6 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: -6 }, transition: { duration: 0.15 } }

/**
 * Editar o épico em duas abas. **Geral**: nome, aparência e execução, gravados no Salvar (a coluna acompanha o nome, a cor
 * e o ícone). **Modelos por etapa** (OPE-292): cada troca é gravada na hora, fora do formulário.
 */
export function EpicEditDialog({ epic, open, initialTab = "general", submitting, onSubmit, onClose }: EpicEditDialogProps) {
    const [tab, setTab] = useState<EpicEditTab>(initialTab)
    const [wasOpen, setWasOpen] = useState(open)
    if (open !== wasOpen) {
        setWasOpen(open)
        if (open) setTab(initialTab)
    }
    const form = useForm<EpicEditValues>({ resolver: zodResolver(schema), mode: "onChange", defaultValues: valuesOf(epic) })
    const [stopping, setStopping] = useState<EpicEditValues | null>(null)
    useEffect(() => {
        // Só ao abrir: uma atualização em tempo real não apaga o que está sendo digitado.
        if (open) form.reset(valuesOf(epic))
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, form])
    const { errors, isDirty: dirty } = form.formState
    const submit = (values: EpicEditValues) => (epic.execution.state === "running" && values.execution.mode !== "automatic" ? setStopping(values) : onSubmit(values))

    return (
        <Dialog open={open} onOpenChange={(next) => !next && !submitting && onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
                <DialogHeader className="shrink-0 p-6 pb-4 pr-12">
                    <DialogTitle>Editar o épico {epic.code}</DialogTitle>
                    <DialogDescription>
                        {tab === "general" ? "O nome, a cor e o ícone também valem para a coluna do épico no quadro. Mudar a execução não abre nenhuma mesa." : "Modelo e variante de cada etapa nas mesas das tarefas do épico."}
                    </DialogDescription>
                </DialogHeader>
                <Tabs value={tab} onValueChange={(next) => setTab(next as EpicEditTab)} className="shrink-0 border-b px-6 pb-4">
                    <TabsList role="tablist" aria-label="Editar o épico" className="grid w-full grid-cols-2">
                        <TabsTrigger value="general" disabled={submitting}>
                            Geral
                        </TabsTrigger>
                        <TabsTrigger value="models" disabled={submitting}>
                            Modelos por etapa
                        </TabsTrigger>
                    </TabsList>
                </Tabs>
                <AnimatePresence mode="wait" initial={false}>
                    {tab === "general" ? (
                        <motion.form key="general" {...PANE} className="flex min-h-0 flex-1 flex-col" onSubmit={form.handleSubmit(submit)}>
                            <div role="tabpanel" aria-label="Geral" className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6">
                                <Field id="epic-edit-title" label="Título" error={errors.title?.message}>
                                    <Input id="epic-edit-title" aria-invalid={errors.title ? true : undefined} {...form.register("title")} />
                                </Field>
                                <EpicAppearanceFields control={form.control as unknown as Control<EpicAppearanceValues>} errors={errors} idPrefix="epic-edit" />
                                <EpicExecutionFields control={form.control as unknown as Control<EpicExecutionValues>} errors={errors as FieldErrors<EpicExecutionValues>} idPrefix="epic-edit-execution" />
                                <EpicIntegrationSection epicId={epic.id} />
                            </div>
                            <DialogFooter className="shrink-0 border-t px-6 py-4">
                                <Button type="button" variant="ghost" onClick={onClose} disabled={submitting}>
                                    Cancelar
                                </Button>
                                <Button type="submit" disabled={submitting || !form.formState.isValid}>
                                    {submitting && <Loader2 className="animate-spin" aria-hidden />} Salvar
                                </Button>
                            </DialogFooter>
                        </motion.form>
                    ) : (
                        <motion.div key="models" {...PANE} className="flex min-h-0 flex-1 flex-col">
                            <div role="tabpanel" aria-label="Modelos por etapa" className="min-h-0 flex-1 overflow-y-auto p-6">
                                <EpicModelsTab epicId={epic.id} />
                            </div>
                            <DialogFooter className="shrink-0 items-center border-t px-6 py-4">
                                {dirty && <p className="text-xs text-muted-foreground sm:mr-auto">A aba Geral tem mudanças não salvas.</p>}
                                <Button type="button" variant="outline" onClick={onClose}>
                                    Fechar
                                </Button>
                            </DialogFooter>
                        </motion.div>
                    )}
                </AnimatePresence>
                <ConfirmDialog
                    open={stopping !== null}
                    onOpenChange={(next) => !next && setStopping(null)}
                    title="Sair do modo Automático?"
                    description="O épico está em execução e será pausado. As mesas em andamento continuam; nenhuma nova abre sozinha."
                    confirmLabel="Pausar e salvar"
                    pending={submitting}
                    onConfirm={() => {
                        if (stopping) void onSubmit(stopping)
                        setStopping(null)
                    }}
                />
            </DialogContent>
        </Dialog>
    )
}
