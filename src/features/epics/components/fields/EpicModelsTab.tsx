"use client"

import { AnimatePresence, motion } from "framer-motion"
import { Info } from "lucide-react"
import type { AiModelDto } from "@nandobfer/integracoes/modules/integrations/ia/ai/providers"
import { useAiModels } from "@nandobfer/integracoes/modules/integrations/ia/features/ai/hooks/useAi"
import { ErrorState } from "@/components/feedback/ErrorState"
import { Skeleton } from "@/components/ui/skeleton"
import { ModelRoleSection } from "@/features/agentic/components/workbench/ModelRoleSection"
import { describeChoice, MODEL_SOURCE_LABELS } from "@/features/agentic/components/workbench/model-settings"
import { inheritLabelOf } from "@/features/agentic/components/workbench/WorkbenchModelSections"
import { WORKBENCH_MODEL_ROLES } from "@/features/agentic/constants"
import { apiErrorMessage } from "@/lib/api"
import { useEpicModels, useSetEpicModel } from "../../hooks/useEpicModels"
import type { EpicRoleModelDto } from "../../types"

type Models = { data?: AiModelDto[]; isError?: boolean; isLoading: boolean; error?: unknown }

/** Valor herdado quando as centrais do épico divergem: uma linha por projeto. */
function CentralValues({ lines, models }: { lines: NonNullable<EpicRoleModelDto["byCentral"]>; models?: AiModelDto[] }) {
    return (
        <ul className="space-y-1">
            {lines.map((line, index) => (
                <li key={`${line.project}-${index}`} className="break-words">
                    <span className="text-foreground">{line.project ?? "Sem central"}:</span> {describeChoice(line, models)} · {MODEL_SOURCE_LABELS[line.source]}
                </li>
            ))}
        </ul>
    )
}

function EpicModelRole({ epicId, item, models, editable }: { epicId: string; item: EpicRoleModelDto; models: Models; editable: boolean }) {
    const save = useSetEpicModel(epicId, item.role)
    return (
        <div>
            <ModelRoleSection
                id={`epic-models-${item.role}`}
                role={item.role}
                choice={item.choice}
                pending={save.isPending}
                inheritLabel={inheritLabelOf(item.role)}
                customLabel="Personalizar neste épico"
                inheritedSummary={item.byCentral ? <CentralValues lines={item.byCentral} models={models.data} /> : undefined}
                disabled={!editable}
                models={models}
                onChange={(input) => save.mutate(input)}
            />
            <AnimatePresence initial={false}>
                {save.isError && (
                    <motion.p key="error" role="alert" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} className="px-2 pb-3 text-sm text-destructive">
                        {apiErrorMessage(save.error, "Não foi possível trocar o modelo")}
                    </motion.p>
                )}
            </AnimatePresence>
        </div>
    )
}

/** Aba "Modelos por etapa" do Editar épico: cada troca é gravada na hora e vale para as mesas que herdam do épico. */
export function EpicModelsTab({ epicId }: { epicId: string }) {
    const query = useEpicModels(epicId)
    const models = useAiModels("opencode")
    if (query.isLoading)
        return (
            <div className="space-y-5" aria-label="Carregando os modelos do épico">
                <Skeleton className="h-10 w-full" />
                {WORKBENCH_MODEL_ROLES.map((role) => (
                    <div key={role} className="space-y-3 px-2">
                        <Skeleton className="h-4 w-40" />
                        <Skeleton className="h-9 w-full" />
                        <Skeleton className="h-5 w-56" />
                    </div>
                ))}
            </div>
        )
    if (!query.data) return <ErrorState title="Não foi possível carregar os modelos do épico" description={apiErrorMessage(query.error, "Tente novamente.")} onRetry={() => void query.refetch()} />
    const { editable, roles } = query.data
    return (
        <div className="space-y-4">
            {query.isRefetchError && (
                <ErrorState title="Não foi possível atualizar a herança" description="Os modelos herdados podem estar desatualizados. As alterações confirmadas continuam salvas." onRetry={() => void query.refetch()} />
            )}
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
                <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                {editable
                    ? "Cada troca é salva na hora e vale a partir do próximo turno das mesas que herdam do épico. O modelo escolhido na própria mesa continua valendo nela."
                    : "O épico não está ativo: os modelos ficam só para consulta e continuam valendo para as mesas abertas. Retome o desenvolvimento para mudá-los."}
            </p>
            <div className="divide-y">
                {roles.map((item) => (
                    <EpicModelRole key={item.role} epicId={epicId} item={item} models={models} editable={editable} />
                ))}
            </div>
        </div>
    )
}
