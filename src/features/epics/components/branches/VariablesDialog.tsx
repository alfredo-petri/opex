"use client"

import { useState } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { FileText, Loader2, Plus, Trash2 } from "lucide-react"
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form"
import { toast } from "sonner"
import type { z } from "zod"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { FieldTrigger } from "@/components/ui/field-trigger"
import { IconAction } from "@/components/ui/icon-action"
import { Input } from "@/components/ui/input"
import { SearchPicker } from "@/components/ui/search-picker"
import { SecretValueInput } from "@/components/ui/secret-value-input"
import { apiErrorMessage } from "@/lib/api"
import { ImportEnvTextDialog } from "@/features/environments/components/ImportEnvTextDialog"
import { parseEnvText, upsertEnvVars } from "@/features/environments/env-import"
import { environmentVariablesSchema, type EnvironmentVariablesInput } from "../../branches/schemas"
import type { EpicBranchRepoDto } from "../../branches/types"
import { useEnvironmentVariables } from "../../hooks/useEpicBranches"

type FormValues = z.input<typeof environmentVariablesSchema>

const FLAGS = [
    { name: "noDatabase", label: "Este projeto não usa banco" },
    { name: "noProduction", label: "Este projeto não tem produção" },
] as const

/** Variáveis do ambiente de teste de um repositório. O valor salvo só aparece por "Visualizar". */
export function VariablesDialog({ epicId, repo, locked, onClose }: { epicId: string; repo: EpicBranchRepoDto; locked: string | null; onClose: () => void }) {
    const { save, reveal } = useEnvironmentVariables(epicId, repo.projectId)
    const [importing, setImporting] = useState(false)
    // O que estava salvo ao abrir: uma mudança em outra tela é recusada pela revisão, não misturada aqui.
    const [{ keys, revision, databaseKeys, noDatabase, noProduction }] = useState(repo.variables)
    const form = useForm<FormValues, unknown, EnvironmentVariablesInput>({
        resolver: zodResolver(environmentVariablesSchema),
        mode: "onChange",
        defaultValues: { revision, variables: keys.map((key) => ({ key, value: "", keep: true })), databaseKeys, noDatabase, noProduction },
    })
    const { control, register, formState, setValue, getValues, handleSubmit } = form
    const { fields, append, remove, replace } = useFieldArray({ control, name: "variables" })
    const variables = useWatch({ control, name: "variables" })
    const marked = useWatch({ control, name: "databaseKeys" })
    const saved = new Set(keys)
    const names = [...new Set(variables.map((item) => item.key.trim()).filter(Boolean))]
    const disabled = Boolean(locked) || save.isPending

    const setMarked = (next: string[]) => setValue("databaseKeys", next, { shouldDirty: true, shouldValidate: true })
    const removeAt = (index: number) => {
        const key = getValues(`variables.${index}.key`).trim()
        remove(index)
        setMarked(getValues("databaseKeys").filter((item) => item !== key))
    }
    const importText = (text: string) => {
        const { entries, ignored } = parseEnvText(text)
        if (!entries.length) {
            toast.error("Nenhuma variável no formato CHAVE=VALOR")
            return false
        }
        const { next, added, updated } = upsertEnvVars(getValues("variables").filter((item) => item.key.trim()), entries)
        replace(next)
        toast.success(`${added} adicionadas, ${updated} atualizadas${ignored ? `, ${ignored} linhas ignoradas` : ""}`)
        return true
    }

    return (
        <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
                <DialogHeader className="shrink-0 border-b p-6 pr-12">
                    <DialogTitle className="break-words">Variáveis do ambiente de teste: {repo.projectName}</DialogTitle>
                    <DialogDescription>Viram o .env do ambiente e ficam cifradas no Opex. Nada vem do .env da produção. Valem a partir da próxima publicação.</DialogDescription>
                </DialogHeader>
                <form
                    className="flex min-h-0 flex-1 flex-col"
                    onSubmit={(event) => {
                        event.stopPropagation()
                        void handleSubmit((values) => save.mutate(values, { onSuccess: onClose }))(event)
                    }}
                >
                    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6">
                        {locked && <p className="text-sm text-warning">{locked} As variáveis ficam só para leitura.</p>}
                        {!fields.length && <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">Nenhuma variável. Adicione uma a uma ou importe um texto.</p>}
                        <ul aria-label="Variáveis" className="space-y-3">
                            {fields.map((field, index) => {
                                const item = variables[index]
                                const known = saved.has(field.key)
                                const errors = formState.errors.variables?.[index]
                                return (
                                    <li key={field.id} className="space-y-1">
                                        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                                            {known ? (
                                                <span className="flex min-h-10 items-center break-all font-mono text-xs">{field.key}</span>
                                            ) : (
                                                <Input aria-label={`Nome da variável ${index + 1}`} placeholder="NOME" autoComplete="off" spellCheck={false} disabled={disabled} className="h-10 font-mono text-xs" {...register(`variables.${index}.key`)} />
                                            )}
                                            <div className="order-last col-span-2 min-w-0 sm:order-none sm:col-span-1">
                                                <SecretValueInput
                                                    id={`epic-env-${field.id}`}
                                                    label={item?.key || "a variável"}
                                                    configured={known}
                                                    statusLabel={known ? "Salva" : "Sem valor"}
                                                    allowClear={false}
                                                    initiallyEditing={!known}
                                                    disabled={disabled}
                                                    action={item?.keep ? undefined : { action: "set", value: item?.value ?? "" }}
                                                    onChange={(action) => {
                                                        setValue(`variables.${index}.value`, action?.action === "set" ? action.value : "", { shouldDirty: true, shouldValidate: true })
                                                        setValue(`variables.${index}.keep`, known && !action, { shouldDirty: true })
                                                    }}
                                                    onReveal={known ? () => reveal(field.key) : undefined}
                                                />
                                            </div>
                                            <IconAction label={`Remover ${item?.key || `variável ${index + 1}`}`} icon={Trash2} tone="danger" disabledReason={disabled ? "Indisponível" : null} onClick={() => removeAt(index)} className="h-10 w-10" />
                                        </div>
                                        {(errors?.key ?? errors?.value) && (
                                            <p role="alert" className="text-xs text-destructive">
                                                {(errors?.key ?? errors?.value)?.message}
                                            </p>
                                        )}
                                    </li>
                                )
                            })}
                        </ul>
                        <div className="flex flex-col gap-2 sm:flex-row">
                            <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => append({ key: "", value: "" })}>
                                <Plus aria-hidden /> Adicionar variável
                            </Button>
                            <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => setImporting(true)}>
                                <FileText aria-hidden /> Importar texto
                            </Button>
                        </div>
                        <div className="space-y-1">
                            <p className="text-sm font-medium">Variáveis do banco</p>
                            <SearchPicker
                                trigger={<FieldTrigger aria-label="Variáveis do banco" placeholder="Nenhuma marcada" disabled={disabled} value={marked.length ? marked.join(", ") : undefined} />}
                                items={names.map((key) => ({ key }))}
                                getKey={(item) => item.key}
                                searchKeys={["key"]}
                                selectedKeys={marked}
                                closeOnPick={false}
                                matchTriggerWidth
                                onPick={({ key }) => setMarked(marked.includes(key) ? marked.filter((item) => item !== key) : [...marked, key])}
                                renderItem={({ key }) => <span className="min-w-0 break-all font-mono text-xs">{key}</span>}
                                searchLabel="Buscar variável"
                                listLabel="Variáveis"
                                emptyText="Adicione uma variável primeiro"
                                emptySearchText="Nenhuma variável encontrada"
                            />
                            <p className="text-xs text-muted-foreground">O Opex reconhece endereços e nomes comuns de banco sozinho. Marque só o que ele não reconhecer.</p>
                        </div>
                        {FLAGS.map(({ name, label }) => (
                            <div key={name} className="space-y-1">
                                <Controller
                                    control={control}
                                    name={name}
                                    render={({ field }) => (
                                        <label className="flex items-center gap-2 text-sm">
                                            <Checkbox checked={field.value} disabled={disabled} onCheckedChange={(on) => field.onChange(on === true)} /> {label}
                                        </label>
                                    )}
                                />
                                {formState.errors[name] && (
                                    <p role="alert" className="text-xs text-destructive">
                                        {formState.errors[name]?.message}
                                    </p>
                                )}
                            </div>
                        ))}
                        {save.isError && (
                            <p role="alert" className="break-words text-sm text-destructive">
                                {apiErrorMessage(save.error, "Não foi possível salvar as variáveis.")}
                            </p>
                        )}
                    </div>
                    <DialogFooter className="shrink-0 border-t px-6 py-4">
                        <Button type="button" variant="ghost" disabled={save.isPending} onClick={onClose}>
                            Fechar
                        </Button>
                        <Button type="submit" disabled={disabled}>
                            {save.isPending && <Loader2 className="animate-spin" aria-hidden />} Salvar
                        </Button>
                    </DialogFooter>
                </form>
                <ImportEnvTextDialog open={importing} onClose={() => setImporting(false)} onImport={importText} />
            </DialogContent>
        </Dialog>
    )
}
