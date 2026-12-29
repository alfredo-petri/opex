import { urlFilterCodecs, type UrlFilterSchema } from "@/hooks/useUrlFilters"
import { dayCodec } from "@/lib/list/day-filter"
import { ENGINE_LABELS, PROGNOSTIC_ENGINES, RUN_ORIGIN_LABELS, RUN_ORIGINS, RUN_STATUS_LABELS, RUN_STATUSES, type PrognosticEngine, type RunOrigin, type RunStatus } from "./constants"

/** Filtros da aba Análises, na URL; o recorte é feito pela API. Módulo puro. */

export interface RunFilters {
    q: string
    epico: string
    estados: RunStatus[]
    motores: PrognosticEngine[]
    origens: RunOrigin[]
    inicio: string
    fim: string
}

export type RunListParams = Partial<Record<"q" | "epicId" | "statuses" | "engines" | "origins" | "from" | "to", string>>

export const DEFAULT_RUN_FILTERS: RunFilters = { q: "", epico: "", estados: [], motores: [], origens: [], inicio: "", fim: "" }

export const RUN_FILTER_SCHEMA: UrlFilterSchema<RunFilters> = {
    q: urlFilterCodecs.string(),
    epico: { parse: (raw, fallback) => (raw && /^[a-f0-9]{24}$/i.test(raw) ? raw : fallback), serialize: (value) => value },
    estados: urlFilterCodecs.strings<RunStatus>(RUN_STATUSES),
    motores: urlFilterCodecs.strings<PrognosticEngine>(PROGNOSTIC_ENGINES),
    origens: urlFilterCodecs.strings<RunOrigin>(RUN_ORIGINS),
    inicio: dayCodec,
    fim: dayCodec,
}

export const RUN_STATUS_OPTIONS = RUN_STATUSES.map((value) => ({ value, label: RUN_STATUS_LABELS[value] }))
export const ENGINE_OPTIONS = PROGNOSTIC_ENGINES.map((value) => ({ value, label: ENGINE_LABELS[value] }))
export const ORIGIN_OPTIONS = RUN_ORIGINS.map((value) => ({ value, label: RUN_ORIGIN_LABELS[value] }))

export const hasRunFilters = ({ q, epico, estados, motores, origens, inicio, fim }: RunFilters) => Boolean(q.trim() || epico || inicio || fim || estados.length || motores.length || origens.length)

export function toRunListParams({ q, epico, estados, motores, origens, inicio, fim }: RunFilters): RunListParams {
    return {
        ...(q.trim() ? { q: q.trim() } : {}),
        ...(epico ? { epicId: epico } : {}),
        ...(estados.length ? { statuses: estados.join(",") } : {}),
        ...(motores.length ? { engines: motores.join(",") } : {}),
        ...(origens.length ? { origins: origens.join(",") } : {}),
        ...(inicio ? { from: inicio } : {}),
        ...(fim ? { to: fim } : {}),
    }
}
