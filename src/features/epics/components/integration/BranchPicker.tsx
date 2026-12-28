"use client"

import { useState } from "react"
import { FieldTrigger } from "@/components/ui/field-trigger"
import { SearchPicker } from "@/components/ui/search-picker"
import { useDebouncedSearch } from "@/hooks/useDebouncedSearch"
import { apiErrorMessage } from "@/lib/api"
import { useIntegrationBranches } from "../../hooks/useEpicIntegrations"

interface BranchPickerProps {
    id: string
    epicId: string
    projectId: string
    value: string
    invalid: boolean
    onChange: (branch: string) => void
}

/** Branch que já existe no GitHub, com busca; as que não servem aparecem com o motivo. */
export function BranchPicker({ id, epicId, projectId, value, invalid, onChange }: BranchPickerProps) {
    const [open, setOpen] = useState(false)
    const [search, setSearch] = useState("")
    const [, type] = useDebouncedSearch(search, setSearch, 300)
    const { data, isLoading, isFetching, error } = useIntegrationBranches(epicId, projectId, search.trim(), open)
    return (
        <SearchPicker
            trigger={<FieldTrigger id={id} placeholder="Escolha a branch" value={value ? <span className="font-mono text-xs">{value}</span> : undefined} invalid={invalid} />}
            items={data?.branches ?? []}
            getKey={(branch) => branch.name}
            renderItem={(branch) => (
                <span className="min-w-0 flex-1">
                    <span className="block break-all font-mono text-xs">{branch.name}</span>
                    {(branch.conflict || branch.protected) && <span className="block text-xs text-muted-foreground">{branch.conflict ?? "Protegida no GitHub"}</span>}
                </span>
            )}
            onPick={(branch) => onChange(branch.name)}
            disabledReason={(branch) => branch.conflict ?? false}
            selectedKeys={value ? [value] : []}
            onSearchChange={type}
            onOpenChange={(next) => {
                setOpen(next)
                if (!next) setSearch("")
            }}
            loading={isLoading}
            fetching={isFetching}
            matchTriggerWidth
            searchLabel="Buscar branch"
            listLabel="Branches do repositório"
            loadingText="Carregando as branches…"
            emptyText={error ? apiErrorMessage(error, "Não foi possível ler as branches no GitHub") : "Nenhuma branch no repositório"}
            emptySearchText={error ? apiErrorMessage(error, "Não foi possível ler as branches no GitHub") : "Nenhuma branch com esse nome"}
            footer={data?.truncated ? <p className="px-2 py-1.5 text-xs text-muted-foreground">Há mais branches. Digite parte do nome para encontrar.</p> : undefined}
        />
    )
}
