import { TaskDelivery, type ITaskDelivery } from "@/lib/db/models/Epic"

const ATTEMPTS = 10

/**
 * Grava os fatos de uma entrega a partir do que está no banco agora. Mesa, rotina e tela gravam a mesma entrega: se outra
 * gravação entrou no intervalo, a mudança é recalculada sobre ela, e nenhuma das duas se perde. `null` = nada a gravar.
 */
export async function saveDelivery(key: string, change: (known: ITaskDelivery) => Partial<ITaskDelivery> | null): Promise<void> {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        const known = (await TaskDelivery.findOne({ key }).lean()) as ITaskDelivery | null
        if (!known) {
            await TaskDelivery.updateOne({ key }, { $setOnInsert: { prs: [] } }, { upsert: true }).catch((error: unknown) => {
                if ((error as { code?: number }).code !== 11000) throw error
            })
            continue
        }
        // Entrega gravada só com a falha da consulta ainda não tem a lista de PRs.
        const fields = change({ ...known, prs: known.prs ?? [] })
        if (!fields) return
        // `null` também casa com a entrega gravada antes de existir a revisão.
        const saved = await TaskDelivery.updateOne({ key, revision: known.revision ?? null }, { $set: fields, $inc: { revision: 1 } })
        if (saved.matchedCount) return
    }
    throw new Error("A entrega mudou várias vezes durante a gravação")
}
