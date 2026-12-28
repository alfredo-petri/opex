"use client"

import type { ModelVariantValue } from "@nandobfer/integracoes/modules/integrations/ia/features/ai/components/model-picker/ModelVariantFields"
import { useAiModels } from "@nandobfer/integracoes/modules/integrations/ia/features/ai/hooks/useAi"
import { useAdversarialSettings } from "@/features/adversarial-agent/hooks/useAdversarial"
import { adversaryAppliesTo } from "@/features/adversarial-agent/scope"
import { useEpicModelOverrides } from "@/features/epics/hooks/useEpicModels"
import { useTaskRefinement } from "@/features/refinement/hooks/useRefinement"
import { Button } from "@/components/ui/button"
import { WORKBENCH_MODEL_ROLE_LABELS, type WorkbenchModelRole } from "../../constants"
import { draftWorkbenchModels, type ModelOverride } from "../../logic"
import type { AgenticSettings } from "../../schemas"
import type { CentralDto } from "../../types"
import { ModelSettingsControl } from "./ModelSettingsControl"
import { MODEL_SOURCE_LABELS } from "./model-settings"
import { WorkbenchModelSections } from "./WorkbenchModelSections"

/** Papel da etapa inicial: a mesa nasce no planejamento. */
const START_ROLE = "planning"

interface StartWorkbenchModelSettingsProps {
    central: CentralDto
    taskId: string
    /** Épico da tarefa (`null` = nenhum); ausente enquanto a tarefa carrega. */
    epicId: string | null | undefined
    /** Configuração geral já carregada; ausente = controle oculto (sem modelos para mostrar). */
    settings?: AgenticSettings
    /** Trocas escolhidas na tela, por papel (enviadas ao abrir a mesa). */
    overrides: Partial<Record<WorkbenchModelRole, ModelOverride>>
    onChange: (role: WorkbenchModelRole, input: ModelVariantValue) => void
}

/**
 * Modelos na etapa inicial da mesa (antes de ela existir — OPE-134): o mesmo texto em uso e o mesmo
 * popover da mesa em andamento, com "Etapa atual" no Planejamento. A escolha fica **só na tela** e
 * vai junto do clique em "Abrir mesa e gerar o plano" (`modelOverrides`); a mesa nasce com ela, então o
 * primeiro turno já usa o modelo escolhido. Não é gravada na tarefa: abrir pela fila da central ou
 * recarregar a página volta aos padrões do épico, da central ou globais.
 *
 * As bases são as mesmas do servidor: modelos do épico (OPE-292), central, Agente Refinador (OPE-137) e Agente Adversário,
 * este só quando a revisão adversária roda nas mesas desta central (OPE-187).
 */
export function StartWorkbenchModelSettings({ central, taskId, epicId, settings, overrides, onChange }: StartWorkbenchModelSettingsProps) {
    const models = useAiModels("opencode")
    const epic = useEpicModelOverrides(epicId ?? null)
    const refiner = useTaskRefinement(taskId).data?.refinerModel ?? null
    const adversarial = useAdversarialSettings().data?.settings
    const adversary = adversarial && adversaryAppliesTo(adversarial, central.id) ? adversarial.agent : null
    if (epic.isError)
        return (
            <p role="alert" className="flex flex-wrap items-center gap-x-2 text-xs text-destructive">
                Não foi possível ler os modelos do épico.
                <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={epic.retry}>
                    Tentar novamente
                </Button>
            </p>
        )
    // Sem os modelos do épico, mostrar os da central anunciaria um modelo que a mesa não vai usar.
    if (!settings || epicId === undefined || !epic.overrides) return null
    const choices = draftWorkbenchModels(settings, central.config, overrides, epic.overrides, refiner, adversary)
    const choice = choices[START_ROLE]
    return (
        <ModelSettingsControl
            id="start-workbench-models"
            testId="start-workbench-model-settings"
            buttonLabel="Configurar modelos por etapa"
            models={models}
            inUse={{ label: WORKBENCH_MODEL_ROLE_LABELS[START_ROLE], choice, sourceText: choice.source ? MODEL_SOURCE_LABELS[choice.source] : undefined, highlighted: choice.overridden }}
        >
            <WorkbenchModelSections choices={choices} models={models} idPrefix="start-workbench-models" currentRole={START_ROLE} onChange={onChange} />
        </ModelSettingsControl>
    )
}
