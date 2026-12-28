import Link from "next/link"
import { taskPath } from "@/features/tasks/constants"
import type { PromotionChildDto, RepoPromotionDto } from "../../promotion/types"

const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`

function ChildList({ title, items, commits }: { title: string; items: readonly PromotionChildDto[]; commits: boolean }) {
    if (!items.length) return null
    return (
        <div className="space-y-1">
            <h5 className="text-xs font-medium text-muted-foreground">
                {title} ({items.length})
            </h5>
            <ul className="space-y-1">
                {items.map((child) => (
                    <li key={child.taskId} className="break-words text-xs">
                        <Link href={taskPath(child)} className="font-mono font-semibold text-primary hover:underline">
                            {child.code}
                        </Link>{" "}
                        {child.title}
                        {child.reason ? <span className="text-muted-foreground"> · {child.reason}</span> : commits && child.commits !== null && <span className="text-muted-foreground"> · {child.commits ? count(child.commits, "commit", "commits") : "nenhum commit novo"}</span>}
                    </li>
                ))}
            </ul>
        </div>
    )
}

/** O que a entrega leva: tarefas incluídas, pendentes e de fora, e os commits sem tarefa. */
export function PromotionContent({ repo }: { repo: RepoPromotionDto }) {
    const { children, comparison, target } = repo
    const of = (situation: PromotionChildDto["situation"]) => children.filter((child) => child.situation === situation)
    return (
        <div className="space-y-3">
            {comparison && (
                <p className="text-xs text-muted-foreground">
                    {comparison.ahead ? `${count(comparison.ahead, "commit novo", "commits novos")} para ${target}` : `Nenhum commit novo para ${target}`}
                    {comparison.behind > 0 && ` · ${comparison.behind} de ${target} ainda fora da branch do épico`}
                    {comparison.syncs > 0 && ` · ${count(comparison.syncs, "sincronização", "sincronizações")}`}
                </p>
            )}
            <ChildList title="Incluídas" items={of("included")} commits />
            <ChildList title="Pendentes" items={of("pending")} commits={false} />
            <ChildList title="Fora desta entrega" items={of("excluded")} commits={false} />
            {comparison && comparison.extraCount > 0 && (
                <div className="space-y-1">
                    <h5 className="text-xs font-medium text-warning">Commits sem tarefa correspondente ({comparison.extraCount})</h5>
                    <ul className="space-y-1">
                        {comparison.extras.map((commit) => (
                            <li key={commit.sha} className="break-words text-xs">
                                <span className="font-mono">{commit.sha.slice(0, 7)}</span> {commit.subject}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {comparison?.partial && <p className="text-xs text-warning">A diferença passou do limite de leitura: a lista de commits pode estar incompleta.</p>}
        </div>
    )
}
