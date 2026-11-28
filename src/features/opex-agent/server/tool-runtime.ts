import { dynamicTool, type ToolSet } from "ai"
import { loggerFor } from "@/lib/logger"
import type { OpexConfirmationDto } from "../types"
import { toolErrorMessage, type OpexTool, type OpexToolContext } from "./tools/define"
import { needsConfirmation } from "./tools/registry"
import { compactToolOutput, MAX_TOOL_OUTPUT_CHARS } from "./tool-display"
import { chatFileResult, type AgentFileCardRef } from "@/features/agent-documents/chat-files"

export { MAX_TOOL_DISPLAY_CHARS, MAX_TOOL_OUTPUT_CHARS, compactToolOutput, redactToolInput, stringifyForDisplay } from "./tool-display"

const log = loggerFor({ module: "opex-agent" })

export interface ToolRuntimeHooks {
    /** Grava a ação pendente e devolve o card de confirmação. */
    requestConfirmation: (tool: OpexTool, input: unknown, toolCallId: string) => Promise<OpexConfirmationDto>
    /**
     * Revalida o acesso à ferramenta **imediatamente antes** de executar ou pedir confirmação:
     * no portal, relê a configuração do cliente e o papel do usuário (desligar no meio do turno vale
     * na hora). Ausente = confia no catálogo montado no início do turno (dono).
     */
    authorize?: (tool: OpexTool) => Promise<void>
    /**
     * Decide se a ferramenta pede confirmação (padrão: `needsConfirmation` com os ajustes). A conversa com
     * um agente rotineiro (OPE-160) usa o switch "confirmar ações irreversíveis" do agente e nunca confirma
     * as ferramentas internas (memória, skills).
     */
    shouldConfirm?: (tool: OpexTool) => boolean
}

export interface ToolRuntime {
    tools: ToolSet
    /** Confirmações pedidas neste turno, por chamada. */
    confirmations: Map<string, OpexConfirmationDto>
    durations: Map<string, number>
    /** Arquivos entregues por chamada (OPE-222): viram cartões na parte da ferramenta. */
    files: Map<string, AgentFileCardRef[]>
}

/**
 * Saída de uma ferramenta no chat: com o envelope `arquivo` (ferramenta `chatFiles`), devolve os cartões e o texto
 * para o modelo sem as URLs assinadas (o mesmo texto vai para o card, o NDJSON e o histórico); senão, a saída
 * compactada de sempre. Compartilhado pelo turno e pela ação confirmada.
 */
export function chatToolOutput(tool: Pick<OpexTool, "chatFiles">, output: unknown): { output: unknown; files: AgentFileCardRef[] } {
    // O texto com arquivo já vem cortado no teto (JSON primeiro, instrução depois): não passa pelo `compactToolOutput`,
    // que trocaria o texto inteiro por um objeto cortado e descartaria a instrução do fim.
    const chat = tool.chatFiles ? chatFileResult(output, MAX_TOOL_OUTPUT_CHARS) : null
    return chat ? { output: chat.modelOutput, files: chat.cards } : { output: compactToolOutput(output), files: [] }
}

/**
 * Converte as ferramentas do registro em ferramentas da AI SDK (execução no servidor do app).
 * `confirmationOverrides`: ajuste por ferramenta (dono); vazio = só as destrutivas pedem confirmação.
 */
export function buildToolRuntime(list: readonly OpexTool[], context: OpexToolContext, confirmationOverrides: Readonly<Record<string, boolean>>, hooks: ToolRuntimeHooks): ToolRuntime {
    const confirmations = new Map<string, OpexConfirmationDto>()
    const durations = new Map<string, number>()
    const files = new Map<string, AgentFileCardRef[]>()
    const tools: ToolSet = {}
    for (const def of list) {
        tools[def.name] = dynamicTool({
            description: def.description,
            inputSchema: def.modelInputSchema ?? def.input,
            execute: async (input: unknown, options) => {
                const startedAt = Date.now()
                try {
                    await hooks.authorize?.(def)
                    if (hooks.shouldConfirm ? hooks.shouldConfirm(def) : needsConfirmation(def, confirmationOverrides)) {
                        const confirmation = await hooks.requestConfirmation(def, input, options.toolCallId)
                        confirmations.set(options.toolCallId, confirmation)
                        return {
                            status: "confirmation_required",
                            actionId: confirmation.actionId,
                            summary: confirmation.summary,
                            instruction: "A ação NÃO foi executada: aguarda o usuário clicar em Confirmar ou Cancelar no chat. Diga em uma frase o que será feito e encerre a resposta.",
                        }
                    }
                    const output = await def.execute(def.input.parse(input), { ...context, signal: options.abortSignal ?? context.signal })
                    const result = chatToolOutput(def, output)
                    if (result.files.length) files.set(options.toolCallId, result.files)
                    return result.output
                } catch (error) {
                    const message = toolErrorMessage(error)
                    log.info({ tool: def.name, sessionId: context.sessionId, err: message }, "[opex] ferramenta falhou")
                    throw new Error(message)
                } finally {
                    durations.set(options.toolCallId, Date.now() - startedAt)
                }
            },
        })
    }
    return { tools, confirmations, durations, files }
}
