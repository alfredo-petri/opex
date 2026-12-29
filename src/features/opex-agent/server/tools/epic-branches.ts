import { z } from "zod"
import { ENVIRONMENT_STATUS_LABELS, stopTargets, SYNC_STATUS_LABELS } from "@/features/epics/branches/rules"
import type { EnvironmentVersionDto, EpicBranchesDto, PublishReviewDto, SyncReviewDto } from "@/features/epics/branches/types"
import { formatDateTime } from "@/features/tasks/format"
import { defineTool, OpexToolError } from "./define"
import { resolveTask, taskRefSchema } from "./helpers"

/**
 * Sincronização e ambiente de teste do épico (OPE-290): os serviços da tela, importados sob demanda. As variáveis do
 * ambiente e o cancelamento de uma sincronização por PR ficam só na tela.
 */

const epicRef = taskRefSchema.describe("Épico: código (ex.: OPX-123), issue ou id da tarefa principal")
const projectRef = z.string().describe("Projeto do repositório (projectId em get_epic_test_status)")
const projectRefs = z.array(projectRef).min(1).max(20)
const reviewToken = z.string().min(1).max(64)
const epicIdOf = async (ref: string) => (await resolveTask(ref)).id
const short = (sha: string | null) => sha?.slice(0, 7) ?? null
const codes = (items: readonly { code: string }[]) => items.map((item) => item.code)

const slimVersion = (version: EnvironmentVersionDto) => ({ commit: short(version.sha), publishedAt: version.at, included: codes(version.deliveries), notIncluded: codes(version.pending) })

const slimStatus = ({ blocked, repos }: EpicBranchesDto) => ({
    ...(blocked ? { blocked } : {}),
    repos: repos.map(({ projectId, projectName, repo, branch, finalBranch, excluded, sync, environment, variables }) => ({
        projectId,
        project: projectName,
        repo,
        branch,
        finalBranch,
        ...(excluded ? { excluded } : {}),
        ...(sync ? { sync: { status: SYNC_STATUS_LABELS[sync.status], at: sync.endedAt ?? sync.startedAt, ...(sync.pull ? { pr: sync.pull.url } : {}), ...(sync.conflicts?.length ? { conflicts: sync.conflicts } : {}), ...(sync.message ? { message: sync.message } : {}) } } : {}),
        environment: environment
            ? {
                  status: ENVIRONMENT_STATUS_LABELS[environment.status],
                  ...(environment.url ? { url: environment.url } : {}),
                  ...(environment.published ? { running: slimVersion(environment.published) } : {}),
                  revision: environment.revision,
                  outdated: environment.outdated,
                  offline: environment.offline,
                  ...(environment.warnings.length ? { sharedWithProduction: environment.warnings } : {}),
                  ...(environment.message ? { message: environment.message } : {}),
              }
            : null,
        variablesConfigured: variables.keys.length,
    })),
})

async function statusOf(epicId: string) {
    const { getEpicBranches } = await import("@/features/epics/server/environment/view")
    return slimStatus(await getEpicBranches(epicId))
}

async function reviewedSync({ epic, projectId, preview }: { epic: string; projectId: string; preview: string }): Promise<{ epicId: string; review: SyncReviewDto }> {
    const { reviewSync } = await import("@/features/epics/server/branches/sync")
    const epicId = await epicIdOf(epic)
    const review = await reviewSync(epicId, projectId)
    if (review.token !== preview) throw new OpexToolError("Uma das branches avançou, ou o token não é deste repositório. Rode preview_epic_sync de novo.")
    if (review.blockers.length) throw new OpexToolError(review.blockers.join(" "))
    return { epicId, review }
}

async function reviewedPublish({ epic, projectIds, preview }: { epic: string; projectIds: readonly string[]; preview: string }): Promise<{ epicId: string; review: PublishReviewDto }> {
    const { reviewPublish } = await import("@/features/epics/server/environment/review")
    const epicId = await epicIdOf(epic)
    const review = await reviewPublish(epicId, projectIds)
    if (review.token !== preview) throw new OpexToolError("O que a revisão mostrou mudou, ou o token não é destes repositórios. Rode preview_epic_environment de novo.")
    const blocked = review.repos.filter((repo) => repo.blockers.length)
    if (blocked.length) throw new OpexToolError(blocked.map((repo) => `${repo.projectName}: ${repo.blockers.join(" ")}`).join(" "))
    return { epicId, review }
}

async function seenEnvironment({ epic, projectId, revision }: { epic: string; projectId: string; revision: string }) {
    const { getEpicBranches } = await import("@/features/epics/server/environment/view")
    const repo = (await getEpicBranches(await epicIdOf(epic))).repos.find((item) => item.projectId === projectId)
    if (!repo?.environment) throw new OpexToolError("Não há ambiente de teste para encerrar neste repositório.")
    if (repo.environment.revision !== revision) throw new OpexToolError("O ambiente mudou depois da consulta. Rode get_epic_test_status de novo.")
    return { projectName: repo.projectName, environment: repo.environment }
}

const stopSummary = ({ epic, removeVolumes }: { epic: string; removeVolumes?: boolean }, { projectName, environment }: Awaited<ReturnType<typeof seenEnvironment>>) =>
    `Encerrar o ambiente de teste do épico ${epic} em ${projectName}${removeVolumes ? " e apagar os volumes de teste dele" : ""}. ${stopTargets(environment, formatDateTime).join(". ")}.`

/** Quem recebe telemetria: o pedido ou, sem ele, a última escolha de cada ambiente. */
const receivingOf = (review: PublishReviewDto, requested?: readonly string[]) =>
    requested ?? review.repos.filter((repo) => repo.telemetry.enabled && !repo.telemetry.blocked).map((repo) => repo.projectId)

const sharedOf = (review: PublishReviewDto) => [...new Set(review.repos.flatMap((repo) => repo.sharedVariables))]

const syncSummary = ({ comparison, conflicts }: SyncReviewDto) =>
    [
        `Trazer ${comparison.incoming.total} commit(s) de ${comparison.finalBranch} (${short(comparison.finalSha)}) para ${comparison.branch} em ${comparison.repo}.`,
        `${comparison.finalBranch} não é alterada.`,
        ...(conflicts?.length ? [`Há ${conflicts.length} arquivo(s) em conflito: o Opex abre um PR para resolvê-los.`] : []),
    ].join(" ")

const publishSummary = (epic: string, review: PublishReviewDto, telemetry?: readonly string[]) => {
    const shared = sharedOf(review)
    const receiving = new Set(receivingOf(review, telemetry))
    const names = review.repos.filter((repo) => receiving.has(repo.projectId)).map((repo) => repo.projectName)
    return [
        `Publicar o ambiente de teste do épico ${epic}.`,
        ...review.repos.map((repo) => `${repo.projectName}: commit ${short(repo.sha)}${repo.current ? `, no lugar de ${short(repo.current.sha)}` : ""}.`),
        ...(names.length ? [`Recebe a telemetria de ${names.join(", ")}.`] : []),
        ...(shared.length ? [`Ao confirmar, você aceita usar serviços da produção (${shared.join(", ")}): o teste pode gravar arquivos, enviar e-mails e disparar eventos de verdade.`] : []),
    ].join(" ")
}

export const epicBranchReadTools = [
    defineTool({
        name: "get_epic_test_status",
        group: "epics",
        label: "Branch e ambiente de teste do épico",
        risk: "read",
        description: "Por repositório do épico: última sincronização da branch do épico com o destino final e o ambiente de teste (situação, endereço, commit no ar, entregas incluídas e se está desatualizado). Só o que o Opex já sabe, sem consultar o GitHub.",
        input: z.object({ epic: epicRef }),
        execute: async ({ epic }) => statusOf(await epicIdOf(epic)),
    }),
    defineTool({
        name: "get_epic_test_telemetry",
        group: "epics",
        label: "Telemetria do ambiente de teste do épico",
        risk: "read",
        description: "Situação da telemetria da versão no ar no ambiente de teste do épico: se está recebendo, último envio, volume, cobertura, perdas e última recusa. Também lista as publicações que podem ser analisadas pelo Agente Prognóstico, da mais nova para a mais antiga. Use search (commit, branch ou entrega) para filtrar e, enquanto vier next, repita a chamada com after igual a ele para ver as mais antigas.",
        input: z.object({ epic: epicRef, projectId: projectRef, search: z.string().trim().max(200).optional(), after: z.string().max(60).optional() }),
        execute: async ({ epic, projectId, search, after }) => {
            const { getEnvironmentTelemetry, listTestPublications } = await import("@/features/epics/telemetry/server/view")
            const epicId = await epicIdOf(epic)
            const [{ publicationId: _id, ...current }, { publications, next }] = await Promise.all([getEnvironmentTelemetry(epicId, projectId), listTestPublications(epicId, { projectId, q: search, after })])
            return { current, publications: publications.map(({ id, sha, activatedAt, endedAt, batches }) => ({ id, commit: short(sha), activatedAt, endedAt, batches })), next }
        },
    }),
    defineTool({
        name: "preview_epic_sync",
        group: "epics",
        label: "Ver sincronização da branch do épico",
        risk: "read",
        description: "Compara agora, no GitHub, a branch do épico com o destino final nos dois sentidos, com os arquivos em conflito e as mesas abertas. Não grava nada. O token devolvido é exigido por sync_epic_branch.",
        input: z.object({ epic: epicRef, projectId: projectRef }),
        execute: async ({ epic, projectId }) => {
            const { reviewSync } = await import("@/features/epics/server/branches/sync")
            const { comparison, ...review } = await reviewSync(await epicIdOf(epic), projectId)
            const { repo, branch, finalBranch, incoming, outgoing } = comparison
            const titles = ({ total, commits }: typeof incoming) => ({ total, commits: commits.slice(0, 20).map((commit) => `${short(commit.sha)} ${commit.title}`) })
            return { repo, branch, finalBranch, toBring: titles(incoming), onlyInEpic: titles(outgoing), ...review, conflicts: review.conflicts ?? "lista indisponível" }
        },
    }),
    defineTool({
        name: "preview_epic_environment",
        group: "epics",
        label: "Revisar ambiente de teste do épico",
        risk: "read",
        description: "O que seria publicado no ambiente de teste do épico: commit de cada repositório, entregas incluídas e as que ficam de fora, o que impede (banco igual ao da produção, por exemplo) e as variáveis iguais às da produção. Não publica nada. O token devolvido é exigido por publish_epic_environment.",
        input: z.object({ epic: epicRef, projectIds: projectRefs }),
        execute: async ({ epic, projectIds }) => {
            const { reviewPublish } = await import("@/features/epics/server/environment/review")
            const { token, repos, excluded } = await reviewPublish(await epicIdOf(epic), projectIds)
            return {
                token,
                repos: repos.map((repo) => ({ projectId: repo.projectId, project: repo.projectName, branch: repo.branch, commit: short(repo.sha), ...(repo.current ? { replaces: short(repo.current.sha) } : {}), included: codes(repo.deliveries), notIncluded: codes(repo.pending), blockers: repo.blockers, sharedWithProduction: repo.sharedVariables, telemetry: repo.telemetry })),
                excluded: excluded.map(({ projectName, reason }) => ({ project: projectName, reason })),
            }
        },
    }),
]

export const epicBranchConfirmedTools = [
    defineTool({
        name: "sync_epic_branch",
        group: "epics",
        label: "Sincronizar branch do épico",
        risk: "destructive",
        description: "Traz o destino final para a branch do épico num repositório, nunca o contrário. Rode antes preview_epic_sync e mande o token em preview. Com conflito ou branch protegida, abre um PR para a pessoa resolver; concluir ou cancelar esse PR é na tela do épico.",
        input: z.object({ epic: epicRef, projectId: projectRef, preview: reviewToken.describe("token devolvido por preview_epic_sync") }),
        describeConfirmation: async (input) => syncSummary((await reviewedSync(input)).review),
        execute: async (input, context) => {
            const { startSync } = await import("@/features/epics/server/branches/sync")
            const { outcome, message, sync } = await startSync(await epicIdOf(input.epic), input.projectId, input.preview, context.actorId)
            return { outcome, message, ...(sync?.pull ? { pr: sync.pull.url } : {}), ...(sync?.conflicts?.length ? { conflicts: sync.conflicts } : {}) }
        },
    }),
    defineTool({
        name: "publish_epic_environment",
        group: "epics",
        label: "Publicar ambiente de teste do épico",
        risk: "destructive",
        description: "Publica ou atualiza o ambiente de teste do épico no estado atual da branch dele. Rode antes preview_epic_environment com os mesmos projectIds e mande o token em preview. Continua em segundo plano: acompanhe por get_epic_test_status. Não publica em produção.",
        input: z.object({ epic: epicRef, projectIds: projectRefs, preview: reviewToken.describe("token devolvido por preview_epic_environment"), telemetry: z.array(projectRef).max(20).optional().describe("projectIds que recebem telemetria de uso nesta versão. Omitido = a última escolha de cada ambiente") }),
        describeConfirmation: async (input) => publishSummary(input.epic, (await reviewedPublish(input)).review, input.telemetry),
        execute: async (input, context) => {
            const { epicId, review } = await reviewedPublish(input)
            const shared = sharedOf(review)
            // O aviso está no card; sem card, ninguém o aceitou.
            if (shared.length && !context.confirmed) throw new OpexToolError(`Só o dono aceita usar serviços da produção no teste, na confirmação ou na tela do épico: ${shared.join(", ")}.`)
            const { publishEnvironments } = await import("@/features/epics/server/environment/publish")
            await publishEnvironments(epicId, { projectIds: input.projectIds, token: input.preview, acceptShared: shared.length > 0, telemetry: receivingOf(review, input.telemetry) }, context.actorId)
            return statusOf(epicId)
        },
    }),
    defineTool({
        name: "stop_epic_environment",
        group: "epics",
        label: "Encerrar ambiente de teste do épico",
        risk: "destructive",
        description: "Derruba o ambiente de teste do épico num repositório e libera a porta. A branch do épico, as variáveis e o banco de teste externo ficam. removeVolumes apaga também os volumes criados por ele. Rode antes get_epic_test_status e mande a revision do ambiente: se outra publicação entrar no meio, nada é encerrado.",
        input: z.object({ epic: epicRef, projectId: projectRef, revision: z.string().min(1).max(200).describe("environment.revision em get_epic_test_status"), removeVolumes: z.boolean().optional().describe("Padrão: false") }),
        describeConfirmation: async (input) => stopSummary(input, await seenEnvironment(input)),
        execute: async ({ epic, projectId, revision, removeVolumes = false }, context) => {
            const { stopEnvironment } = await import("@/features/epics/server/environment/teardown")
            const epicId = await epicIdOf(epic)
            await stopEnvironment(epicId, projectId, { removeVolumes, revision }, context.actorId)
            return statusOf(epicId)
        },
    }),
]
