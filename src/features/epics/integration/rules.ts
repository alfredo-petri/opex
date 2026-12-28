import type { GitRoute } from "@/features/agentic/git-route"
import type { IEpicIntegration } from "@/lib/db/models/Epic"
import { DEPENDENCY_REASONS, type DependencyReason } from "../constants"
import { proofOf, type DeliveryFacts, type DeliveryPrFact, type DeliveryPrRef, type DeliveryProof } from "../delivery-proof"
import { BRANCH_NAME_MAX } from "./constants"

/** Regras puras da branch de integração (OPE-289). */

/** O nome entra em comandos de shell e em URLs: só o conjunto seguro do que o Git aceita. */
export function branchNameIssue(name: string): string | null {
    if (!name) return "Informe o nome da branch"
    if (name.length > BRANCH_NAME_MAX) return `Máximo de ${BRANCH_NAME_MAX} caracteres`
    if (!/^[A-Za-z0-9._/-]+$/.test(name)) return "Use só letras sem acento, números, ponto, traço, sublinhado e barra"
    if (/^refs\//i.test(name) || name.toUpperCase() === "HEAD") return "Nome reservado pelo Git"
    const parts = name.split("/")
    if (name.startsWith("-") || name.endsWith(".") || name.includes("..") || parts.some((part) => !part || part.startsWith(".") || part.endsWith(".lock"))) return "Nome inválido para uma branch do Git"
    return null
}

/** Configuração em vigor do repositório (ativa ou sendo criada); `null` = herda da central. */
export const currentIntegration = (integrations: readonly IEpicIntegration[] | null | undefined, projectId: string): IEpicIntegration | null =>
    integrations?.find((item) => item.projectId === projectId && item.state === "creating") ?? integrations?.find((item) => item.projectId === projectId && item.state === "active") ?? null

export const activeIntegration = (integrations: readonly IEpicIntegration[] | null | undefined, projectId: string): IEpicIntegration | null => integrations?.find((item) => item.projectId === projectId && item.state === "active") ?? null

type CentralGit = { baseBranch: string; prTargetBranch: string }

/** Rota de uma mesa nova. */
export function routeOf(input: { epicId: string; repo: string; git: CentralGit; integration: Pick<IEpicIntegration, "id" | "branch"> | null; at: Date }): GitRoute {
    const { epicId, repo, git, integration, at } = input
    if (!integration) return { mode: "inherited", epicId, integrationId: null, repo, base: git.baseBranch, target: git.prTargetBranch, finalTarget: git.prTargetBranch, baseSha: null, at }
    return { mode: "isolated", epicId, integrationId: integration.id, repo, base: integration.branch, target: integration.branch, finalTarget: git.prTargetBranch, baseSha: null, at }
}

/** A central ou o projeto mudou e a integração deixou de valer; `null` = compatível. */
export function integrationConflict(integration: Pick<IEpicIntegration, "branch" | "repo">, repo: string, git: CentralGit): string | null {
    if (integration.repo.toLowerCase() !== repo.toLowerCase()) return `O repositório do projeto mudou de ${integration.repo} para ${repo}. Reconfigure a branch do épico.`
    if (integration.branch === git.prTargetBranch || integration.branch === git.baseBranch) return `A central passou a usar ${integration.branch} como base ou destino. Escolha outra branch para o épico ou corrija a central.`
    return null
}

type IntegrationIdentity = Pick<IEpicIntegration, "id" | "branch" | "at" | "repo">

/** Duas conferências concluídas são equivalentes apenas para o mesmo commit na mesma ponta da integração. */
export const presenceKey = (fact: { integrationId: string; sha: string; head: string | null; ok: boolean }) =>
    fact.ok && fact.head ? JSON.stringify([fact.integrationId, fact.sha, fact.head]) : undefined

/** O PR entrou direto na integração depois de ela ser configurada (antes disso, só a comparação dos commits comprova). */
export const mergedInto = (pr: Pick<DeliveryPrFact, "repo" | "state" | "baseRef" | "mergedAt">, integration: IntegrationIdentity) => pr.repo.toLowerCase() === integration.repo.toLowerCase() && pr.state === "merged" && pr.baseRef === integration.branch && pr.mergedAt !== null && new Date(pr.mergedAt).getTime() >= new Date(integration.at).getTime()

/** Fato histórico: o PR mais recente da entrega que entrou na integração, direto ou já contido nela. Não diz se ele continua lá. */
export function integrationRecordOf<T extends DeliveryPrFact>(facts: (Omit<DeliveryFacts, "prs"> & { prs: readonly T[] }) | null | undefined, integration: IntegrationIdentity): T | null {
    const inside = (pr: T) => mergedInto(pr, integration) || (pr.state === "merged" && pr.repo.toLowerCase() === integration.repo.toLowerCase() && Boolean(facts!.evidence?.contained.some((item) => item.repo === pr.repo && item.integrationId === integration.id && item.sha === pr.mergeSha)))
    const time = (pr: T) => (pr.mergedAt ? new Date(pr.mergedAt).getTime() : 0)
    return (facts?.prs ?? []).filter(inside).reduce<T | null>((last, pr) => (last && time(last) > time(pr) ? last : pr), null)
}

/**
 * Prova para as outras filhas do mesmo épico: o código está na branch de integração **em vigor**. O merge é só o registro
 * do que aconteceu; se a última conferência não achou mais o commit na branch, ele deixa de liberar.
 */
export function integrationProofOf(facts: DeliveryFacts | null | undefined, integration: IntegrationIdentity): DeliveryProof {
    const record = integrationRecordOf(facts, integration)
    if (record) {
        const pr: DeliveryPrRef = { repo: record.repo, number: record.number, url: record.url, baseRef: record.baseRef, mergedAt: record.mergedAt ? new Date(record.mergedAt).toISOString() : null }
        if (!record.mergeSha) return { delivered: false, reason: "not_in_integration", message: `O commit do PR #${record.number} ainda não foi lido do GitHub`, pr }
        const lost = facts!.evidence?.presence?.some((item) => item.integrationId === integration.id && item.sha === record.mergeSha && !item.ok)
        return lost ? { delivered: false, reason: "not_in_integration", message: `O commit do PR #${record.number} não está mais na branch do épico (${integration.branch}): restaure a branch no GitHub`, pr } : { delivered: true, pr }
    }
    // Sem prova na integração: nenhum destino casa, e o motivo sai dos próprios PRs.
    const missing = proofOf(facts ? { ...facts, evidence: null, prs: facts.prs.map((pr) => (pr.baseRef === integration.branch && pr.state === "merged" ? { ...pr, baseRef: "" } : pr)) } : facts, integration.branch)
    if (missing.delivered || missing.reason !== "wrong_branch") return missing
    const where = facts!.prs.find((pr) => pr.state === "merged")!.baseRef
    return { ...missing, reason: "not_in_integration", message: `Entregue em ${where}, ainda não está na branch do épico (${integration.branch})` }
}

/** Entregue para o próprio épico ou para todos: não há mais o que abrir. */
export const isDelivered = (state: { proof: DeliveryProof; integrated: DeliveryProof | null } | null | undefined): boolean => Boolean(state?.proof.delivered || state?.integrated?.delivered)

/** A prova que vale entre filhas do mesmo épico: a da integração, quando o repositório da bloqueadora tem uma. */
export const siblingProof = (state: { proof: DeliveryProof; integrated: DeliveryProof | null }): DeliveryProof => state.integrated ?? state.proof

/**
 * A entrega entrou na integração (`record`), mas ainda não chegou ao destino final: é o que o consumidor de fora do épico
 * precisa saber, mesmo que a branch tenha perdido o commit depois.
 */
export function awaitingFinal(final: DeliveryProof, integrated: DeliveryProof | null, record: DeliveryPrFact | null, target: string | null): DeliveryProof {
    if (final.delivered || !integrated || !record) return final
    return { delivered: false, reason: "integrated_only", message: `${DEPENDENCY_REASONS.integrated_only}${target ? ` (${target})` : ""}`, pr: integrated.pr }
}

/**
 * Na avulsa, a rota isolada já exige prova final antes mesmo de existir um PR.
 */
export const dependencyEnforced = (epicId: string | null | undefined, reason: DependencyReason | null, isolated = false): boolean => Boolean(epicId) || isolated || reason === "integrated_only"
