"use client"

import { useWatch } from "react-hook-form"
import { AnimatePresence, motion } from "framer-motion"
import { TriangleAlert } from "lucide-react"
import { PanelMessage } from "@/components/metrics/PanelMessage"
import { FORM_GRID } from "@/components/ui/form-grid"
import { apiErrorMessage } from "@/lib/api"
import type { ProjectEditor } from "../../hooks/useProjectEditor"
import { useDeployOptions } from "../../hooks/useDeployOptions"
import type { ObservabilityProjectDetailDto } from "../../types"
import { errorAt } from "./errors"
import { PickerField } from "./PickerField"
import { RetryButton } from "./RetryButton"

type Deploy = NonNullable<ObservabilityProjectDetailDto["deploy"]>

/** Job do GitHub Actions que comprova as versões publicadas fora do Opex. As opções vêm do repositório escolhido. */
export function DeployFields({ editor, repository, saved }: { editor: ProjectEditor; repository: string | null; saved: Deploy | null }) {
    const { form, setField } = editor
    const { errors } = form.formState
    const deploy = useWatch({ control: form.control, name: "deploy" })
    const options = useDeployOptions(repository, deploy?.workflow ?? null)
    const change = (patch: Partial<Deploy>) => setField("deploy", { workflow: "", job: "", branch: options.data?.defaultBranch ?? "main", ...deploy, ...patch })
    const toOptions = (values: readonly string[] | undefined) => (values ?? []).map((value) => ({ value, label: value }))
    const changed = deploy && JSON.stringify(deploy) !== JSON.stringify(saved)
    return (
        <div className="space-y-3">
            {options.error && (
                <PanelMessage icon={TriangleAlert} tone="warning" title="Não foi possível ler o GitHub Actions" description={apiErrorMessage(options.error)}>
                    <RetryButton onClick={() => void options.refetch()} />
                </PanelMessage>
            )}
            <PickerField
                label="Workflow de deploy"
                placeholder="Nenhum workflow"
                emptyText="Nenhum workflow neste repositório"
                value={deploy?.workflow || null}
                options={(options.data?.workflows ?? []).map(({ file, name }) => ({ value: file, label: name, description: file }))}
                onPick={(workflow) => workflow !== deploy?.workflow && change({ workflow, job: "" })}
                onClear={() => setField("deploy", null)}
                loading={options.isLoading}
                disabled={!repository}
                hint={!repository ? "Escolha o repositório primeiro." : changed ? "Entram a versão no ar e os próximos deploys. As versões anteriores ficam como estão." : deploy ? undefined : "Para projetos publicados pelo GitHub Actions: um deploy com sucesso comprova a versão no ar."}
                error={errorAt(errors, "deploy.workflow") ?? errorAt(errors, "deploy")}
            />
            <AnimatePresence initial={false}>
                {deploy && (
                    <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.18 }} className={FORM_GRID}>
                        <PickerField
                            label="Job que publica"
                            placeholder="Escolha o job"
                            emptyText="Nenhum job nas últimas execuções"
                            value={deploy.job || null}
                            options={toOptions(options.data?.jobs)}
                            onPick={(job) => change({ job })}
                            loading={options.isFetching}
                            error={errorAt(errors, "deploy.job")}
                        />
                        <PickerField
                            label="Branch de produção"
                            placeholder="Escolha a branch"
                            emptyText="Nenhuma branch"
                            value={deploy.branch || null}
                            options={toOptions(options.data?.branches)}
                            onPick={(branch) => change({ branch })}
                            loading={options.isLoading}
                            error={errorAt(errors, "deploy.branch")}
                        />
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    )
}
