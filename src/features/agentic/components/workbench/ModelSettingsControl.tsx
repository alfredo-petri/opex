"use client"

import type { ReactNode } from "react"
import { AnimatePresence, motion } from "framer-motion"
import type { AiModelDto } from "@nandobfer/integracoes/modules/integrations/ia/ai/providers"
import { ModelInUse } from "./ModelInUse"
import { ModelSettingsPopover } from "./ModelSettingsPopover"
import type { ModelInUseText } from "./model-settings"

type Models = { data?: AiModelDto[]; isError?: boolean; isLoading: boolean; error?: unknown }

interface ModelSettingsControlProps {
    id: string
    /** `data-testid` do bloco (mesa, fork ou etapa inicial). */
    testId: string
    /** Nome acessível e dica do botão de configuração. */
    buttonLabel: string
    models: Models
    /** Texto do modelo em uso; `null` mostra só o botão. */
    inUse: ModelInUseText | null
    /** Modelo do próximo turno, quando difere do que está em uso no turno em andamento. */
    next?: ModelInUseText | null
    /** Texto ao vivo da gravação, lido por leitores de tela. */
    liveText?: string | null
    className?: string
    /** Seções do popover de cada tela. */
    children: ReactNode
}

/**
 * Modelo em uso (texto + botão único que abre "Modelos por etapa") compartilhado pela mesa em
 * andamento, pelo fork e pela etapa inicial da mesa (ela ocupa o mesmo lugar relativo: à esquerda do
 * botão principal). As seções vêm de `WorkbenchModelSections` em cada tela.
 */
export function ModelSettingsControl({ id, testId, buttonLabel, models, inUse, next = null, liveText = null, className, children }: ModelSettingsControlProps) {
    return (
        <div className="flex min-w-0 items-center gap-2" data-testid={testId}>
            {inUse && (
                <div className="flex min-w-0 flex-col">
                    <ModelInUse {...inUse} models={models.data} />
                    <AnimatePresence initial={false}>
                        {next && (
                            <motion.div key="next" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.18 }} className="overflow-hidden">
                                <ModelInUse {...next} models={models.data} testId="model-next-turn" />
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>
            )}
            <ModelSettingsPopover id={id} label={buttonLabel} liveText={liveText} className={className}>
                {children}
            </ModelSettingsPopover>
        </div>
    )
}
