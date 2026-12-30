import { defineTelemetryCatalog } from "@nandobfer/integracoes/telemetria"

/**
 * Operações que o Opex mede. Módulo puro (servidor e navegador). Operação nova entra aqui: nomes fixos, sem ids e sem
 * nada digitado. Ver aicontext/modules/telemetry.md.
 */
export const TELEMETRY_CATALOG = defineTelemetryCatalog([
    { name: "tasks.list.open", feature: "tasks", side: "browser", label: "Abrir a lista de tarefas", description: "Da entrada na tela até a lista aparecer" },
    { name: "tasks.list.read", feature: "tasks", side: "server", label: "Ler as tarefas no servidor", description: "Consulta da lista na API" },
    { name: "tasks.list.filter", feature: "tasks", side: "browser", label: "Filtrar a lista de tarefas", description: "Da mudança do filtro até a lista atualizar", event: "task_filter_apply" },
    // Uma por tipo de consulta (`OBSERVABILITY_QUERIES`): custos muito diferentes não cabem num número só.
    { name: "observability.projects.read", feature: "observability", side: "server", label: "Consultar os projetos", description: "Situação das fontes, pelo painel ou por um agente" },
    { name: "observability.overview.read", feature: "observability", side: "server", label: "Consultar a visão geral", description: "Totais e versões, pelo painel ou por um agente" },
    { name: "observability.series.read", feature: "observability", side: "server", label: "Consultar a evolução", description: "Pontos no tempo, pelo painel ou por um agente" },
    { name: "observability.operations.read", feature: "observability", side: "server", label: "Consultar as operações", description: "Totais por operação, pelo painel ou por um agente" },
    { name: "observability.compare.read", feature: "observability", side: "server", label: "Consultar uma comparação", description: "Dois períodos ou versões, pelo painel ou por um agente" },
    { name: "observability.evidence.read", feature: "observability", side: "server", label: "Consultar as ocorrências", description: "Erros e lentidão, pelo painel ou por um agente" },
    { name: "observability.associations.read", feature: "observability", side: "server", label: "Consultar as associações", description: "Vínculos com tarefas, pelo painel ou por um agente" },
    { name: "observability.project.save", feature: "observability", side: "server", label: "Salvar um projeto", description: "Cadastro, edição, arquivamento e restauração, pela tela ou por um agente" },
    { name: "observability.project.check", feature: "observability", side: "server", label: "Conferir um projeto", description: "Leitura das fontes antes de salvar, pela tela ou por um agente" },
    { name: "observability.telemetry.ingest", feature: "observability", side: "server", label: "Receber telemetria de produção", description: "Cada lote com credencial válida, até gravar ou recusar; uma recusa não conta como erro" },
    { name: "observability.detail.open", feature: "observability", side: "browser", label: "Abrir o detalhe de uma operação", description: "Do clique na operação até o detalhe aparecer" },
    { name: "epics.health.open", feature: "epics", side: "browser", label: "Abrir o modo Saúde do grafo", description: "Da troca de modo até a saúde aparecer nos cartões", event: "epic_health_open" },
    { name: "epics.health.read", feature: "epics", side: "server", label: "Ler a saúde das entregas", description: "Consulta da saúde de um épico na API" },
    { name: "epics.integration.configure", feature: "epics", side: "server", label: "Configurar a branch de um épico", description: "Escolha, criação, troca ou remoção da branch de integração de um repositório" },
    { name: "epics.route.resolve", feature: "epics", side: "server", label: "Definir a branch de uma mesa", description: "Base e destino de uma entrega de épico ao abrir a mesa, com a conferência no GitHub" },
    { name: "epics.integration.confirm", feature: "epics", side: "server", label: "Conferir as entregas integradas", description: "Commits das entregas na branch do épico e no destino final" },
    { name: "epics.integration.first_merge", feature: "epics", side: "server", label: "Primeira entrega na branch do épico", description: "Contada uma vez por branch configurada; o tempo não se aplica" },
    { name: "epics.branches.compare", feature: "epics", side: "server", label: "Comparar as branches de um épico", description: "Diferenças entre a branch do épico e o destino final, nos dois sentidos" },
    { name: "epics.sync.run", feature: "epics", side: "server", label: "Sincronizar a branch de um épico", description: "Resultado de cada sincronização, contado uma vez quando ela termina (também pela rotina); PR aberto ainda não conta, e o tempo não se aplica" },
    { name: "epics.environment.publish", feature: "epics", side: "server", label: "Publicar o ambiente de teste de um épico", description: "Cada tentativa por repositório, do início da preparação até a resposta da versão nova" },
    { name: "epics.environment.stop", feature: "epics", side: "server", label: "Encerrar o ambiente de teste de um épico", description: "Containers, pasta, branch auxiliar e porta" },
    { name: "epics.promotion.compare", feature: "epics", side: "server", label: "Comparar a branch do épico com o destino", description: "Commits da branch do épico que o destino final ainda não tem" },
    { name: "epics.promotion.open", feature: "epics", side: "server", label: "Abrir o PR final do épico", description: "Abertura, reuso ou reabertura do PR consolidado de um repositório" },
    { name: "epics.promotion.merge", feature: "epics", side: "server", label: "Fazer o merge final do épico", description: "Da confirmação do dono até o GitHub responder, com a releitura do PR" },
    { name: "epics.promotion.confirm", feature: "epics", side: "server", label: "Comprovar a entrega final", description: "Conferência de cada tarefa no destino final depois do merge" },
    { name: "epics.promotion.cleanup", feature: "epics", side: "server", label: "Apagar a branch do épico", description: "Limpeza pedida pelo dono depois da entrega comprovada" },
    { name: "epics.models.save", feature: "epics", side: "server", label: "Salvar um modelo do épico", description: "Troca ou volta à herança do modelo de uma etapa, pela tela ou por um agente" },
    { name: "prognostic.findings.open", feature: "prognostic", side: "browser", label: "Abrir os achados de uma entrega", description: "Da abertura da aba Saúde até os achados aparecerem", event: "prognostic_findings_open" },
    { name: "prognostic.proposal.convert", feature: "prognostic", side: "server", label: "Criar a tarefa de uma proposta", description: "Tarefa e issue de cada proposta aprovada; a nova tentativa conta de novo" },
    { name: "prognostic.monitor.check", feature: "prognostic", side: "server", label: "Conferir um épico acompanhado", description: "Agenda, cobrança, orçamento e dados de um épico, sem IA" },
    { name: "prognostic.cycle.compare", feature: "prognostic", side: "server", label: "Comparar as correções", description: "Leitura do período depois de cada correção, sem IA" },
])

/** Nome de cada área do catálogo, quando o cadastro do projeto não tem um próprio. */
export const TELEMETRY_FEATURE_LABELS: Readonly<Record<string, string>> = { tasks: "Tarefas", observability: "Observabilidade", epics: "Épicos", prognostic: "Agente Prognóstico" }

export type OpexTelemetryOperation = (typeof TELEMETRY_CATALOG)["names"][number]

/** A visita à página e a carga dela dividem o mesmo sorteio da amostragem. */
export const telemetryPageScope = (pathname: string) => `page:${pathname}`
