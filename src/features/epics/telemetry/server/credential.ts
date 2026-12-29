import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto"
import { Types } from "mongoose"
import { DomainError } from "@/lib/api/route"
import { BASE_PATH } from "@/lib/base-path"
import { AcaoAuditoria, recordAudit } from "@/lib/db"
import { EpicEnvironment, type IEpicEnvironment, type IEpicEnvironmentVersion } from "@/lib/db/models/EpicBranches"
import { EpicTestPublication, EpicTestTelemetryHour, type IEpicTestPublication } from "@/lib/db/models/EpicTelemetry"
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

export const isCredentialValid = ({ revokedAt, credentialExpiresAt }: Pick<IEpicTestPublication, "revokedAt" | "credentialExpiresAt">, now: Date) => !revokedAt && credentialExpiresAt > now

/** Publicação dona da credencial. Qualquer divergência dá o mesmo `null`: a resposta não diz o que está errado. */
export async function publicationOf(authorization: string | null, now: Date): Promise<IEpicTestPublication | null> {
    const [, id, secret] = TOKEN.exec(/^Bearer (\S+)$/i.exec(authorization ?? "")?.[1] ?? "") ?? []
    if (!id || !secret) return null
    const publication = await EpicTestPublication.findOne({ _id: id }).lean()
    if (!publication || !timingSafeEqual(Buffer.from(publication.tokenHash, "hex"), Buffer.from(hashOf(secret), "hex"))) return null
    return isCredentialValid(publication, now) ? publication : null
}

type EnvironmentState = Pick<IEpicEnvironment, "status" | "offline" | "published" | "attempt">

/** O vínculo do ambiente decide: no ar, ainda em publicação, no ar sem receber ou fora. */
export function publicationState(publication: Pick<IEpicTestPublication, "_id" | "attempt" | "endedAt">, env: EnvironmentState | null): "live" | "pending" | "revoked" | "ended" {
    const id = String(publication._id)
    if (!env || publication.endedAt || env.status === "stopping" || env.status === "stopped") return "ended"
    if (env.published?.telemetry === id && !env.offline) return env.published.telemetryRevokedAt ? "revoked" : "live"
    return isEnvironmentBusy(env.status) && env.attempt === publication.attempt ? "pending" : "ended"
}

/** Tempo de sobra para gravar uma mudança. Vencida, um lote pode desfazer a reserva, e a mudança atrasada não é gravada. */
const HOLD_MS = 15_000
const HOLD_ATTEMPTS = 5

/** Vai em toda mudança gravada com `changeAir`. */
export const RELEASE_HOLD = { telemetryHold: null } as const

/** Invalida a gravação dos lotes já conferidos. */
const fenceWrites = (publicationId: string) => EpicTestTelemetryHour.updateMany({ publicationId }, { $inc: { revision: 1 } })

/**
 * Toda mudança que faz a versão no ar deixar de receber passa por aqui: troca, queda, encerramento e revogação. Primeiro reserva o
 * ambiente (os lotes novos esperam), depois invalida os que já tinham sido conferidos e só então grava. `commit` exige `held` no
 * filtro: sem a reserva, a mudança não acontece. Assim, depois da mudança gravada nenhum lote da versão anterior entra, mesmo se o
 * processo parar no meio.
 */
export async function changeAir(environmentId: string, commit: (held: { _id: string; "telemetryHold.token": string }) => Promise<boolean>): Promise<boolean> {
    for (let attempt = 0; attempt < HOLD_ATTEMPTS; attempt++) {
        const token = randomUUID()
        const held = { _id: environmentId, "telemetryHold.token": token }
        await EpicEnvironment.updateOne({ _id: environmentId }, { $set: { telemetryHold: { token, until: new Date(Date.now() + HOLD_MS) } } })
        let changed = false
        try {
            // Lida com a reserva feita: a versão no ar só muda por outra reserva, que tomaria o lugar desta.
            const env = await EpicEnvironment.findOne(held).lean()
            if (env?.published?.telemetry) await fenceWrites(env.published.telemetry)
            changed = env !== null && (await commit(held))
        } finally {
            if (!changed) await EpicEnvironment.updateOne(held, { $set: RELEASE_HOLD }).catch(() => undefined)
        }
        if (changed) return true
    }
    return false
}

/**
 * Leva o vínculo do ambiente para as publicações: marca a que está no ar e encerra as que saíram, com os horários gravados na
 * própria troca (`published.liveAt` e `airChangedAt`). Pode rodar de novo a qualquer momento: a rotina refaz o que uma queda
 * deixou pela metade, e a validade da credencial não depende dela.
 */
export async function settlePublications(environmentId: string): Promise<void> {
    // Nesta ordem: uma publicação criada entre as duas leituras não é julgada por um ambiente que ainda não a conhecia.
    const publications = await EpicTestPublication.find({ environmentId, endedAt: null }).lean()
    const env = publications.length ? await EpicEnvironment.findById(environmentId).lean() : null
    if (!env) return
    const now = new Date()
    for (const publication of publications) {
        const id = String(publication._id)
        const open = { _id: publication._id, endedAt: null }
        const revokedAt = env.published?.telemetry === id && !publication.revokedAt ? env.published.telemetryRevokedAt : null
        if (revokedAt) await EpicTestPublication.updateOne({ ...open, revokedAt: null }, { $set: { revokedAt } })
        // Vale também para a que já saiu sem ter sido marcada: ela esteve no ar e continua no histórico.
        if (env.published?.telemetry === id && !publication.activatedAt) await EpicTestPublication.updateOne({ ...open, activatedAt: null }, { $set: { activatedAt: env.published.liveAt ?? now, expiresAt: null } })
        if (publicationState(publication, env) !== "ended") continue
        // A tentativa que falhou sem trocar os containers não tem uma troca própria.
        const endedAt = env.airChangedAt && env.airChangedAt >= publication.createdAt ? env.airChangedAt : now
        await EpicTestPublication.updateOne(open, { $set: { endedAt, expiresAt: new Date(Number(endedAt) + TELEMETRY_RETENTION_MS) } })
    }
}

/** Rotina: refaz a marcação de todas as publicações abertas. */
export async function reconcilePublications(): Promise<void> {
    for (const environmentId of await EpicTestPublication.distinct("environmentId", { endedAt: null })) await settlePublications(environmentId)
}

/**
 * "Parar de receber": vale na hora, sem mexer no ambiente. A próxima publicação também nasce desligada, a menos que outra já tenha
 * começado: a escolha feita nela é mais nova.
 */
export async function revokeTelemetry(epicId: string, projectId: string, publicationId: string, actorId: string): Promise<void> {
    const env = await EpicEnvironment.findOne({ epicId, projectId }).lean()
    const publication = env && (await EpicTestPublication.findOne({ _id: publicationId, environmentId: String(env._id), revokedAt: null, endedAt: null }).lean())
    const revoked =
        publication &&
        (await changeAir(String(env._id), async (held) => {
            const current = await EpicEnvironment.findOne(held).lean()
            if (!current || publicationState(publication, current) !== "live") return false
            const preference = isEnvironmentBusy(current.status) ? {} : { telemetry: false }
            const saved = await EpicEnvironment.updateOne({ ...held, status: current.status, attempt: current.attempt }, { $set: { "published.telemetryRevokedAt": new Date(), ...preference, ...RELEASE_HOLD } })
            return saved.matchedCount > 0
        }))
    if (!env || !revoked) throw new DomainError(409, "Esta versão já não recebe telemetria. Confira de novo.", BRANCHES_ERROR.changed)
    await settlePublications(String(env._id))
    await recordAudit({ userId: actorId, entidade: EPIC_AUDIT_ENTITY, entidadeId: epicId, acao: AcaoAuditoria.ATUALIZAR, antes: { telemetriaTeste: { repositorio: env.repo, recebendo: true } }, depois: { telemetriaTeste: { repositorio: env.repo, recebendo: false } } })
    await notifyTelemetry(epicId, String(env._id))
}
