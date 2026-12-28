import { randomUUID } from "node:crypto"
import { DomainError } from "@/lib/api/route"
import { dbConnect } from "@/lib/db"
import { EpicLock } from "@/lib/db/models/Epic"
import { EPIC_ERROR } from "../constants"

/**
 * Trava com prazo no banco para as gravações que conferem ciclo e filiação. Fica no banco (e não em memória) porque a
 * prévia e a produção gravam na mesma base.
 */

const LOCK_ID = "links"
const LEASE_MS = 20_000
/** Duas chamadas ao GitHub, cada uma com o seu tempo limite (`GITHUB_TIMEOUT_MS`). */
const PULL_TEXT_LEASE_MS = 90_000
const WAIT_MS = 100
const ATTEMPTS = 100

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function acquire(lockId: string, holder: string, leaseMs: number): Promise<boolean> {
    const now = new Date()
    const taken = await EpicLock.updateOne({ _id: lockId, expiresAt: { $lte: now } }, { $set: { holder, expiresAt: new Date(now.getTime() + leaseMs) } })
    if (taken.matchedCount) return true
    if (await EpicLock.exists({ _id: lockId })) return false
    try {
        await EpicLock.create({ _id: lockId, holder, expiresAt: new Date(now.getTime() + leaseMs) })
        return true
    } catch {
        // Chave repetida: outro processo criou a trava antes.
        return false
    }
}

type Locked<T> = (stillHeld: () => Promise<boolean>) => Promise<T>

async function withLock<T>(lockId: string, leaseMs: number, run: Locked<T>): Promise<T> {
    await dbConnect()
    const holder = randomUUID()
    for (let attempt = 0; !(await acquire(lockId, holder, leaseMs)); attempt++) {
        if (attempt >= ATTEMPTS) throw new DomainError(409, "Outra alteração de épico está em andamento. Tente de novo em instantes.", EPIC_ERROR.locked)
        await wait(WAIT_MS)
    }
    try {
        return await run(async () => Boolean(await EpicLock.exists({ _id: lockId, holder, expiresAt: { $gt: new Date() } })))
    } finally {
        await EpicLock.updateOne({ _id: lockId, holder }, { $set: { expiresAt: new Date(0) } })
    }
}

export const withLinksLock = <T>(run: Locked<T>): Promise<T> => withLock(LOCK_ID, LEASE_MS, run)

/** Quem reescreve o texto de um PR, entre épicos e instâncias (OPE-291). */
export const withPullTextLock = <T>(repo: string, number: number, run: Locked<T>): Promise<T> => withLock(`pull-text:${repo.toLowerCase()}#${number}`, PULL_TEXT_LEASE_MS, run)
