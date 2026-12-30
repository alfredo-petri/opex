# Telemetria detalhada de produção (OPE-294)

O servidor de uma aplicação **em produção** envia ao Opex os agregados do uso, com o commit que está rodando. O Opex só aceita dados de
uma versão com **deploy comprovado**, soma por hora e versão, mostra em Observabilidade › projeto › **Telemetria** e usa nas análises de
Produção do Agente Prognóstico (ver `prognostic-agent.md`, "Dados detalhados de produção").

É o par de produção da telemetria de teste (`epic-test-telemetry.md`): mesmo formato de lote, com credencial, coleções, rota e variáveis
próprias. Um token de teste nunca vale aqui, nem o contrário. Vale para qualquer projeto da Observabilidade, menos o próprio Opex
(ele mede a recepção, e enviar para si mesmo faria um ciclo). O primeiro consumidor é o Dndicas (DND-208).

## Contrato `opex.production-telemetry` v1

Fonte no código: `src/features/production-telemetry/contract.ts`. Exemplos para os testes das duas pontas em
`__tests__/fixtures/production-telemetry/v1/`: `valid.json`, `invalid.json` (com os erros esperados), `empty.json` e `responses.json`
(respostas e o que o emissor faz em cada uma).

`POST /api/v1/production-telemetry/batches`, com `Content-Type: application/json` e `Authorization: Bearer <token>`.

| Variável | Conteúdo |
|---|---|
| `OPEX_PRODUCTION_TELEMETRY_URL` | Endereço completo da rota |
| `OPEX_PRODUCTION_TELEMETRY_TOKEN` | `mt_prd_<id>.<segredo>` |
| `OPEX_PRODUCTION_TELEMETRY_VERSION` | `1` |

Sem as três, a aplicação não envia nada. Só o servidor dela as lê: nunca em `NEXT_PUBLIC_*`, `build.args`, resposta ou log. Os nomes são
reservados na tela de variáveis do ambiente de teste.

### Diferenças para o lote de teste

Todo o resto (tipos, unidades, faixas, limites, janelas e idempotência) está em `epic-test-telemetry.md`, "Lote" e "Limites e janelas";
onde lá se lê "por publicação", aqui é por versão, e o limite de 240 lotes por hora é do projeto.

1. `schema` é `opex.production-telemetry`.
2. `release: { "commit": "<40 caracteres>" }`, obrigatório. O commit é gravado na imagem durante o build e lido pelo **servidor** da
   aplicação. Nunca vem do navegador.
3. `dimensions[].values`, opcional: `[{ "id": "classic", "label": "Clássico", "side": true }]`, até 20. Só valores com `side: true` formam
   pares na comparação. Os demais (`mixed`, `none`, `idle`) aparecem separados. Havendo `values`, um valor medido que não está na lista é
   aceito e não forma par. Sem o campo, todo valor medido de uma dimensão `comparable` é um lado. A primeira definição de cada valor vale
   durante a versão inteira.

**Página antiga**: medições de uma página aberta em outra versão não entram no lote. Elas contam em `collection.discarded.expired`.

### Respostas

Sucesso igual ao de teste (`accepted` ou `duplicate`), só depois de gravar.

| HTTP | Código | O que o emissor faz |
|---|---|---|
| 401 | `UNAUTHENTICATED` | Para de enviar: credencial inválida, revogada ou de teste |
| 403 | `SERVER_ONLY` | Para: a chamada saiu do navegador |
| 409 | `RELEASE_PENDING` | Reenvia: o deploy deste commit ainda não foi comprovado |
| 409 | `BATCH_CONFLICT` | Descarta e conta a perda: mesmo `batch` com outro conteúdo ou commit |
| 410 | `RELEASE_ENDED` | Descarta **o lote** e conta a perda: a janela está fora do período em que a versão esteve no ar. Continua enviando os seguintes |
| 400, 413, 415, 422 | Os mesmos de teste | Descarta e conta a perda |
| 429 | `RATE_LIMITED` | Reenvia após `Retry-After` |
| 5xx | `STORAGE_UNAVAILABLE` no 503 | Reenvia o mesmo lote |

Reenvio com as esperas de 5, 15, 60 e 300 segundos e a fila de até 60 lotes ou 5 MB do contrato de teste.

Mudança incompatível cria a versão 2, e a 1 continua aceita durante a transição.

## Configurar um projeto

1. **Prova do deploy**, em Editar projeto. Vale uma destas origens, ou as duas:
   - **Ambiente do Opex**: cada deploy com sucesso é uma entrada no ar.
   - **GitHub Actions**: repositório, workflow, job e branch. Vale o job escolhido terminado com sucesso numa execução do próprio
     repositório, na branch escolhida. Pull request e fork não valem. Só o job conta: a falha de outro job da mesma execução não desfaz o
     deploy, e o job que falha não prova nada. Reexecutar um deploy antigo é uma volta a ele.
2. **Credencial**, em Observabilidade › projeto › Telemetria › **Gerar credencial**. As três variáveis aparecem **uma única vez**.
3. Coloque as variáveis no servidor da aplicação e publique uma versão que envie telemetria com o commit dela.
4. Confira a situação na mesma aba: "Aguardando dados" vira "Recebendo" no primeiro lote.

Gerar fica bloqueado, com o motivo na tela: no projeto Opex, em projeto arquivado, na **prévia** (ela usa o banco da produção) e sem
endereço público (`APP_URL`).

## Credencial (`server/credential.ts`)

- O banco guarda só o hash. O valor sai na resposta que a gerou (`Cache-Control: no-store`), fora de log, auditoria, evento e cache.
- **Não vence**: um vencimento esquecido pararia a coleta no meio do uso.
- **Trocar** mantém a anterior por 24 horas. Trocar de novo antes disso encerra a mais antiga na hora.
- **Revogar** vale na hora para as duas. Um lote já conferido perde a gravação, porque a revisão das horas muda. O que já chegou fica.
- **Arquivar** o projeto revoga. Restaurar não a devolve: gere outra.
- **Na prévia**, com credencial em uso, não dá para revogar, arquivar o projeto nem trocar o ambiente ou o workflow de deploy: o banco é o
  da produção, e a coleta real pararia.
- Gerar, trocar e revogar levam a `revision` que a pessoa viu; se outra janela mudou antes, a resposta é 409. As três são auditadas.

## Versões no ar (`server/releases.ts`)

O commit do lote é só uma alegação. A versão vem de `observability_releases`, a mesma da Observabilidade.

- Commit desconhecido: procura o deploy no GitHub no máximo uma vez por minuto por projeto. Sem prova, `RELEASE_PENDING`.
- A janela precisa caber num período em que a versão esteve no ar, com **15 minutos de folga** nas duas pontas: a nova responde antes de o
  deploy terminar, e a antiga ainda envia o que mediu.
- Fora do período: por até 30 minutos a versão pode ter voltado num rollback ainda sem prova (`RELEASE_PENDING`); depois, `RELEASE_ENDED`.
- **A recepção não consulta o GitHub a cada lote** de uma versão conhecida: uma queda dele viraria perda de dados. Por isso um lote pode
  entrar antes de o deploy seguinte ser descoberto. Quem corrige é a leitura.
- **A prova vale enquanto a fonte vale.** Trocar ou retirar o ambiente ou o workflow encerra, naquele instante, o que a fonte comprovava
  (`proofCuts`). Os períodos anteriores ficam. Daí em diante só conta a versão que a fonte nova, ou a que ficou, disser que estava no ar.
  Sem nenhuma, os lotes seguintes não entram. Cada início guarda a fonte que o comprovou (`proofs`), então uma leitura que termina depois da
  retirada não reabre nada. Toda leitura de versões passa por `loadReleases` (`observability/server/releases.ts`), que tira os inícios sem
  prova e encerra os períodos no corte: vale também para o histórico da Observabilidade e para a exposição das entregas no Prognóstico.
- A leitura do GitHub percorre todas as páginas, incluindo execuções criadas até 31 dias antes, que podem ter sido reexecutadas. Cada
  leitura confere até 40 execuções novas e 50 páginas. O que não couber continua de onde parou (`deploysScan`); `deploysReadAt` só avança
  quando a varredura termina, e a análise avisa enquanto houver parte pendente. Duas leituras ao
  mesmo tempo não se desfazem (`deploysRevision`): a que termina depois perde o avanço, e uma falha só muda o diagnóstico.

## Leitura (`server/read.ts`)

- **Só somam os lotes de quando a versão esteve comprovadamente no ar.** Se um deploy descoberto depois encurta o período, os lotes fora dele
  saem, e a hora é refeita com os lotes guardados.
- Passados os 7 dias dos lotes, uma hora cortada não pode ser refeita: ela fica de fora e aparece como lacuna. Nunca entra a hora inteira.
- Versões e lotes aceitos saem dos **recibos gravados com as medições**. Uma falha ao atualizar contadores não esconde dados.
- Cobertura é a parte do **tempo no ar** com coleta, contada desde que a credencial existe.
  Só os últimos 11 minutos antes da leitura têm folga, porque o envio pode estar a caminho. No passado, minuto sem coleta é falta.
- Comparação, percentis e perdas seguem `epic-test-telemetry.md`, "Leitura e comparação". Os limites das faixas fazem parte da
  identidade da comparação: a mesma medida com faixas diferentes forma pares separados, e a tela e o relatório avisam.
- **Versões nunca se somam**, nem etapas aninhadas.

## Retenção e coleções (`src/lib/db/models/ProductionTelemetry.ts`)

| Coleção | Conteúdo | Retenção |
|---|---|---|
| `production_telemetry_sources` | Um por projeto: hash da credencial, revisão, recusas e limite por hora | Sem expiração |
| `production_telemetry_releases` | Catálogo de operações e dimensões da versão, repetidos e recusas | 90 dias depois do último lote |
| `production_telemetry_hours` | Somas por projeto, versão e hora, com os recibos dos lotes | 90 dias |
| `production_telemetry_batches` | Medições de cada lote: reconhecem o reenvio e refazem uma hora cortada | 7 dias |

Os fatos e o resumo usados numa análise ficam copiados nela.

## Tela

Aba **Telemetria** do projeto (`?aba=telemetria&versao=<id>`), sem os filtros da página: a leitura é por versão.

| Situação (`status.ts`) | Quando | O que fazer |
|---|---|---|
| Não configurada | Sem credencial | Gerar |
| Aguardando dados | Nenhum lote ainda | Colocar as variáveis e publicar |
| Recebendo | Último lote há menos de 11 minutos, sem perdas | Nada |
| Dados parciais | Perda ou menos de 90% de cobertura em 24 horas | Ver as perdas |
| Sem receber | Mais de 11 minutos sem lote | Conferir a aplicação e as variáveis |
| Lotes recusados | A última chegada foi recusada | Corrigir o envio; o motivo e o campo aparecem |
| Versão não comprovada | Chegam lotes de um commit sem deploy conhecido | Durante um deploy, esperar; depois, conferir workflow e job |

Por versão, nos últimos 30 dias: operações com contagem, faixas, p50 e p95, tempo acumulado por lado, comparações com as duas amostras e o
que falta para comparar.

| Rota (só o dono) | Uso |
|---|---|
| `GET /api/observability/projects/[id]/telemetry` | Situação |
| `POST` e `DELETE` na mesma rota | Gerar ou trocar, e revogar (`{ revision }`) |
| `GET /api/observability/projects/[id]/telemetry/[releaseId]` | O que a versão mediu |
| `GET /api/observability/sources/deploys` | Workflows, branches e jobs para escolher |

Tempo real: `observability-updated` com `part: "telemetry"`, no máximo uma vez por minuto na chegada de lotes.

## Recuperação de falhas

| Falha | O que acontece |
|---|---|
| Banco fora do ar | 503; o emissor reenvia o mesmo lote, que não é somado duas vezes |
| Queda entre reservar o lote e somar a hora | O reenvio completa a gravação |
| Falha só nos contadores | O lote continua aceito e visível |
| GitHub fora do ar | Versões conhecidas continuam recebendo. A análise segue e diz até quando os deploys foram conferidos |
| Credencial vazada | Revogar (corta na hora), gerar outra e atualizar o servidor |

## Medição da recepção

A rota de recepção é medida como qualquer chamada HTTP, sem operação própria no catálogo, que não tem folga de séries no Prometheus.
`opex_production_telemetry_batches_total` conta os resultados. Nada do conteúdo recebido vai para log, erro ou métrica.

## Ativação (depois do deploy desta versão)

1. Em Editar projeto do Dndicas, escolher repositório `nandobfer/dndicas`, workflow `ci-cd.yml`, job **Deploy production** e branch `main`.
2. Na aba Telemetria, gerar a credencial e copiar as variáveis para o servidor de produção.
3. Publicar a versão com o emissor (DND-208).
4. Conferir "Recebendo", a versão no ar e a cobertura. Com 30 medições de cada motor nas mesmas condições, aparecem as comparações.
5. Numa análise de Produção de um épico do projeto, conferir a etapa **Dados** antes de iniciar.

Para desativar, revogue a credencial. Nenhuma outra parte da Observabilidade depende destes dados.

## Testes

`__tests__/features/production-telemetry/`: `contract`, `ingest` (rota real), `releases` (prova dos deploys), `read` (vigência e horas
refeitas), `compare` e `screen`. No Prognóstico, `production-detail` (do lote ao relatório nos dois motores) e `production-detail-screen`.
