/**
 * Inteligência Artificial: `ai_feature_settings` (configuração de cada agente/feature que usa IA, validada pelo schema
 * Zod da feature) vem da biblioteca desde a OPE-230 (`@nandobfer/integracoes`, core de agentes do `/ia`): mesma
 * coleção, mesmo formato e mesmo modelo Mongoose usados por `loadAgentSettings`/`persistAgentSettings`.
 *
 * O `ai_usage_logs` (uma linha por geração) também é da central: `AiUsageLog` vem de
 * `@nandobfer/integracoes/modules/integrations/ia/models/AiUsageLog`.
 */
export { AiFeatureSetting, type IAiFeatureSetting } from "@nandobfer/integracoes/modules/integrations/ia/models/AiFeatureSetting"
