import { randomUUID } from "node:crypto"
import { DomainError } from "@/lib/api/route"
import { decryptSecret, encryptSecret, isSecretBoxConfigured } from "@/lib/crypto/secretBox"
import { AcaoAuditoria, recordAudit } from "@/lib/db"
import { EpicEnvironment, type IEpicEnvironment } from "@/lib/db/models/EpicBranches"
import { EPIC_AUDIT_ENTITY } from "../../constants"
import { BRANCHES_ERROR, isEnvironmentBusy } from "../../branches/rules"
import type { EnvironmentVariablesInput } from "../../branches/schemas"
import type { EnvironmentVariablesDto } from "../../branches/types"
import { publishEpicUpdated } from "../events"
import { assertIsolationSupported } from "../integration/compatibility"
import { loadRepo } from "../integration/service"

/** Variáveis do ambiente de teste do épico (OPE-290): cifradas no banco; o valor só sai por "Visualizar" ou para o host. */

export const toVariablesDto = (env: IEpicEnvironment | null): EnvironmentVariablesDto => ({
    keys: (env?.variables ?? []).map((item) => item.key),
    revision: env?.variablesRevision ?? null,
    databaseKeys: env?.databaseKeys ?? [],
    noDatabase: env?.noDatabase ?? false,
    noProduction: env?.noProduction ?? false,
})

/** Documento do ambiente, criado na primeira configuração ou publicação. */
export async function ensureEnvironment(epicId: string, projectId: string, repo: string): Promise<IEpicEnvironment> {
    const existing = await EpicEnvironment.findOne({ epicId, projectId }).lean()
    if (existing) return existing
    try {
        await EpicEnvironment.create({ epicId, projectId, repo, status: "idle" })
    } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error
    }
    return (await EpicEnvironment.findOne({ epicId, projectId }).lean())!
}

export const decryptVariables = (env: Pick<IEpicEnvironment, "variables">): { key: string; value: string }[] => env.variables.map(({ key, value }) => ({ key, value: decryptSecret(value) }))

export async function saveEnvironmentVariables(epicId: string, projectId: string, input: EnvironmentVariablesInput, actorId: string): Promise<EnvironmentVariablesDto> {
    assertIsolationSupported()
    const { repo } = await loadRepo(epicId, projectId)
    if (!isSecretBoxConfigured()) throw new DomainError(409, "A chave de criptografia das integrações não está configurada no servidor", BRANCHES_ERROR.blocked)
    const env = await ensureEnvironment(epicId, projectId, repo)
    const changed = () => new DomainError(409, "As variáveis mudaram em outra tela. Confira e salve de novo.", BRANCHES_ERROR.changed)
    if (env.variablesRevision !== input.revision) throw changed()
    if (isEnvironmentBusy(env.status)) throw new DomainError(409, "Há uma publicação em andamento: salve as variáveis quando ela terminar", BRANCHES_ERROR.busy)
    const saved = new Map(env.variables.map((item) => [item.key, item.value]))
    const variables = input.variables.map(({ key, value, keep }) => {
        const current = saved.get(key)
        if (keep && !current) throw changed()
        return { key, value: keep && current ? current : encryptSecret(value) }
    })
    const changes = { variables, variablesRevision: randomUUID(), databaseKeys: input.databaseKeys, noDatabase: input.noDatabase, noProduction: input.noProduction }
    const result = await EpicEnvironment.updateOne({ _id: env._id, variablesRevision: input.revision, status: env.status }, { $set: changes })
    if (!result.matchedCount) throw changed()
    await recordAudit({
        userId: actorId,
        entidade: EPIC_AUDIT_ENTITY,
        entidadeId: epicId,
        acao: AcaoAuditoria.ATUALIZAR,
        antes: { ambienteTeste: { repo, variaveis: [...saved.keys()], semBanco: env.noDatabase, semProducao: env.noProduction } },
        depois: { ambienteTeste: { repo, variaveis: variables.map((item) => item.key), semBanco: input.noDatabase, semProducao: input.noProduction } },
    })
    await publishEpicUpdated(epicId, "updated")
    return toVariablesDto(await EpicEnvironment.findById(String(env._id)).lean())
}

/** "Visualizar" do dono: auditado só com o nome da variável. */
export async function revealEnvironmentVariable(epicId: string, projectId: string, key: string, actorId: string): Promise<{ value: string }> {
    const env = await EpicEnvironment.findOne({ epicId, projectId }).lean()
    const item = env?.variables.find((variable) => variable.key === key)
    if (!item) throw new DomainError(404, "Variável não encontrada", BRANCHES_ERROR.notFound)
    const value = decryptSecret(item.value)
    await recordAudit({ userId: actorId, entidade: EPIC_AUDIT_ENTITY, entidadeId: epicId, acao: AcaoAuditoria.REVELAR_SEGREDO, depois: { campo: key } })
    return { value }
}
