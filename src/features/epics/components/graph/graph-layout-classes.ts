/** Classes compartilhadas entre a página do grafo e o esqueleto dela. */

export const GRAPH_HEADER_CLASS = "space-y-2"
export const GRAPH_FRAME_CLASS = "relative flex min-h-0 flex-col overflow-hidden rounded-lg border bg-background"

/** Celular: voltar, título em até duas linhas e trocar de épico; depois selos com o progresso, e os contadores. */
export const GRAPH_MOBILE_HEADER_CLASS = "space-y-1"
export const GRAPH_MOBILE_TITLE_ROW_CLASS = "flex min-h-11 min-w-0 items-center gap-1"
export const GRAPH_MOBILE_STATE_ROW_CLASS = "flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1"
/** Reservada mesmo sem contadores, para o quadro não subir quando os dados chegam. */
export const GRAPH_MOBILE_COUNTERS_ROW_CLASS = "flex min-h-5 items-center"
/** Linha única de controles do celular (57 px). */
export const GRAPH_MOBILE_TOOLBAR_CLASS = "flex shrink-0 items-center gap-1.5 border-b bg-card px-2 py-1.5"

/** Abaixo disso a página rola em vez de espremer o canvas. */
export const GRAPH_MIN_HEIGHT = 420
