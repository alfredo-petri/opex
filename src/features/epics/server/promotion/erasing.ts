import type { IEpic } from "@/lib/db/models/Epic"
import { EpicPromotion } from "@/lib/db/models/EpicPromotion"

/**
 * Apagar a branch e arquivar o épico nunca se cruzam (OPE-291). As duas ações duram mais que a trava dos vínculos, então cada
 * uma grava a própria reserva e confere a da outra sob essa trava. Reserva de um processo que caiu vence sozinha.
 */

/** Uma chamada ao GitHub, com folga sobre o tempo limite dela (`GITHUB_TIMEOUT_MS`). */
export const ERASE_MS = 60_000

/** Folga para mover os cards da coluna do épico. */
export const ARCHIVE_MS = 2 * 60_000

export const isErasingBranch = async (epicId: string): Promise<boolean> => Boolean(await EpicPromotion.exists({ epicId, "cleanup.erasingUntil": { $gt: new Date() } }))

export const isArchiving = ({ archiving }: Pick<IEpic, "archiving">): boolean => Boolean(archiving) && new Date(archiving!.until).getTime() > Date.now()
