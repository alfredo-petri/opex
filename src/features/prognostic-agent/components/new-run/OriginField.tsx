"use client"

import { useState } from "react"
import { AnimatePresence, motion } from "framer-motion"
import { fadeUp } from "@/components/motion/presets"
import { Button } from "@/components/ui/button"
import { Field } from "@/components/ui/field"
import { FieldTrigger } from "@/components/ui/field-trigger"
import { OptionTabs } from "@/components/ui/option-tabs"
import { SearchPicker } from "@/components/ui/search-picker"
import type { TestPublicationDto } from "@/features/epics/telemetry/types"
import { formatCount } from "@/features/observability/format"
import { useDebouncedSearch } from "@/hooks/useDebouncedSearch"
import { apiErrorMessage } from "@/lib/api"
import { RUN_ORIGIN_LABELS, RUN_ORIGINS } from "../../constants"
import { formatOnAir } from "../../format"
import type { NewRunState } from "../../hooks/useNewRun"
import { useTestPublications } from "../../hooks/usePrognostic"

const OPTIONS = RUN_ORIGINS.map((value) => ({ value, label: RUN_ORIGIN_LABELS[value] }))

const nameOf = ({ projectName, sha }: Pick<TestPublicationDto, "projectName" | "sha">) => `${projectName} · ${sha.slice(0, 7)}`

/** De onde vêm as medições: produção ou uma publicação do ambiente de teste, inclusive encerrada (OPE-293). */
export function OriginField({ state: { epicId, origin, chooseOrigin, publicationId, choosePublication, preview } }: { state: NewRunState }) {
    return (
        <div className="space-y-4">
            <Field id="new-run-origin" label="Dados">
                <OptionTabs id="new-run-origin" aria-label="Dados" className="w-full" options={OPTIONS} value={origin} onChange={chooseOrigin} />
            </Field>
            <AnimatePresence initial={false}>
                {origin === "test" && (
                    <motion.div key={epicId} variants={fadeUp} initial="hidden" animate="visible" exit="exit">
                        <PublicationField epicId={epicId} value={publicationId} current={preview?.origin ?? null} onChange={choosePublication} />
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    )
}

interface PublicationFieldProps {
    epicId: string
    value: string
    /** A publicação já conferida: pode não estar entre as listadas. */
    current: Pick<TestPublicationDto, "projectName" | "sha"> | null
    onChange: (id: string) => void
}

function PublicationField({ epicId, value, current, onChange }: PublicationFieldProps) {
    const [search, setSearch] = useState("")
    const [, type] = useDebouncedSearch(search, setSearch, 300)
    const [picked, setPicked] = useState<TestPublicationDto | null>(null)
    const { data, error, isLoading, isFetching, isPlaceholderData, refetch, hasNextPage, fetchNextPage } = useTestPublications(epicId, search.trim())
    const items = data?.pages.flatMap(({ publications }) => publications) ?? []
    const chosen = value ? (items.find(({ id }) => id === value) ?? (picked?.id === value ? picked : current)) : null
    if (error && !data)
        return (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
                {apiErrorMessage(error, "Não foi possível carregar as publicações.")}
                <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
                    Tentar novamente
                </Button>
            </div>
        )
    if (data && items.length === 0 && !search && !isPlaceholderData) return <p className="text-sm text-muted-foreground">Este épico ainda não tem publicação com telemetria. Ao publicar o ambiente de teste, ligue &quot;Receber telemetria desta versão&quot;.</p>
    return (
        <Field id="new-run-publication" label="Publicação">
            <SearchPicker
                items={items}
                getKey={({ id }) => id}
                selectedKeys={value ? [value] : []}
                onPick={(item) => {
                    setPicked(item)
                    onChange(item.id)
                }}
                onSearchChange={type}
                loading={isLoading}
                fetching={isFetching}
                matchTriggerWidth
                placeholder="Projeto, commit, branch ou entrega"
                searchLabel="Buscar publicação"
                listLabel="Publicações"
                emptyText="Nenhuma publicação"
                emptySearchText={error ? apiErrorMessage(error, "Não foi possível buscar as publicações.") : "Nenhuma publicação encontrada"}
                maxVisible={Number.POSITIVE_INFINITY}
                footer={
                    hasNextPage && !isPlaceholderData ? (
                        <Button type="button" variant="ghost" size="sm" className="w-full" disabled={isFetching} onClick={() => void fetchNextPage()}>
                            {error ? "Não carregou. Tentar de novo" : "Mostrar mais antigas"}
                        </Button>
                    ) : undefined
                }
                renderItem={(item) => (
                    <span className="min-w-0 flex-1">
                        <span className="block truncate">{nameOf(item)}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                            {formatOnAir(item)} · {item.batches === 0 ? "sem dados" : item.batches === 1 ? "1 lote" : `${formatCount(item.batches)} lotes`}
                        </span>
                    </span>
                )}
                trigger={<FieldTrigger id="new-run-publication" placeholder="Escolha a publicação" value={chosen ? nameOf(chosen) : undefined} />}
            />
        </Field>
    )
}
