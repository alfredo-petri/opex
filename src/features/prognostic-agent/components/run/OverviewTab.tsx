"use client"

import { AnimatePresence, motion } from "framer-motion"
import { fadeUp } from "@/components/motion/presets"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { isActiveStatus } from "../../constants"
import { formatExactWindow } from "../../format"
import type { RunDetailDto } from "../../types"
import { DetailDataSummary } from "../DetailDataSummary"
import { HealthCard } from "../HealthList"
import { InfoList } from "../InfoList"
import { CheckItem } from "./CheckItem"
import { RunStages } from "./RunStages"
import { TestScopeCard } from "./TestScopeCard"

/** Resumo, situação de cada entrega e o que faltou de dado. */
export function OverviewTab({ run }: { run: RunDetailDto }) {
    const { report } = run
    const discarded = (report?.discarded.findings ?? 0) + (report?.discarded.proposals ?? 0)
    return (
        <div className="space-y-4">
            <AnimatePresence initial={false}>
                {isActiveStatus(run.status) && (
                    <motion.div key="stages" variants={fadeUp} initial="hidden" animate="visible" exit="exit">
                        <Card>
                            <CardContent className="pt-6">
                                <RunStages stages={run.stages} />
                            </CardContent>
                        </Card>
                    </motion.div>
                )}
            </AnimatePresence>
            {report && (
                <Card>
                    <CardHeader>
                        <CardTitle className="text-base">Resumo</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3 text-sm">
                        <p className="whitespace-pre-line break-words">{report.summary}</p>
                        {report.limitations.length > 0 && (
                            <div>
                                <h4 className="text-xs font-medium text-muted-foreground">Limitações</h4>
                                <ul className="list-disc space-y-1 pl-5">
                                    {report.limitations.map((limitation) => (
                                        <li key={limitation}>{limitation}</li>
                                    ))}
                                </ul>
                            </div>
                        )}
                        {discarded > 0 && (
                            <div className="text-muted-foreground">
                                <p>{discarded === 1 ? "1 item do agente foi descartado na validação:" : `${discarded} itens do agente foram descartados na validação:`}</p>
                                <ul className="list-disc space-y-1 pl-5">
                                    {[...new Set(report.discarded.reasons)].map((reason) => (
                                        <li key={reason}>{reason}</li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </CardContent>
                </Card>
            )}
            {/* A saúde das entregas é só da produção. */}
            {run.origin ? (
                <TestScopeCard run={run} origin={run.origin} />
            ) : (
                <>
                    <ScopeCard run={run} />
                    {run.detailData && (
                        <Card>
                            <CardHeader>
                                <CardTitle className="text-base">Dados detalhados de produção</CardTitle>
                            </CardHeader>
                            <CardContent className="space-y-3">
                                <p className="text-xs text-muted-foreground">Como estavam quando esta análise coletou os dados.</p>
                                <DetailDataSummary data={run.detailData} />
                            </CardContent>
                        </Card>
                    )}
                    <HealthCard epicId={run.epic.id} />
                </>
            )}
        </div>
    )
}

function ScopeCard({ run: { status, checks, health, scope, window, previousFrom } }: { run: RunDetailDto }) {
    const decisions = new Map(health.map((decision) => [decision.taskId, decision]))
    const checked = new Set(checks.map(({ taskId }) => taskId))
    const unchecked = scope.deliveries.filter(({ taskId }) => !checked.has(taskId))
    return (
        <Card>
            <CardHeader>
                <CardTitle className="text-base">Escopo e dados encontrados</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
                <InfoList
                    items={[
                        { label: "Período analisado", value: formatExactWindow(window) },
                        { label: "Comparado com", value: formatExactWindow({ from: previousFrom, to: window.from }) },
                    ]}
                />
                <ul className="divide-y">
                    {checks.map((check) => (
                        <CheckItem key={check.taskId ?? "epic"} check={check} state={check.taskId ? decisions.get(check.taskId) : undefined} />
                    ))}
                    {unchecked.map(({ taskId, code, title }) => (
                        <li key={taskId} className="flex items-start justify-between gap-3 py-2.5 text-sm">
                            <p className="min-w-0 break-words">
                                <span className="font-mono text-xs text-muted-foreground">{code}</span> {title}
                            </p>
                            <span className="shrink-0 text-xs text-muted-foreground">{isActiveStatus(status) ? "Ainda não conferida" : "Não conferida"}</span>
                        </li>
                    ))}
                    {scope.excluded.map(({ taskId, code, title, reason }) => (
                        <li key={taskId} className="py-2.5 text-sm text-muted-foreground">
                            <p className="break-words">
                                <span className="font-mono text-xs">{code}</span> {title}
                            </p>
                            <p className="text-xs">Fora da análise: {reason}</p>
                        </li>
                    ))}
                </ul>
            </CardContent>
        </Card>
    )
}
