import { DomainError } from "@/lib/api/route"
import { AcaoAuditoria, recordAudit } from "@/lib/db"
import { AgenticCentral } from "@/lib/db/models/Agentic"
import { DevTask } from "@/lib/db/models/DevTask"
import { Epic, type IEpic } from "@/lib/db/models/Epic"
import { measureEpicModelSave } from "@/lib/telemetry/model-turns"
import { WORKBENCH_MODEL_ROLE_INFO, WORKBENCH_MODEL_ROLES, type WorkbenchModelRole } from "@/features/agentic/constants"
import { inheritedRoleAgent, modelOverridesOf, parseCentralConfig, toModelChoice, type AdversaryAgent, type ModelOverride, type RefinerAgent } from "@/features/agentic/logic"
import type { AgenticSettings, CentralConfig, WorkbenchModelInput } from "@/features/agentic/schemas"
import { describeModel, refinerAgent, validatedModelOverride } from "@/features/agentic/server/models"
import { loadAgenticSettings } from "@/features/agentic/server/settings"
import { EPIC_AUDIT_ENTITY, EPIC_ERROR } from "../constants"
import type { EpicCommandSource } from "../execution/constants"
import type { EpicModelsDto, EpicRoleModelDto } from "../types"
import { loadActiveEpic, loadEpic, type EpicRoot } from "./children"
import { publishEpicUpdated } from "./events"
import { withLinksLock } from "./lock"

/**
 * Modelos por etapa do épico (OPE-292): o que as mesas das entregas herdam antes da central. O turno lê por
 * `model-overrides.ts`; aqui ficam a consulta da tela e a gravação.
 */

interface CentralModels {
    project: string | null
    config: Pick<CentralConfig, "agents">
    adversary: boolean
}

interface Bases {
    settings: AgenticSettings
    centrals: CentralModels[]
    refiner: RefinerAgent | null
    adversary: AdversaryAgent | null
}

/** Centrais das entregas do épico; sem entregas, a do projeto dele; sem central, só as Configurações Padrão. */
async function loadBases({ root }: EpicRoot): Promise<Bases> {
    const adversarial = await import("@/features/adversarial-agent/server/workflow-hook")
    const children = await DevTask.find({ epicId: String(root._id), archived: { $ne: true } }).select({ projectId: 1 }).lean()
    const projectIds = children.length ? [...new Set(children.map((task) => task.projectId))] : [root.projectId]
    const [{ settings }, docs, refiner, adversary] = await Promise.all([
        loadAgenticSettings(),
        AgenticCentral.find({ projectId: { $in: projectIds } }).select({ projectName: 1, config: 1 }).sort({ projectName: 1 }).lean(),
        refinerAgent(),
        adversarial.adversaryAgent(),
    ])
    const centrals = await Promise.all(docs.map(async (doc) => ({ project: doc.projectName, config: parseCentralConfig(doc.config), adversary: await adversarial.adversaryApplies(String(doc._id)) })))
    return { settings, centrals: centrals.length ? centrals : [{ project: null, config: parseCentralConfig(null), adversary: false }], refiner, adversary }
}

const sameModel = (a: ModelOverride | { model: string | null; variant: string | null } | null, b: typeof a) => a?.model === b?.model && (a?.variant ?? null) === (b?.variant ?? null)

function roleModel(role: WorkbenchModelRole, override: ModelOverride | null, { settings, centrals, refiner, adversary }: Bases): EpicRoleModelDto {
    // Sem a camada do épico: é o que a entrega herdaria se esta etapa voltasse à herança.
    const inherited = centrals.map(({ project, config }) => ({ project, ...inheritedRoleAgent(settings, config, role, {}, refiner, adversary) }))
    const lines = inherited.map(({ project, agent, source }) => ({ project, model: agent.model, variant: agent.model ? agent.variant : null, source }))
    const first = lines[0]!
    const diverges = lines.some((line) => !sameModel(line, first) || line.source !== first.source)
    // Sem um valor único, `inherited` fica vazio e quem lê usa `byCentral`.
    const base = diverges ? { agent: null, model: null, variant: null } : inherited[0]!.agent
    return { role, choice: toModelChoice(base, override, diverges ? undefined : first.source, "epic"), byCentral: diverges ? lines : null }
}

async function toDto(loaded: EpicRoot, saved: IEpic["modelOverrides"]): Promise<EpicModelsDto> {
    const bases = await loadBases(loaded)
    const overrides = modelOverridesOf(saved)
    // O Agente Adversário só aparece quando revisa alguma central do épico ou já tem modelo salvo.
    const roles = WORKBENCH_MODEL_ROLES.filter((role) => role !== "adversarial" || overrides.adversarial || bases.centrals.some((central) => central.adversary))
    return { epicId: String(loaded.root._id), code: loaded.root.code, editable: loaded.epic.status === "active", roles: roles.map((role) => roleModel(role, overrides[role] ?? null, bases)) }
}

export async function getEpicModels(epicId: string): Promise<EpicModelsDto> {
    const loaded = await loadEpic(epicId)
    return toDto(loaded, loaded.epic.modelOverrides)
}

const auditText = (override: ModelOverride | null) => (override ? describeModel(override) : "herda da central")

/**
 * Troca o modelo de uma etapa das mesas do épico; `model: null` volta a herdar da central. Vale a partir do próximo turno
 * das mesas que herdam do épico. Cada etapa é gravada sozinha, então duas telas não se sobrescrevem.
 */
export async function setEpicModel(epicId: string, input: WorkbenchModelInput, actorId: string, source: EpicCommandSource = "tela") {
    return measureEpicModelSave(input.role, source, input.model ? "save" : "remove", async () => {
        const { role } = input
        await loadActiveEpic(epicId)
        const { label } = WORKBENCH_MODEL_ROLE_INFO[role]
        const override = await validatedModelOverride(input, label, true)
        const { loaded, before } = await withLinksLock(async () => {
            const loaded = await loadActiveEpic(epicId)
            const before = modelOverridesOf(loaded.epic.modelOverrides)[role] ?? null
            const path = `modelOverrides.${role}`
            const { matchedCount } = await Epic.updateOne({ taskId: epicId, status: "active" }, override ? { $set: { [path]: override } } : { $unset: { [path]: "" } })
            if (!matchedCount) throw new DomainError(409, `O épico ${loaded.root.code} não está mais ativo: reabra-o para mudar os modelos`, EPIC_ERROR.notActive)
            return { loaded, before }
        })
        if (!sameModel(before, override)) {
            await recordAudit({
                userId: actorId,
                entidade: EPIC_AUDIT_ENTITY,
                entidadeId: epicId,
                acao: AcaoAuditoria.ATUALIZAR,
                antes: { codigo: loaded.root.code, etapa: label, modelo: auditText(before) },
                depois: { codigo: loaded.root.code, etapa: label, modelo: auditText(override), origem: source },
            })
            await publishEpicUpdated(epicId, "models")
        }
        // O resumo depende de outras consultas. O PUT confirma só a etapa persistida.
        return { epic: loaded.root.code, role, definedInEpic: Boolean(override), model: override?.model ?? null, variant: override?.variant ?? null }
    })
}
