import type { AgentConfig } from "../schemas"

/**
 * Agente e modelo com que a etapa em andamento começou (OPE-292). O apontamento de horas é reconciliado várias vezes
 * durante o turno: sem isto, uma troca na mesa, no épico ou na central apareceria no período de um turno que segue com o
 * modelo anterior. Vive só na memória do processo que roda o turno, em `globalThis` como o barramento da mesa.
 */

type TurnAgent = Pick<AgentConfig, "agent" | "model">

const holder = globalThis as unknown as { __agenticTurnAgents?: Map<string, TurnAgent & { stage: string }> }
const agents = (holder.__agenticTurnAgents ??= new Map())

/** `runId`: a mesa ou, em "Refinando", o refinamento (`activeRunId`). */
export function holdTurnAgent(runId: string, stage: string, { agent, model }: TurnAgent): void {
    agents.set(runId, { stage, agent, model })
}

export function releaseTurnAgent(runId: string): void {
    agents.delete(runId)
}

/** Agente da etapa em andamento (`null` = ela ainda não começou um turno do agente neste processo). */
export function heldTurnAgent(runId: string, stage: string): TurnAgent | null {
    const held = agents.get(runId)
    return held?.stage === stage ? held : null
}
