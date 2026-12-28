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

export const isIsolated = (route: GitRoute | null | undefined): route is GitRoute => route?.mode === "isolated"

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

/** `epic/x → PR para epic/x → final: main`; no modo herdado, só base e destino. */
export function routeText(route: GitRouteDto): string {
    const path = `${route.base} → PR para ${route.target}`
    return route.mode === "isolated" ? `${path} → final: ${route.finalTarget}` : path
}

export const toRouteDto = (route: GitRoute | null | undefined): GitRouteDto | null => (route ? { mode: route.mode, base: route.base, target: route.target, finalTarget: route.finalTarget } : null)
