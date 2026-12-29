import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { OutsideLink } from "@/features/epics/components/promotion/OutsideLink"
import { isActiveStatus } from "../../constants"
import { formatExactWindow, formatOnAir } from "../../format"
import type { RunDetailDto, TestOriginDto } from "../../types"
import { InfoList } from "../InfoList"
import { TestDataSummary } from "../TestDataSummary"
import { CheckItem } from "./CheckItem"

/** Publicação de teste analisada e os dados dela, congelados na análise (OPE-293). */
export function TestScopeCard({ run: { status, window, scope, checks, testData }, origin }: { run: RunDetailDto; origin: TestOriginDto }) {
    return (
        <Card>
            <CardHeader>
                <CardTitle className="text-base">Versão de teste e dados encontrados</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
                <InfoList
                    items={[
                        { label: "Projeto", value: origin.projectName },
                        { label: "Commit", value: <OutsideLink href={`https://github.com/${origin.repo}/commit/${origin.sha}`}>{origin.sha.slice(0, 7)}</OutsideLink> },
                        { label: "Branch", value: <span className="font-mono text-xs">{origin.branch}</span> },
                        { label: "Publicação", value: formatOnAir(origin) },
                        { label: "Período analisado", value: formatExactWindow(window) },
                        { label: "Entregas nesta versão", value: scope.deliveries.length > 0 ? <span className="font-mono text-xs">{scope.deliveries.map(({ code }) => code).join(", ")}</span> : "Nenhuma identificada" },
                    ]}
                />
                {checks.length > 0 && (
                    <ul className="divide-y">
                        {checks.map((check) => (
                            <CheckItem key={check.taskId ?? "epic"} check={check} />
                        ))}
                    </ul>
                )}
                {testData ? <TestDataSummary data={testData} /> : <p className="text-sm text-muted-foreground">{isActiveStatus(status) ? "Os dados aparecem quando a coleta termina." : "Os dados da publicação não chegaram a ser lidos."}</p>}
            </CardContent>
        </Card>
    )
}
