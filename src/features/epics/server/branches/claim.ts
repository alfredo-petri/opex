import { randomUUID } from "node:crypto"
import { DomainError } from "@/lib/api/route"
import { EpicBranchSync, type IEpicBranchSync } from "@/lib/db/models/EpicBranches"
import { BRANCHES_ERROR } from "../../branches/rules"

/**
 * Posse de uma sincronização (OPE-290): só um processo por vez decide concluir, cancelar ou encerrar uma operação, e toda
 * gravação dela exige a posse. A gravação no GitHub não depende do prazo: a branch auxiliar do merge entra na mesma troca
 * condicionada, e quem cancela a apaga antes de fechar o PR (`land.ts`).
 */

/** Uma operação sem notícia por mais tempo que isto perdeu o processo que a conduzia. */
export const SYNC_GRACE_MS = 90_000

type Claimed = Pick<IEpicBranchSync, "_id" | "status" | "holder">

export const newHolder = () => randomUUID()
export const heldFilter = ({ _id, status, holder }: Claimed) => ({ _id, status, holder: holder ?? null, openKey: { $ne: null } })

export const lostSync = () => new DomainError(409, "Esta sincronização está sendo concluída ou cancelada por outro pedido. Aguarde alguns instantes.", BRANCHES_ERROR.busy)

export const isHeld = ({ holder, updatedAt }: Pick<IEpicBranchSync, "holder" | "updatedAt">, now = Date.now()) => Boolean(holder) && now - new Date(updatedAt).getTime() < SYNC_GRACE_MS

/** Assume a operação como foi lida; `null` = outro pedido está com ela, ou ela mudou desde a leitura. */
export async function claimSync(doc: IEpicBranchSync): Promise<IEpicBranchSync | null> {
    if (isHeld(doc)) return null
    const own = { holder: newHolder(), updatedAt: new Date() }
    const { matchedCount } = await EpicBranchSync.updateOne(heldFilter(doc), { $set: own })
    return matchedCount ? { ...doc, ...own } : null
}

/** Confirma a posse e renova o prazo, logo antes de uma escrita no GitHub. */
export async function assertHeld(doc: Claimed): Promise<void> {
    const { matchedCount } = await EpicBranchSync.updateOne(heldFilter(doc), { $set: { updatedAt: new Date() } })
    if (!matchedCount) throw lostSync()
}

export const releaseSync = (doc: Claimed) => EpicBranchSync.updateOne(heldFilter(doc), { $set: { holder: null } })

/** A operação continua aberta nas mãos de outro pedido. */
export const heldByOther = async ({ _id, holder }: Claimed) => Boolean(await EpicBranchSync.exists({ _id, openKey: { $ne: null }, holder: { $nin: [null, holder] } }))
