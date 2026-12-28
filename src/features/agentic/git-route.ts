import { repoFromPrUrl } from "./logic"
import type { CentralConfig } from "./schemas"

/**
 * Rota do código de uma mesa (módulo puro, OPE-289): de onde sai a branch da tarefa e para onde vai o PR. A filha de
 * épico guarda a rota na abertura, então mudar a central ou o épico não redireciona uma mesa aberta. Mesa sem rota
 * (tarefa avulsa, plugin ou aberta antes da OPE-289) usa a configuração atual da central.
 */

export interface GitRoute {
    /** `isolated`: base e destino são a branch de integração do épico. */
    mode: "inherited" | "isolated"
    epicId: string
    integrationId: string | null
    repo: string
    base: string
    target: string
    /** Destino da central, por onde o código chega à versão final. */
    finalTarget: string
    /** Commit da base de que o worktree saiu; `null` até a implementação. */
    baseSha: string | null
    at: Date | string
}

/** O que a tela mostra da rota. */
export type GitRouteDto = Pick<GitRoute, "mode" | "base" | "target" | "finalTarget">

export const routeIdentity = (route: Omit<GitRoute, "at" | "baseSha"> | null) =>
    route ? JSON.stringify([route.epicId, route.integrationId, route.repo, route.mode, route.base, route.target, route.finalTarget]) : ""

export const isIsolated = (route: GitRoute | null | undefined): route is GitRoute & { mode: "isolated" } => route?.mode === "isolated"

// gh pr merge não condiciona a escrita à base que o observador acabou de ler.
export const finalTargetCollision = (target: string) =>
    `Merge bloqueado: ${target} também é o destino final da central. Corrija o destino final na central antes de integrar o PR.`

export const manualEpicMerge = (target: string) =>
    `Merge manual necessário: confira o destino ${target} e faça o merge no GitHub após resolver os impedimentos.`

/** Configuração com a base e o destino da mesa. Só em memória: a central salva não muda. */
export function applyRoute(config: CentralConfig, route: GitRoute | null | undefined): CentralConfig {
    if (!route || (config.git.baseBranch === route.base && config.git.prTargetBranch === route.target)) return config
    return { ...config, git: { ...config.git, baseBranch: route.base, prTargetBranch: route.target } }
}

/** Branches que a limpeza de uma mesa nunca apaga nem publica: base, destino, integração e destino final. */
export function protectedRefs(git: Pick<CentralConfig["git"], "baseBranch" | "prTargetBranch">, route: GitRoute | null | undefined, defaultBranch: string | null = null): string[] {
    return [...new Set(["main", git.baseBranch, git.prTargetBranch, route?.base, route?.target, route?.finalTarget, defaultBranch].filter((ref): ref is string => Boolean(ref)))]
}

/** Por que o PR não pode seguir (merge, conflito, correção de CI); `null` = o destino é o da mesa. Sem rota ou sem destino conhecido, nada a conferir. */
export function routeMismatch(route: GitRoute | null | undefined, prBase: string | null | undefined): string | null {
    if (!route || !prBase || prBase === route.target) return null
    return `O PR aponta para ${prBase}, mas o destino desta mesa é ${route.target}. Corrija a branch base do PR no GitHub: o Opex não faz o merge nem altera o PR enquanto o destino estiver diferente.`
}

/**
 * Por que o PR não é o desta mesa: outro repositório, outra branch de origem ou outro destino. O repositório vale o gravado
 * na rota, mesmo que o projeto tenha mudado de repositório depois da abertura.
 */
export function prRouteProblem(doc: { gitRoute?: GitRoute | null; branch?: string | null }, prUrl: string, pull: { base?: { ref: string } | null; head?: { ref: string } | null } | null | undefined): string | null {
    const route = doc.gitRoute
    if (!route) return null
    const repo = repoFromPrUrl(prUrl)
    if (repo && repo.toLowerCase() !== route.repo.toLowerCase()) return `O PR é de ${repo}, mas o repositório desta mesa é ${route.repo}. O Opex não publica nem altera nada nele.`
    const head = pull?.head?.ref
    if (head && doc.branch && head !== doc.branch) return `O PR sai da branch ${head}, mas a branch desta mesa é ${doc.branch}. O Opex não publica nem altera nada nele.`
    return routeMismatch(route, pull?.base?.ref)
}

/** Repositório da mesa: o gravado na rota ou, sem ela, o vínculo atual do projeto. */
export function workbenchRepo<T extends { repo: string; repoUrl: string }>(route: GitRoute | null | undefined, linked: T | null): { repo: string; repoUrl: string } | null {
    if (!route || route.repo === linked?.repo) return linked
    return { repo: route.repo, repoUrl: `https://github.com/${route.repo}` }
}

/** `epic/x → PR para epic/x → final: main`; no modo herdado, só base e destino. */
export function routeText(route: GitRouteDto): string {
    const path = `${route.base} → PR para ${route.target}`
    return route.mode === "isolated" ? `${path} → final: ${route.finalTarget}` : path
}

export const toRouteDto = (route: GitRoute | null | undefined): GitRouteDto | null => (route ? { mode: route.mode, base: route.base, target: route.target, finalTarget: route.finalTarget } : null)
