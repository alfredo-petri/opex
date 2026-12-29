import { DomainError } from "@/lib/api/route"
import { dbConnect } from "@/lib/db"
import { EpicEnvironment } from "@/lib/db/models/EpicBranches"
import { EpicTestPublication, type IEpicTestPublication } from "@/lib/db/models/EpicTelemetry"
import { Project } from "@/lib/db/models/Project"
import { escapeRegex } from "@/lib/list/query"
import { BRANCHES_ERROR } from "../../branches/rules"
import { EMPTY_CATALOG, lossesOf } from "../merge"
import { telemetryStatus } from "../status"
import type { EnvironmentTelemetryDto, TestPublicationDto, TestPublicationListDto } from "../types"
import { publicationState } from "./credential"
import { readPublication } from "./read"

/** Leituras da tela (OPE-293): a situação do ambiente e as publicações que podem ser analisadas. */

const DAY = 86_400_000

const OFF: EnvironmentTelemetryDto = {
    publicationId: null,
    ...telemetryStatus(null, 0),
    revocable: false,
    delivered: true,
    lastReceivedAt: null,
    period: null,
    losses: lossesOf([], 0),
    coverage: { ratio: null, holes: [] },
    batches: { accepted: 0, duplicated: 0, refused: 0 },
    refusal: null,
}

export async function getEnvironmentTelemetry(epicId: string, projectId: string, now = new Date()): Promise<EnvironmentTelemetryDto> {
    await dbConnect()
    const env = await EpicEnvironment.findOne({ epicId, projectId }).lean()
    if (!env) throw new DomainError(404, "O ambiente de teste ainda não foi publicado", BRANCHES_ERROR.notFound)
    const id = env.published?.telemetry
    const publication = id ? await EpicTestPublication.findById(id).lean() : null
    if (!publication) return OFF
    const reading = await readPublication({ ...publication, catalog: EMPTY_CATALOG }, { from: new Date(Number(now) - DAY), to: now }, now, { series: false })
    const state = publicationState(publication, env)
    const [live, revoked] = [state === "live", state === "revoked" || publication.revokedAt !== null]
    const { status, hint } = telemetryStatus(
        {
            revoked,
            ended: publication.endedAt !== null,
            expired: new Date(publication.credentialExpiresAt) <= now,
            live,
            activatedAt: publication.activatedAt && Number(publication.activatedAt),
            lastReceivedAt: publication.lastReceivedAt && Number(publication.lastReceivedAt),
            lastRefusedAt: publication.lastRefusedAt && Number(publication.lastRefusedAt),
            losses: reading.losses,
            coverage: reading.coverage,
        },
        Number(now),
    )
    return {
        publicationId: String(publication._id),
        status,
        hint,
        revocable: live && !revoked,
        delivered: publication.delivered,
        lastReceivedAt: publication.lastReceivedAt && new Date(publication.lastReceivedAt).toISOString(),
        period: reading.period,
        losses: reading.losses,
        coverage: reading.coverage,
        batches: { accepted: publication.accepted, duplicated: publication.duplicated, refused: publication.refused },
        refusal: publication.lastRefusal && publication.lastRefusedAt && { ...publication.lastRefusal, at: new Date(publication.lastRefusedAt).toISOString() },
    }
}

const toPublicationDto = (publication: IEpicTestPublication, projectName: string): TestPublicationDto => ({
    id: String(publication._id),
    projectId: publication.projectId,
    projectName,
    repo: publication.repo,
    sha: publication.sha,
    branch: publication.branch,
    activatedAt: new Date(publication.activatedAt!).toISOString(),
    endedAt: publication.endedAt && new Date(publication.endedAt).toISOString(),
    lastReceivedAt: publication.lastReceivedAt && new Date(publication.lastReceivedAt).toISOString(),
    live: publication.endedAt === null,
    batches: publication.accepted,
    deliveries: publication.deliveries.map(({ taskId, code }) => ({ taskId, code })),
})

async function withNames(publications: IEpicTestPublication[]): Promise<TestPublicationDto[]> {
    if (!publications.length) return []
    const projects = await Project.find({ _id: { $in: [...new Set(publications.map((item) => item.projectId))] } }).select({ name: 1 }).lean()
    const names = new Map(projects.map((project) => [String(project._id), project.name]))
    return publications.map((item) => toPublicationDto(item, names.get(item.projectId) ?? item.repo))
}

const PAGE = 50

const CURSOR = /^(\d{1,15})_([a-f0-9]{24})$/

/** As que vêm depois do cursor. O id desempata publicações do mesmo instante. */
function olderThan(cursor: string): object {
    const [, at, id] = CURSOR.exec(cursor) ?? []
    if (!at || !id) throw new DomainError(400, "Página inválida. Abra a lista de novo.", "INVALID_CURSOR")
    const activatedAt = new Date(Number(at))
    return { $or: [{ activatedAt: { $lt: activatedAt } }, { activatedAt, _id: { $lt: id } }] }
}

/**
 * Publicações do épico que entraram no ar, da mais nova para a mais antiga, em páginas. A busca vale para todas as guardadas, não só
 * para as desta página: cada palavra precisa estar no projeto, no commit, na branch ou no código de uma entrega.
 */
export async function listTestPublications(epicId: string, { q = "", projectId, after }: { q?: string; projectId?: string; after?: string } = {}): Promise<TestPublicationListDto> {
    await dbConnect()
    const scope = { epicId, activatedAt: { $ne: null }, ...(projectId ? { projectId } : {}) }
    const words = q.trim().slice(0, 200).split(/[\s·]+/).filter(Boolean)
    const projects = words.length ? await Project.find({ _id: { $in: await EpicTestPublication.distinct("projectId", scope) } }).select({ name: 1 }).lean() : []
    const matching = words.map((word) => {
        const pattern = new RegExp(escapeRegex(word), "i")
        return { $or: [{ sha: pattern }, { branch: pattern }, { repo: pattern }, { "deliveries.code": pattern }, { projectId: { $in: projects.filter(({ name }) => pattern.test(name)).map(({ _id }) => String(_id)) } }] }
    })
    const conditions = [...matching, ...(after ? [olderThan(after)] : [])]
    const found = await EpicTestPublication.find({ ...scope, ...(conditions.length ? { $and: conditions } : {}) })
        .sort({ activatedAt: -1, _id: -1 })
        .limit(PAGE + 1)
        .lean()
    const page = found.slice(0, PAGE)
    const last = found.length > PAGE ? page.at(-1)! : null
    return { publications: await withNames(page), next: last && `${Number(last.activatedAt)}_${last._id}` }
}

/** Uma publicação deste épico; `null` = não existe mais, é de outro épico ou nunca entrou no ar. */
export async function findTestPublication(epicId: string, publicationId: string): Promise<{ record: IEpicTestPublication; dto: TestPublicationDto } | null> {
    if (!/^[a-f0-9]{24}$/.test(publicationId)) return null
    await dbConnect()
    const record = await EpicTestPublication.findOne({ _id: publicationId, epicId, activatedAt: { $ne: null } }).lean()
    return record && { record, dto: (await withNames([record]))[0]! }
}
