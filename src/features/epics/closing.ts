import type { BoardColumnView } from "@/features/tasks/board"
import type { EpicSummaryDto } from "./types"

/** Coluna que concluir ou arquivar pode remover: a do épico ou a de uma remoção interrompida que ainda está no quadro. */
export function closingColumnKey(epic: Pick<EpicSummaryDto, "columnKey" | "removingColumnKey">, columns: readonly Pick<BoardColumnView, "key">[]): string | null {
    if (epic.columnKey) return epic.columnKey
    return columns.find((column) => column.key === epic.removingColumnKey)?.key ?? null
}
