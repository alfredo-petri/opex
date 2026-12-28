import { DevTask } from "@/lib/db/models/DevTask"
import { Epic } from "@/lib/db/models/Epic"
import { modelOverridesOf, type ModelOverrides } from "@/features/agentic/logic"

/**
 * Modelos por etapa do épico, para quem monta o turno (OPE-292). Leitura enxuta e sem importar o fluxo da mesa, que
 * depende daqui. Vale também para o épico concluído ou arquivado (mesas ainda abertas). Uma falha do banco sobe para
 * quem chama: o turno nunca segue em silêncio com o modelo da central.
 */
export async function epicModels(epicId: string): Promise<ModelOverrides> {
    const epic = await Epic.findOne({ taskId: epicId }).select({ modelOverrides: 1 }).lean()
    return modelOverridesOf(epic?.modelOverrides)
}

/** Modelos do épico atual da tarefa; `{}` = tarefa sem épico (ou épico que só herda). */
export async function taskEpicModels(taskId: string): Promise<ModelOverrides> {
    const task = await DevTask.findById(taskId).select({ epicId: 1 }).lean()
    return task?.epicId ? epicModels(task.epicId) : {}
}
