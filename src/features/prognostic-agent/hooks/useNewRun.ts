"use client"

import { useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { useForm, useWatch } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { randomId } from "@/lib/random-id"
import { DEFAULT_PERIOD, prognosticRunPath, type RunOrigin } from "../constants"
import { toggleDelivery } from "../logic/branch"
import { periodInput, selectionOf, type PeriodChoice } from "../logic/selection"
import { DEFAULT_PROGNOSTIC_SETTINGS, prognosticSettingsSchema, type PrognosticSettings } from "../schemas"
import { conflictingRunId, useDetailPreview, useEngineCheck, useRunPreview, useStartRun } from "./usePrognostic"

/** "Dados" vem sempre antes do motor, para ver o que chegou sem gastar. No ambiente de teste não há vínculo a confirmar. */
export const NEW_RUN_STEPS: Record<RunOrigin, readonly string[]> = { production: ["Escopo", "Período", "Vínculos", "Dados", "Motor"], test: ["Escopo", "Período", "Dados", "Motor"] }
const DEFAULT_PERIODS = { production: DEFAULT_PERIOD, test: "all" } as const

export const activeRunMessage = (origin: RunOrigin) => (origin === "test" ? "Já há uma análise de ambiente de teste deste épico em andamento" : "Já há uma análise deste épico em andamento")

export interface NewRunOptions {
    /** Entregas já marcadas; ausente = todas as publicadas. */
    taskIds?: string[]
    /** Quem abriu continua na própria tela; ausente = abre a página da análise. */
    onStarted?: (runId: string) => void
}

/** Estado da nova análise: escopo, período, configuração e o disparo. */
export function useNewRun(initialEpicId: string, { taskIds, onStarted }: NewRunOptions = {}) {
    const router = useRouter()
    /** A mesma chave em todos os cliques deste diálogo: nunca saem duas análises. */
    const [clickKey] = useState(randomId)
    const [epicId, setEpicId] = useState(initialEpicId)
    const [origin, setOrigin] = useState<RunOrigin>("production")
    /** Publicação de teste escolhida; vazio na produção. */
    const [publicationId, setPublicationId] = useState("")
    const [step, setStep] = useState(0)
    const [period, setPeriod] = useState<PeriodChoice>({ kind: DEFAULT_PERIOD })
    const [picked, setPicked] = useState<string[] | null>(taskIds ?? null)
    const [custom, setCustom] = useState(false)
    const form = useForm<PrognosticSettings>({ resolver: zodResolver(prognosticSettingsSchema), mode: "onChange", defaultValues: DEFAULT_PROGNOSTIC_SETTINGS })
    const values = useWatch({ control: form.control })

    const range = periodInput(period)
    const test = origin === "test"
    const scope = { epicId, ...(test ? { publicationId } : {}) }
    const ready = Boolean(epicId && (!test || publicationId))
    const query = useRunPreview(ready ? { ...scope, ...(range ?? { period: DEFAULT_PERIODS[origin] }) } : null)
    // Ao trocar de épico ou de publicação, os dados do anterior não valem nem por um instante.
    const preview = ready && query.data?.epic.id === epicId && (query.data.origin?.publicationId ?? "") === publicationId ? query.data : undefined
    const selection = selectionOf(preview, picked)

    const steps = NEW_RUN_STEPS[origin]
    const chosenIds = test || selection.whole ? [] : selection.ids
    const detail = useDetailPreview(!test && preview && range && steps[step] === "Dados" ? { epicId, taskIds: chosenIds, ...range } : null)

    const parsed = custom ? prognosticSettingsSchema.safeParse(values) : null
    const settings = parsed ? (parsed.data ?? null) : (preview?.settings.settings ?? null)
    // As instruções não mudam a conferência do motor: fora da chave, digitar não refaz a consulta.
    const check = useEngineCheck(settings && step === steps.length - 1 ? { ...settings, instructions: "" } : null)
    const start = useStartRun()
    /** O estado da mutação só chega na renderização seguinte: segura o segundo clique antes dela. */
    const sending = useRef(false)

    const scopeReason = !epicId ? "Escolha o épico" : !ready ? "Escolha a publicação" : !preview ? "Aguarde os dados do épico" : (preview.blocked ?? (!test && selection.ids.length === 0 ? "Escolha ao menos uma entrega" : null))
    const periodReason = !range ? "Escolha o início e o fim do período" : query.isError ? "O período escolhido não pode ser usado" : null
    const engineReason = !settings ? "Corrija os campos destacados" : check.isError ? "Não foi possível conferir o motor" : check.isPending || check.isPlaceholderData ? "Conferindo o motor" : check.data?.ok ? null : (check.data?.reason ?? "O motor não está disponível")
    const activeReason = preview?.activeRun ? activeRunMessage(origin) : null
    const earlier = periodReason ?? scopeReason
    /** Por que não dá para seguir da etapa atual. */
    const blockedReason = step === 0 ? scopeReason : step === steps.length - 1 ? (activeReason ?? earlier ?? engineReason) : earlier

    // `replace`: o Voltar do navegador não reabre este diálogo.
    const openRun = (id: string) => (onStarted ? onStarted(id) : router.replace(prognosticRunPath(id)))
    const submit = () => {
        if (blockedReason || !range || sending.current) return
        sending.current = true
        start.mutate(
            { key: clickKey, ...scope, taskIds: chosenIds, ...range, ...(custom && settings ? { settings } : {}) },
            {
                onSuccess: ({ id }) => openRun(id),
                onError: (error) => {
                    sending.current = false
                    const running = conflictingRunId(error)
                    if (running) openRun(running)
                },
            },
        )
    }
    return {
        epicId,
        chooseEpic: (id: string) => {
            setEpicId(id)
            setPublicationId("")
            setPicked(null)
            setCustom(false)
        },
        origin,
        chooseOrigin: (next: RunOrigin) => {
            setOrigin(next)
            setPublicationId("")
            setPeriod({ kind: DEFAULT_PERIODS[next] })
        },
        publicationId,
        choosePublication: setPublicationId,
        steps,
        step,
        setStep,
        period,
        setPeriod,
        query,
        preview,
        selection,
        detail,
        toggle: (taskId: string) => {
            if (!preview) return
            const selectable = new Set(preview.deliveries.filter((delivery) => delivery.selectable).map((delivery) => delivery.taskId))
            setPicked(toggleDelivery(selection.ids, taskId, preview.dependents, selectable))
        },
        toggleAll: () => setPicked(selection.whole ? [] : null),
        custom,
        changeCustom: (next: boolean) => {
            if (next && preview) form.reset(preview.settings.settings)
            setCustom(next)
        },
        form,
        check,
        blockedReason,
        submit,
        submitting: start.isPending || start.isSuccess,
    }
}

export type NewRunState = ReturnType<typeof useNewRun>
