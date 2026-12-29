import { DomainError } from "@/lib/api/route"
import { dbConnect } from "@/lib/db"
import { EpicEnvironment } from "@/lib/db/models/EpicBranches"
import { EpicTestPublication, type IEpicTestPublication } from "@/lib/db/models/EpicTelemetry"
import { Project } from "@/lib/db/models/Project"
import { BRANCHES_ERROR } from "../../branches/rules"
import { EMPTY_CATALOG, lossesOf } from "../merge"
import { telemetryStatus } from "../status"
import type { EnvironmentTelemetryDto, TestPublicationDto } from "../types"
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
    const live = publicationState(publication, env) === "live"
    const { status, hint } = telemetryStatus(
        {
            revoked: publication.revokedAt !== null,
            ended: publication.endedAt !== null,
            expired: new Date(publication.credentialExpiresAt) <= now,
            live,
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
        revocable: live && !publication.revokedAt,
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

/** Publicações do épico que entraram no ar, da mais nova para a mais antiga. */
export async function listTestPublications(epicId: string): Promise<TestPublicationDto[]> {
    await dbConnect()
    return withNames(await EpicTestPublication.find({ epicId, activatedAt: { $ne: null } }).sort({ activatedAt: -1 }).limit(100).lean())
}

/** Uma publicação deste épico; `null` = não existe mais, é de outro épico ou nunca entrou no ar. */
export async function findTestPublication(epicId: string, publicationId: string): Promise<{ record: IEpicTestPublication; dto: TestPublicationDto } | null> {
    if (!/^[a-f0-9]{24}$/.test(publicationId)) return null
    await dbConnect()
    const record = await EpicTestPublication.findOne({ _id: publicationId, epicId, activatedAt: { $ne: null } }).lean()
    return record && { record, dto: (await withNames([record]))[0]! }
}
