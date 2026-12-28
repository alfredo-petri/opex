import type { GitRoute } from "@/features/agentic/git-route"
import type { IEpicIntegration } from "@/lib/db/models/Epic"
import { DEPENDENCY_REASONS } from "../constants"
import { proofOf, type DeliveryFacts, type DeliveryProof } from "../delivery-proof"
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

type IntegrationIdentity = Pick<IEpicIntegration, "id" | "branch" | "at">

/** O PR entrou direto na integração depois de ela ser configurada (antes disso, só a comparação dos commits comprova). */
export const mergedInto = (pr: { state: string; baseRef: string; mergedAt: Date | string | null }, integration: IntegrationIdentity) => pr.state === "merged" && pr.baseRef === integration.branch && pr.mergedAt !== null && new Date(pr.mergedAt).getTime() >= new Date(integration.at).getTime()

/** Prova para as outras filhas do mesmo épico: o código está na branch de integração. */
export function integrationProofOf(facts: DeliveryFacts | null | undefined, integration: IntegrationIdentity): DeliveryProof {
    const direct = facts?.prs.find((pr) => mergedInto(pr, integration))
    if (direct) return proofOf({ ...facts!, prs: [direct], evidence: null }, integration.branch)
    const contained = facts?.evidence?.contained.find((item) => item.integrationId === integration.id)
    const origin = contained && facts!.prs.find((pr) => pr.mergeSha === contained.sha)
    if (origin) return { delivered: true, pr: { repo: origin.repo, number: origin.number, url: origin.url, baseRef: origin.baseRef, mergedAt: origin.mergedAt ? new Date(origin.mergedAt).toISOString() : null } }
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

/** A entrega já chegou à integração, mas ainda não ao destino final: é o que o consumidor de fora do épico precisa saber. */
export function awaitingFinal(final: DeliveryProof, integrated: DeliveryProof | null, target: string | null): DeliveryProof {
    if (final.delivered || !integrated?.delivered) return final
    return { delivered: false, reason: "integrated_only", message: `${DEPENDENCY_REASONS.integrated_only}${target ? ` (${target})` : ""}`, pr: integrated.pr }
}
