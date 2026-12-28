"use client"

import { useState, type ReactNode } from "react"
import { AnimatePresence, motion } from "framer-motion"
import { OptionTabs } from "@/components/ui/option-tabs"
import { ModelVariantFields, type ModelVariantValue } from "@nandobfer/integracoes/modules/integrations/ia/features/ai/components/model-picker/ModelVariantFields"
import type { AiModelDto } from "@nandobfer/integracoes/modules/integrations/ia/ai/providers"
import type { ModelChoiceDto } from "../../types"
import { MODEL_SOURCE_LABELS, describeChoice } from "./model-settings"

type Mode = "inherit" | "custom"

interface RoleModelOverrideFieldsProps {
    id: string
    choice: ModelChoiceDto
    models: { data?: AiModelDto[]; isError?: boolean; isLoading: boolean; error?: unknown }
    /** "Padrão do épico" ou "Padrão da central" (mesa), "Padrão da mesa" (fork) ou "Padrão da central" (épico). */
    inheritLabel: string
    /** "Personalizar nesta mesa", "Personalizar neste fork" ou "Personalizar neste épico". */
    customLabel: string
    /** Resumo do valor herdado, quando ele não é um só (épico com centrais diferentes). */
    inheritedSummary?: ReactNode
    disabled?: boolean
    /** Grava na hora: modelo/variante próprios ou `model: null` (voltar ao padrão). */
    onChange: (input: ModelVariantValue) => void
}

/**
 * Modelo de uma etapa na mesa ou no fork, no padrão da aba Agentes da central: herda o padrão
 * (resumo com a origem) ou personaliza modelo e variante. "Personalizar" só abre os campos com o
 * valor herdado; a gravação acontece ao escolher um modelo ou uma variante.
 */
export function RoleModelOverrideFields({ id, choice, models, inheritLabel, customLabel, inheritedSummary, disabled = false, onChange }: RoleModelOverrideFieldsProps) {
    const [customizing, setCustomizing] = useState(false)
    const mode: Mode = choice.overridden || customizing ? "custom" : "inherit"
    const inherited = choice.inherited ?? { model: choice.model, variant: choice.variant }
    const inheritedSource = choice.inheritedSource ?? (choice.overridden ? undefined : choice.source)
    const value = choice.overridden ? { model: choice.model, variant: choice.variant } : inherited
    return (
        <div className="space-y-3">
            <OptionTabs<Mode>
                id={`${id}-mode`}
                options={[
                    { value: "inherit", label: inheritLabel },
                    { value: "custom", label: customLabel },
                ]}
                value={mode}
                disabled={disabled}
                onChange={(next) => {
                    setCustomizing(next === "custom")
                    if (next === "inherit" && choice.overridden) onChange({ model: null, variant: null })
                }}
                className="w-full"
            />
            <AnimatePresence mode="wait" initial={false}>
                {mode === "inherit" ? (
                    <motion.div key="inherit" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} className="text-sm text-muted-foreground" data-testid={`${id}-inherited`}>
                        {inheritedSummary ?? (
                            <p>
                                {describeChoice(inherited, models.data)}
                                {inheritedSource ? ` · ${MODEL_SOURCE_LABELS[inheritedSource]}` : ""}
                            </p>
                        )}
                    </motion.div>
                ) : (
                    <motion.div key="custom" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }} className="grid gap-3">
                        <ModelVariantFields id={id} value={value} models={models} disabled={disabled} onChange={(next) => next.model && onChange(next)} />
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    )
}
