import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { publicEndpoint } from "@/features/epics/telemetry/server/endpoint"
import { OPEX_PROJECT } from "@/features/observability/constants"
import { requireObservedProject, type ObservedProject } from "@/features/observability/server/registry"
import { DomainError } from "@/lib/api/route"
import { recordAudit } from "@/lib/audit/record"
import { dbConnect } from "@/lib/db"
import { ObservabilityProject, type IObservabilityProject } from "@/lib/db/models/Observability"
import { ProductionTelemetryHour, ProductionTelemetrySource, type IProductionTelemetrySource } from "@/lib/db/models/ProductionTelemetry"
import { isPreviewInstance } from "@/lib/instance"
import { PREVIOUS_CREDENTIAL_MS, PRODUCTION_ENV, PRODUCTION_TELEMETRY_PATH, PRODUCTION_TELEMETRY_VERSION } from "../contract"
import type { IssuedCredentialDto } from "../types"
import { notifyTelemetry } from "./events"

/**
 * Credencial de produção de cada projeto (OPE-294). O banco guarda só o hash. Não vence sozinha: um vencimento esquecido pararia a
 * coleta no meio do uso. Trocar mantém a anterior por 24 horas; revogar vale na hora para as duas.
 */

const TOKEN = /^mt_prd_([a-f0-9]{24})\.([A-Za-z0-9_-]{43})$/
const AUDIT_ENTITY = "ProductionTelemetry"

const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex")

/** Por que a credencial não pode ser gerada aqui; `null` = pode. */
export function credentialBlocker({ id, archivedAt }: Pick<ObservedProject, "id" | "archivedAt">): string | null {
    if (id === OPEX_PROJECT) return "O Opex não envia telemetria para si mesmo: medir a recepção geraria novos envios sem fim."
    if (archivedAt) return "O projeto está arquivado. Restaure-o para receber telemetria."
    if (isPreviewInstance()) return "Não dá para configurar na prévia: ela usa o banco da produção. Configure no Opex publicado."
    return publicEndpoint(PRODUCTION_TELEMETRY_PATH) ? null : "O Opex não tem endereço público configurado (APP_URL): a aplicação não teria para onde enviar."
}

/** Por que a credencial em uso não pode ser revogada aqui; `null` = pode. Na prévia, cortaria a coleta da produção. */
export const revocationBlocker = ({ current }: Pick<IProductionTelemetrySource, "current">): string | null =>
    current && isPreviewInstance() ? "Não dá para revogar a credencial na prévia: ela usa o banco da produção. Faça isso no Opex publicado." : null

/** Recusa antes de qualquer mudança que revogaria a credencial em uso. */
export async function requireRevocable(projectId: string): Promise<void> {
    const source = await ProductionTelemetrySource.findById(projectId).lean()
    const blocked = source && revocationBlocker(source)
    if (blocked) throw new DomainError(409, blocked, "TELEMETRY_BLOCKED")
}

/** Recusa, na prévia, trocar a fonte de deploy de quem está enviando: a produção passaria a recusar os lotes. */
export async function requireSourceChange(projectId: string): Promise<void> {
    if (isPreviewInstance() && (await ProductionTelemetrySource.findById(projectId).lean())?.current) throw new DomainError(409, "Não dá para mudar o ambiente nem o workflow de deploy na prévia: o projeto está enviando telemetria, e ela usa o banco da produção. Altere no Opex publicado.", "PREVIEW_LOCKED")
}

const conflict = () => new DomainError(409, "A credencial mudou em outro lugar. Confira a situação antes de tentar de novo.", "VERSION_CONFLICT")

/** Gera a credencial (ou outra, no lugar da atual). O segredo sai só daqui, uma vez. `revision` é a que a pessoa viu. */
export async function issueCredential(projectId: string, revision: number, actorId: string, now = new Date()): Promise<IssuedCredentialDto> {
    await dbConnect()
    const blocked = credentialBlocker(await requireObservedProject(projectId))
    if (blocked) throw new DomainError(409, blocked, "TELEMETRY_BLOCKED")
    const id = randomBytes(12).toString("hex")
    const secret = randomBytes(32).toString("base64url")
    const known = await ProductionTelemetrySource.findById(projectId).lean()
    if ((known?.revision ?? 0) !== revision) throw conflict()
    const current = { id, hash: hashOf(secret), createdAt: now }
    const until = known?.current ? new Date(Number(now) + PREVIOUS_CREDENTIAL_MS) : null
    const change = { current, previous: known?.current && until ? { ...known.current, until } : null, revision: revision + 1, revokedAt: null, configuredAt: known?.current ? known.configuredAt : now }
    if (known) {
        if (!(await ProductionTelemetrySource.updateOne({ _id: projectId, revision }, { $set: change })).matchedCount) throw conflict()
    } else {
        try {
            await ProductionTelemetrySource.create({ _id: projectId, ...change })
        } catch (error) {
            if ((error as { code?: number }).code !== 11000) throw error
            throw conflict()
        }
    }
    await recordAudit({ userId: actorId, entidade: AUDIT_ENTITY, entidadeId: projectId, acao: known?.current ? "ATUALIZAR" : "CRIAR", antes: known?.current ? { credencial: known.current.id } : undefined, depois: { credencial: id, ...(until ? { anteriorAte: until } : {}) } })
    await notifyTelemetry(projectId)
    return {
        variables: [
            { key: PRODUCTION_ENV.url, value: publicEndpoint(PRODUCTION_TELEMETRY_PATH)! },
            { key: PRODUCTION_ENV.token, value: `mt_prd_${id}.${secret}` },
            { key: PRODUCTION_ENV.version, value: String(PRODUCTION_TELEMETRY_VERSION) },
        ],
        previousUntil: until?.toISOString() ?? null,
    }
}

/**
 * Encerra as credenciais. Primeiro deixa de valer, depois muda a revisão das horas: um lote já conferido perde a gravação e, na nova
 * volta, é recusado. Quando esta função termina, nenhum lote entra. `revision` nula = a que estiver valendo (projeto arquivado).
 */
export async function revokeCredential(projectId: string, revision: number | null, actorId: string, now = new Date()): Promise<void> {
    await dbConnect()
    await requireRevocable(projectId)
    const known = await ProductionTelemetrySource.findById(projectId).lean()
    if (revision === null && !known?.current) return
    if (!known?.current) throw new DomainError(409, "Este projeto já não recebe telemetria.", "INVALID_STATE")
    const saved = await ProductionTelemetrySource.updateOne({ _id: projectId, ...(revision === null ? {} : { revision }) }, { $set: { current: null, previous: null, revokedAt: now }, $inc: { revision: 1 } })
    if (!saved.matchedCount) throw conflict()
    await ProductionTelemetryHour.updateMany({ project: projectId }, { $inc: { revision: 1 } })
    await recordAudit({ userId: actorId, entidade: AUDIT_ENTITY, entidadeId: projectId, acao: "EXCLUIR", antes: { credencial: known.current.id }, depois: { revogada: true } })
    await notifyTelemetry(projectId)
}

const sameHash = (saved: string, secret: string) => timingSafeEqual(Buffer.from(saved, "hex"), Buffer.from(hashOf(secret), "hex"))

/** Credencial ainda aceita, a atual ou a anterior dentro do prazo. */
const acceptedIn = ({ current, previous }: Pick<IProductionTelemetrySource, "current" | "previous">, id: string, now: Date) => (current?.id === id ? current : previous?.id === id && new Date(previous.until) > now ? previous : null)

export interface Sender {
    source: IProductionTelemetrySource
    credentialId: string
}

/** Projeto dono da credencial. Qualquer divergência dá o mesmo `null`: a resposta não diz o que está errado. */
export async function senderOf(authorization: string | null, now: Date): Promise<Sender | null> {
    const [, id, secret] = TOKEN.exec(/^Bearer (\S+)$/i.exec(authorization ?? "")?.[1] ?? "") ?? []
    if (!id || !secret) return null
    const source = await ProductionTelemetrySource.findOne({ $or: [{ "current.id": id }, { "previous.id": id }] }).lean()
    const credential = source && acceptedIn(source, id, now)
    return source && credential && sameHash(credential.hash, secret) ? { source, credentialId: id } : null
}

/** Confere no banco se a credencial e o projeto continuam valendo. */
export async function isReceiving({ source: { _id }, credentialId }: Sender, now: Date): Promise<boolean> {
    const [source, project] = await Promise.all([ProductionTelemetrySource.findById(_id).lean(), ObservabilityProject.findById(_id).lean<IObservabilityProject | null>()])
    return Boolean(source && acceptedIn(source, credentialId, now) && project && !project.archivedAt && _id !== OPEX_PROJECT)
}
