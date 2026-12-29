import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { Types } from "mongoose"
import { DomainError } from "@/lib/api/route"
import { BASE_PATH } from "@/lib/base-path"
import { AcaoAuditoria, recordAudit } from "@/lib/db"
import { EpicEnvironment, type IEpicEnvironment, type IEpicEnvironmentVersion } from "@/lib/db/models/EpicBranches"
import { EpicTestPublication, type IEpicTestPublication } from "@/lib/db/models/EpicTelemetry"
import { isLoopbackHost } from "@/features/agentic/preview-host"
import { BRANCHES_ERROR, isEnvironmentBusy } from "../../branches/rules"
import { EPIC_AUDIT_ENTITY } from "../../constants"
import { TELEMETRY_ENV, TELEMETRY_RETENTION_MS, TEST_TELEMETRY_PATH, TEST_TELEMETRY_VERSION } from "../contract"
import type { EnvVariable } from "../delivery"
import { notifyTelemetry } from "./events"

/**
 * Credencial de cada publicação de teste (OPE-293). O banco guarda só o hash, e ela só vale enquanto `EpicEnvironment.published`
 * apontar para a publicação: a gravação que põe a versão no ar é a mesma que troca a credencial em vigor.
 */

const TOKEN = /^mt_pub_([a-f0-9]{24})\.([A-Za-z0-9_-]{43})$/

/** Endereço público do Opex para o servidor da aplicação; `null` = não configurado (ou só acessível desta máquina). */
export function telemetryEndpoint(env: Record<string, string | undefined> = process.env): string | null {
    for (const key of ["APP_URL", "NEXT_PUBLIC_APP_URL"]) {
        try {
            const url = new URL(env[key]?.trim() ?? "")
            if (/^https?:$/.test(url.protocol) && !isLoopbackHost(url.hostname)) return `${url.origin}${BASE_PATH}${TEST_TELEMETRY_PATH}`
        } catch {
            // Sem valor ou fora do formato: tenta a próxima.
        }
    }
    return null
}

export const telemetryBlocker = (): string | null => (telemetryEndpoint() ? null : "O Opex não tem endereço público configurado (APP_URL): a aplicação não teria para onde enviar.")

const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex")

const variablesOf = (token: string): EnvVariable[] => [
    { key: TELEMETRY_ENV.url, value: telemetryEndpoint() ?? "" },
    { key: TELEMETRY_ENV.token, value: token },
    { key: TELEMETRY_ENV.version, value: String(TEST_TELEMETRY_VERSION) },
]

/** Valores sem credencial, para a revisão ler o Compose como ele vai subir. */
export const reviewVariables = (): EnvVariable[] => variablesOf(`mt_pub_${"0".repeat(24)}.${"0".repeat(43)}`)

/** Publicação e credencial novas desta tentativa. O segredo sai só daqui, para o `.env` do ambiente. */
export async function issueCredential(env: Pick<IEpicEnvironment, "_id" | "epicId" | "projectId" | "repo">, attempt: string, target: IEpicEnvironmentVersion): Promise<{ id: string; variables: EnvVariable[] }> {
    if (!telemetryEndpoint()) throw new DomainError(409, telemetryBlocker()!, BRANCHES_ERROR.blocked)
    const id = new Types.ObjectId()
    const secret = randomBytes(32).toString("base64url")
    const createdAt = new Date()
    const expiresAt = new Date(Number(createdAt) + TELEMETRY_RETENTION_MS)
    await EpicTestPublication.create({
        _id: id,
        environmentId: String(env._id),
        epicId: env.epicId,
        projectId: env.projectId,
        repo: env.repo,
        attempt,
        publicationId: target.publicationId,
        sha: target.sha,
        branch: target.branch,
        deliveries: target.deliveries,
        tokenHash: hashOf(secret),
        credentialExpiresAt: expiresAt,
        createdAt,
        // Uma tentativa abandonada também sai sozinha.
        expiresAt,
    })
    return { id: String(id), variables: variablesOf(`mt_pub_${id}.${secret}`) }
}

/** Publicação dona da credencial. Qualquer divergência dá o mesmo `null`: a resposta não diz o que está errado. */
export async function publicationOf(authorization: string | null, now: Date): Promise<IEpicTestPublication | null> {
    const [, id, secret] = TOKEN.exec(/^Bearer (\S+)$/i.exec(authorization ?? "")?.[1] ?? "") ?? []
    if (!id || !secret) return null
    const publication = await EpicTestPublication.findOne({ _id: id }).lean()
    if (!publication || !timingSafeEqual(Buffer.from(publication.tokenHash, "hex"), Buffer.from(hashOf(secret), "hex"))) return null
    return publication.revokedAt || publication.credentialExpiresAt <= now ? null : publication
}

type EnvironmentState = Pick<IEpicEnvironment, "status" | "offline" | "published" | "target" | "attempt">

/** O vínculo do ambiente decide: no ar, ainda em publicação ou fora. */
export function publicationState(publication: Pick<IEpicTestPublication, "_id" | "attempt" | "endedAt">, env: EnvironmentState | null): "live" | "pending" | "ended" {
    const id = String(publication._id)
    if (!env || publication.endedAt || env.status === "stopping" || env.status === "stopped") return "ended"
    if (env.published?.telemetry === id && !env.offline) return "live"
    return isEnvironmentBusy(env.status) && env.target?.telemetry === id && env.attempt === publication.attempt ? "pending" : "ended"
}

/**
 * Leva o vínculo do ambiente para as publicações: marca a que está no ar e encerra as que saíram. Pode rodar de novo a qualquer
 * momento; a validade da credencial não depende dela.
 */
export async function settlePublications(environmentId: string): Promise<void> {
    const env = await EpicEnvironment.findById(environmentId).lean()
    if (!env) return
    const now = new Date()
    for (const publication of await EpicTestPublication.find({ environmentId, endedAt: null }).lean()) {
        const state = publicationState(publication, env)
        if (state === "live" && !publication.activatedAt) await EpicTestPublication.updateOne({ _id: publication._id, activatedAt: null, endedAt: null }, { $set: { activatedAt: now, expiresAt: null } })
        if (state === "ended") await EpicTestPublication.updateOne({ _id: publication._id, endedAt: null }, { $set: { endedAt: now, expiresAt: new Date(Number(now) + TELEMETRY_RETENTION_MS) } })
    }
}

/** "Parar de receber": vale na hora, sem mexer no ambiente. A próxima publicação também nasce desligada. */
export async function revokeTelemetry(epicId: string, projectId: string, publicationId: string, actorId: string): Promise<void> {
    const env = await EpicEnvironment.findOne({ epicId, projectId }).lean()
    const revoked = env && (await EpicTestPublication.updateOne({ _id: publicationId, environmentId: String(env._id), revokedAt: null, endedAt: null }, { $set: { revokedAt: new Date() } }))
    if (!env || !revoked?.matchedCount) throw new DomainError(409, "Esta versão já não recebe telemetria. Confira de novo.", BRANCHES_ERROR.changed)
    await EpicEnvironment.updateOne({ _id: env._id }, { $set: { telemetry: false } })
    await recordAudit({ userId: actorId, entidade: EPIC_AUDIT_ENTITY, entidadeId: epicId, acao: AcaoAuditoria.ATUALIZAR, antes: { telemetriaTeste: { repositorio: env.repo, recebendo: true } }, depois: { telemetriaTeste: { repositorio: env.repo, recebendo: false } } })
    await notifyTelemetry(epicId, String(env._id))
}
