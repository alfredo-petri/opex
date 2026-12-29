"use client"

import { AnimatePresence, motion } from "framer-motion"
import { fadeUp } from "@/components/motion/presets"
import { Button } from "@/components/ui/button"
import { Field } from "@/components/ui/field"
import { FieldTrigger } from "@/components/ui/field-trigger"
import { OptionTabs } from "@/components/ui/option-tabs"
import { SearchPicker } from "@/components/ui/search-picker"
import type { TestPublicationDto } from "@/features/epics/telemetry/types"
import { formatCount } from "@/features/observability/format"
import { apiErrorMessage } from "@/lib/api"
import { RUN_ORIGIN_LABELS, RUN_ORIGINS } from "../../constants"
import { formatOnAir } from "../../format"
import type { NewRunState } from "../../hooks/useNewRun"
import { useTestPublications } from "../../hooks/usePrognostic"

const OPTIONS = RUN_ORIGINS.map((value) => ({ value, label: RUN_ORIGIN_LABELS[value] }))
const SEARCH_KEYS = ["projectName", "sha", "branch"]

const nameOf = ({ projectName, sha }: TestPublicationDto) => `${projectName} · ${sha.slice(0, 7)}`

/** De onde vêm as medições: produção ou uma publicação do ambiente de teste, inclusive encerrada (OPE-293). */
export function OriginField({ state: { epicId, origin, chooseOrigin, publicationId, choosePublication } }: { state: NewRunState }) {
    return (
        <div className="space-y-4">
            <Field id="new-run-origin" label="Dados">
                <OptionTabs id="new-run-origin" aria-label="Dados" className="w-full" options={OPTIONS} value={origin} onChange={chooseOrigin} />
            </Field>
            <AnimatePresence initial={false}>
                {origin === "test" && (
                    <motion.div key={epicId} variants={fadeUp} initial="hidden" animate="visible" exit="exit">
                        <PublicationField epicId={epicId} value={publicationId} onChange={choosePublication} />
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    )
}

function PublicationField({ epicId, value, onChange }: { epicId: string; value: string; onChange: (id: string) => void }) {
    const { data, error, isLoading, refetch } = useTestPublications(epicId, true)
    const items = data ?? []
    const chosen = items.find(({ id }) => id === value)
    if (error && !data)
        return (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
                {apiErrorMessage(error, "Não foi possível carregar as publicações.")}
                <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
                    Tentar novamente
                </Button>
            </div>
        )
    if (data?.length === 0) return <p className="text-sm text-muted-foreground">Este épico ainda não tem publicação com telemetria. Ao publicar o ambiente de teste, ligue &quot;Receber telemetria desta versão&quot;.</p>
    return (
        <Field id="new-run-publication" label="Publicação">
            <SearchPicker
                items={items}
                getKey={({ id }) => id}
                selectedKeys={value ? [value] : []}
                onPick={({ id }) => onChange(id)}
                searchKeys={SEARCH_KEYS}
                loading={isLoading}
                matchTriggerWidth
                placeholder="Projeto, commit ou branch"
                searchLabel="Buscar publicação"
                listLabel="Publicações"
                emptyText="Nenhuma publicação"
                emptySearchText="Nenhuma publicação encontrada"
                renderItem={(item) => (
                    <span className="min-w-0 flex-1">
                        <span className="block truncate">{nameOf(item)}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                            {formatOnAir(item)} · {item.batches === 0 ? "sem dados" : item.batches === 1 ? "1 lote" : `${formatCount(item.batches)} lotes`}
                        </span>
                    </span>
                )}
                trigger={<FieldTrigger id="new-run-publication" placeholder="Escolha a publicação" value={chosen && nameOf(chosen)} />}
            />
        </Field>
    )
}
