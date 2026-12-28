import type { ComparisonSummary, PromotionChildDto } from "./types"

/**
 * Texto do PR consolidado (OPE-291). Módulo puro. O título leva só o código da raiz e o corpo não fecha issues: um PR com o
 * código de uma filha no título, ou com "Closes #N", passaria a contar como entrega dela.
 */

/** Cada épico tem o próprio bloco: dois épicos na mesma branch dividem o PR, e um não apaga a lista do outro. */
const startOf = (epicId: string) => `<!-- opex:entrega-final:${epicId} -->`
const endOf = (epicId: string) => `<!-- /opex:entrega-final:${epicId} -->`
const TITLE_MAX = 200

/** Tira do texto livre o que o GitHub ligaria a uma issue ou a uma pessoa. */
export const neutral = (text: string) =>
    text
        .replace(/https?:\/\/\S+/gi, "(link)")
        .replace(/#(?=\d)/g, "nº ")
        .replace(/@(?=\w)/g, "")
        .replace(/<!--|-->/g, "")
        .replace(/\s+/g, " ")
        .trim()

export function promotionTitle(root: { code: string; title: string }): string {
    const title = neutral(root.title)
        .replace(/\b[A-Za-z][A-Za-z0-9]*-\d+\b/g, "")
        .replace(/\s+/g, " ")
        .trim()
    return `${root.code}: entrega final${title ? ` · ${title}` : ""}`.slice(0, TITLE_MAX)
}

export interface PromotionBodyInput {
    epicId: string
    root: { code: string; title: string }
    branch: string
    target: string
    children: readonly PromotionChildDto[]
    comparison: Pick<ComparisonSummary, "extras" | "extraCount" | "partial"> | null
}

export function promotionBlock({ epicId, root, branch, target, children, comparison }: PromotionBodyInput): string {
    const line = (child: PromotionChildDto) => `- ${child.code} · ${neutral(child.title)}`
    const included = children.filter((child) => child.situation === "included")
    const left = children.filter((child) => child.situation !== "included")
    const extras = comparison?.extras ?? []
    const more = (comparison?.extraCount ?? 0) - extras.length
    return [
        startOf(epicId),
        `Entrega final do épico **${root.code}** · ${neutral(root.title)}, de \`${branch}\` para \`${target}\`.`,
        "",
        "### Tarefas incluídas",
        ...(included.length ? included.map((child) => `${line(child)}${child.pr ? ` ([PR](${child.pr.url}))` : ""}`) : ["Nenhuma"]),
        ...(left.length ? ["", "### Fora desta entrega", ...left.map((child) => `${line(child)}: ${neutral(child.reason ?? "sem motivo registrado")}`)] : []),
        ...(extras.length ? ["", "### Commits sem tarefa correspondente", ...extras.map((commit) => `- \`${commit.sha.slice(0, 7)}\` ${neutral(commit.subject)}`), ...(more > 0 ? [`- e mais ${more}`] : [])] : []),
        ...(comparison?.partial ? ["", "A comparação passou do limite de leitura: a lista de commits pode estar incompleta."] : []),
        endOf(epicId),
    ].join("\n")
}

/** Troca só o bloco deste épico: o que a pessoa escreveu no PR e os blocos de outros épicos continuam lá. */
export function withPromotionBlock(current: string | null | undefined, epicId: string, block: string): string {
    const text = (current ?? "").replace(/\r\n/g, "\n")
    const start = text.lastIndexOf(startOf(epicId))
    const end = text.indexOf(endOf(epicId), start)
    if (start >= 0 && end >= 0) return `${text.slice(0, start)}${block}${text.slice(end + endOf(epicId).length)}`
    return text.trim() ? `${text.trimEnd()}\n\n${block}` : block
}

export const hasPromotionBlock = (body: string | null | undefined, epicId: string) => Boolean(body?.includes(startOf(epicId)))
