# Telemetria dos ambientes de teste (OPE-293)

Uma aplicação publicada num **ambiente de teste de épico** (ver `epics.md`, "Sincronização e ambiente de teste") envia, pelo
servidor dela, os agregados do uso direto para o Opex. Cada publicação é isolada das outras, inclusive das do mesmo projeto em
outro épico, e pode ser analisada pelo Agente Prognóstico (ver `prognostic-agent.md`, "Análise de uma publicação de teste").

Não depende de séries novas no Prometheus nem de acesso do Opex ao banco da aplicação. Vale para qualquer projeto com ambiente
de teste publicado pelo Opex; o primeiro consumidor é o Dndicas (DND-207).

A produção tem um par próprio, com outra credencial e outras coleções, sobre o mesmo núcleo de recepção e leitura: `production-telemetry.md`.

## Contrato `opex.test-telemetry` v1

Fonte no código: `src/features/epics/telemetry/contract.ts`. Exemplos prontos para os testes das duas pontas:
`__tests__/fixtures/test-telemetry/v1/` (`valid.json`, `invalid.json` com os erros esperados e `empty.json`).

### Rota e configuração

`POST /api/v1/test-telemetry/batches`, com `Content-Type: application/json` e `Authorization: Bearer <token>`.

O servidor da aplicação recebe a configuração pelo `.env` do ambiente:

| Variável | Conteúdo |
|---|---|
| `OPEX_TELEMETRY_URL` | Endereço completo da rota |
| `OPEX_TELEMETRY_TOKEN` | `mt_pub_<publicação>.<segredo>` |
| `OPEX_TELEMETRY_VERSION` | `1` |

- Sem essas variáveis, a aplicação não envia nada.
- Elas nunca vão para `NEXT_PUBLIC_*`, `build.args`, resposta ou log. Só o servidor da aplicação as lê.
- Projeto, épico, commit e entregas vêm do vínculo gravado no Opex. O corpo não os declara, e campo desconhecido é recusado.
- Requisição com `Origin` ou `Sec-Fetch-Site` é recusada: o envio é só entre servidores.
- A credencial vence em 60 dias. Atualizar o ambiente gera outra e encerra a anterior.

### Lote

```json
{
  "schema": "opex.test-telemetry",
  "version": 1,
  "batch": "0b8f6c1e-4a53-4f0e-9d0a-5b1f6f1f2a10",
  "emitter": "5d0c2f7a-93b1-4c55-8a6e-0e6b7a1f9c33",
  "sequence": 42,
  "window": { "from": "2026-12-29T18:04:00.000Z", "to": "2026-12-29T18:05:00.000Z" },
  "collection": { "received": 130, "discarded": { "invalid": 2, "limit": 0, "expired": 0, "transport": 0 }, "sampling": 1 },
  "dimensions": [
    { "id": "engine", "label": "Motor", "comparable": true },
    { "id": "gesture", "label": "Gesto", "comparable": false },
    { "id": "complexity", "label": "Complexidade", "comparable": false }
  ],
  "operations": [
    { "id": "campaigns.table.compose", "feature": "campaigns", "label": "Composição da mesa", "parent": null },
    { "id": "campaigns.table.compose.light", "feature": "campaigns", "label": "Luz e sombras", "parent": "campaigns.table.compose" }
  ],
  "measurements": [
    {
      "operation": "campaigns.table.compose.light", "metric": "duration", "kind": "distribution", "unit": "ms",
      "dimensions": { "engine": "rust", "gesture": "pan", "complexity": "high" },
      "count": 120, "sum": 840, "min": 2, "max": 31,
      "limits": [4, 8, 16, 33], "buckets": [30, 60, 25, 5, 0],
      "outcomes": { "ok": 120, "error": 0, "cancelled": 0 }
    },
    {
      "operation": "campaigns.table.compose", "metric": "pauses", "kind": "total", "unit": "count",
      "dimensions": { "engine": "rust", "gesture": "pan", "complexity": "high" }, "total": 3
    },
    {
      "operation": "campaigns.table.compose", "metric": "reused_area", "kind": "ratio", "unit": "ratio",
      "dimensions": { "engine": "rust", "gesture": "pan", "complexity": "high" },
      "numerator": 720000, "denominator": 1000000
    }
  ]
}
```

| Tipo | Unidades | Como se combina |
|---|---|---|
| `distribution` | `ms`, `bytes`, `count` | Soma contagem, total e faixas; guarda o menor e o maior |
| `total` | `count`, `ms`, `bytes` | Soma |
| `ratio` | `ratio` | Soma numeradores e denominadores antes de dividir |

- Cada faixa inclui o próprio limite (`valor <= limite`). `buckets` tem um item a mais que `limits` (acima do último limite), não
  é cumulativo e soma `count`. `count` é ao menos 1: sem medição, a série não vai no lote.
- Percentis prontos não são aceitos. Faixas com limites diferentes não se combinam.
- `outcomes` é opcional nas distribuições; quando vai, soma `count`.
- `parent` indica operação aninhada e precisa estar na lista do mesmo lote. O Opex nunca soma operações entre si.
- `comparable` marca a dimensão que separa os lados de uma comparação. Nenhuma dimensão é obrigatória nem específica do jogo.
- `operations` e `dimensions` trazem ao menos o que `measurements` usa. A mesma série não se repete no lote.
- `collection` conta medições individuais do intervalo do lote: `received` é o que o servidor da aplicação recebeu, e
  `discarded`, o que não entrou em `measurements` (`invalid`, `limit`, `expired`) ou se perdeu com lotes que não chegaram
  (`transport`). `sampling` é a fração medida, maior que 0 e até 1.

### Limites e janelas

| Item | Limite |
|---|---|
| Corpo | 256 KB, sem compactação |
| Medições por lote | 200 |
| Séries por publicação e hora | 500 |
| Operações por publicação | 200 |
| Dimensões | 6 por medição, 8 por publicação |
| Valores por dimensão | 20 por publicação |
| Identificadores | Minúsculas, números, `_` e `-`, até 40 caracteres; operações aceitam ponto, até 80 |
| Rótulos | 60 caracteres, uma linha |
| Faixas | 24 limites crescentes |
| Lotes | 240 por hora e publicação, somando os processos, com os reenvios |

- A janela tem até 5 minutos e não atravessa a hora cheia em UTC (pode terminar nela).
- Ela não pode começar antes da publicação, ter mais de 24 horas nem passar de 60 segundos no futuro.
- Enquanto a aplicação estiver no ar, ela envia pelo menos a cada 5 minutos, mesmo com `measurements: []`. É isso que separa
  "ninguém usou" de "não houve coleta". As janelas de um processo são contínuas.
- Nenhum texto livre, nome de pessoa, endereço ou identificador de usuário: só os nomes fixos do produto.

### Idempotência

- `batch` (UUID) identifica o lote. O reenvio usa o mesmo identificador, a mesma janela e o mesmo conteúdo.
- Mesmo identificador e conteúdo: `200` com `status: "duplicate"`, sem somar. Conteúdo diferente: `409 BATCH_CONFLICT`.
- `emitter` (UUID) identifica o processo e muda ao reiniciar. `sequence` começa em 1 e cresce de um em um. Um salto que não se
  completa em 10 minutos conta como lote perdido.

### Respostas

Sucesso, só depois de gravar:

```json
{ "success": true, "data": { "status": "accepted", "batch": "0b8f6c1e-4a53-4f0e-9d0a-5b1f6f1f2a10", "receivedAt": "2026-12-29T18:05:02.120Z" } }
```

| HTTP | Código | O que o emissor faz |
|---|---|---|
| 400 | `INVALID_JSON` | Descarta e conta a perda |
| 401 | `UNAUTHENTICATED` | Para de enviar: credencial inválida, vencida ou revogada |
| 403 | `SERVER_ONLY` | Para: a chamada saiu do navegador |
| 409 | `PUBLICATION_PENDING` | Reenvia: a versão ainda não passou no teste de saúde |
| 409 | `BATCH_CONFLICT` | Descarta e conta a perda |
| 410 | `PUBLICATION_ENDED` | Para: a versão foi substituída ou encerrada |
| 413 / 415 | `PAYLOAD_TOO_LARGE` / `UNSUPPORTED_MEDIA_TYPE` | Descarta e conta a perda |
| 422 | `UNSUPPORTED_VERSION`, `INVALID_BATCH`, `WINDOW_INVALID`, `CARDINALITY_EXCEEDED` | Descarta e conta a perda |
| 429 | `RATE_LIMITED` | Reenvia após `Retry-After` |
| 500 / 503 | `STORAGE_UNAVAILABLE` no 503 | Reenvia o mesmo lote |

Os erros seguem o formato `{ success, error, code, details }`. Em validação, `details` traz até 10 itens `{ path, message }`,
nunca o valor recebido.

### Política de reenvio

- Reenviar só em falha de rede, `409 PUBLICATION_PENDING`, `429` e `5xx`.
- Esperas de 5, 15, 60 e 300 segundos, com variação aleatória, respeitando `Retry-After`.
- Fila em memória de até 60 lotes ou 5 MB. O que sair dela entra em `discarded.transport` do próximo lote.
- Ao receber o sinal de encerramento, enviar a fila: depois da troca de versão, o lote antigo é recusado.
- O envio nunca bloqueia a aplicação.

### Lote inválido

Partindo do exemplo válido, esta medição gera `422 INVALID_BATCH`:

```json
{
  "operation": "campaigns.table.compose.light", "metric": "duration", "kind": "distribution", "unit": "ms",
  "dimensions": { "engine": "rust", "user": "Maria Silva" },
  "count": 120, "sum": 840, "p95": 18, "limits": [4, 8], "buckets": [30, 60]
}
```

São quatro erros: dimensão não declarada e com texto livre (`dimensions.user`), percentil pronto (`p95`), faixa final ausente
(`buckets`) e soma das faixas diferente de `count` (`count`). Os campos `min` e `max` também são obrigatórios numa distribuição.

Mudança incompatível cria a versão 2, e a 1 continua aceita durante a transição.

## Publicações e credencial (`server/credential.ts`)

- Cada tentativa de publicar com a coleta ligada cria um registro em `epic_test_publications`, com projeto, épico, commit,
  entregas e só o **hash** da credencial. O valor sai uma vez, para o `.env` do ambiente, pela entrada padrão do SSH.
- O `publicationId` do ambiente vale para todos os repositórios publicados juntos. Quem identifica a publicação de um repositório
  aqui é o `_id` desse registro, um por tentativa.
- A credencial só vale enquanto `EpicEnvironment.published.telemetry` apontar para o registro. A gravação que põe a versão no ar é a
  mesma que troca a credencial: uma publicação que falha nunca desvia os dados da versão que continua no ar.
- **Toda mudança que tira a versão do ar ou para a coleta passa por `changeAir`** (troca, queda, encerramento e "Parar de receber"): reserva
  o ambiente (`telemetryHold`), invalida os lotes já conferidos e só então grava, exigindo a reserva no filtro. Depois da mudança gravada,
  nenhum lote da versão anterior entra, mesmo que o processo pare ali. Lote que chega durante a reserva recebe 503 e é reenviado; reserva
  abandonada vence em 15 s. A revogação vale por `published.telemetryRevokedAt`, na mesma gravação.
- `publicationState` decide: no ar (aceita), revogada, em publicação (`PUBLICATION_PENDING`) ou fora (`PUBLICATION_ENDED`). `settlePublications` só
  leva esse estado para os registros (início, fim, revogação e expiração) e pode rodar de novo a qualquer momento. Os horários vêm da própria troca
  (`published.liveAt` e `airChangedAt`, na gravação que põe a versão no ar ou a tira): a rotina de retomada, a publicação seguinte e o
  encerramento refazem o que uma queda deixou sem marcar, sem depender de um lote novo.
- **A credencial fica fora do build local**: antes dele, o `.env` completo sai da pasta para o diretório de estado (`env-<tentativa>`, só
  leitura do dono), e o build vê um `.env` sem as variáveis da telemetria. Para um Compose que as exige (`${OPEX_TELEMETRY_TOKEN:?}`), o
  comando de build leva valores de enfeite no próprio ambiente (`BUILD_PLACEHOLDERS`). O completo só volta para subir o serviço, e as cópias são
  apagadas no fim. Um `COPY . .` não leva a credencial para a imagem. Build cujo contexto alcança o diretório de estado é recusado. Na
  publicação pelo GitHub a imagem é feita lá, a partir do commit.
- Retomada antes do build: tentativa e credencial novas. Depois do build: mantém a que já foi para a imagem ou para o container.
- Encerrar o ambiente corta a recepção antes de derrubar os containers, mesmo que a parada no servidor falhe.
- **Endereço de envio**: `APP_URL` ou `NEXT_PUBLIC_APP_URL`, desde que não seja `localhost`. Sem ele, a opção aparece bloqueada com o motivo.

## Recepção (`server/ingest.ts`)

Confere origem, credencial, publicação, limite por hora, tamanho, versão, esquema e janela antes de gravar. Chamada sem credencial
válida não grava nada. A rota não aceita token de sistema, nem o de escopo `api:v1:*`.

- `epic_test_telemetry_hours` guarda um documento por publicação e hora. A soma e o registro do lote entram na **mesma gravação**,
  condicionada à revisão do documento: dois envios simultâneos não perdem nem repetem medição, sem transação.
- `epic_test_telemetry_batches` reserva o identificador do lote na publicação inteira (índice único), com as medições dele. O mesmo
  identificador em duas horas ao mesmo tempo não entra duas vezes. O lote só conta quando está registrado na hora.
- A vigência é conferida de novo depois de ler a revisão, e revogar, substituir ou encerrar muda a revisão das horas **antes** de gravar
  (`changeAir`). Um lote que ficou no meio do caminho perde a gravação e é recusado.
- Erro do banco responde 503, e o emissor reenvia o mesmo lote.
- Os contadores de lotes aceitos, repetidos e recusados ficam na publicação. A última recusa guarda código, caminho e mensagem,
  nunca o valor recebido.

**Retenção**: 60 dias. Os resumos e os lotes vencem por hora; a publicação, 60 dias depois de sair do ar. Os fatos citados numa análise ficam
copiados nela.

## Tela

A revisão da publicação tem **Receber telemetria desta versão**, desligada na primeira vez e lembrada depois. Ela avisa quando o Compose
não entrega as variáveis a nenhum serviço. Se a credencial for parar em `build.args`, `NEXT_PUBLIC_*` ou no contexto do build, a coleta é bloqueada e a tentativa
de publicar com ela falha antes do build. O bloco **Telemetria** do Ambiente de teste mostra a situação (`status.ts`):

| Situação | Quando |
|---|---|
| Coleta desligada | A versão foi publicada sem telemetria ou alguém parou de receber |
| Aguardando dados | No ar há até 11 minutos, sem nenhum lote |
| Recebendo | Último lote há menos de 11 minutos, sem perdas |
| Dados parciais | Houve perda ou menos de 90% das últimas 24 horas tiveram coleta |
| Sem receber | Mais de 11 minutos sem lote (sem nenhum, conta de quando entrou no ar), credencial vencida ou versão fora do ar |
| Lotes recusados | A última chegada foi recusada, com o motivo |

**Parar de receber** revoga a credencial na hora, sem derrubar o ambiente, e é auditado. Para voltar, atualize o ambiente. A próxima
publicação nasce desligada, a menos que outra já tenha começado: a escolha feita nela continua.

`epic-telemetry-updated` (`{ epicId, environmentId }`, `private-app`) avisa quando a situação muda e, sem mudança, no máximo uma vez por
minuto.

| Rota (só o dono) | Uso |
|---|---|
| `GET /api/epics/[id]/branches/[projectId]/environment/telemetry` | Situação da versão no ar |
| `DELETE` na mesma rota | Para de receber (`publicationId` que a pessoa viu) |
| `GET /api/epics/[id]/test-publications` | Publicações que entraram no ar, inclusive as encerradas: 50 por página, da mais nova para a mais antiga, com `next` (cursor de data e id) para pedir a seguinte em `after` (a lista do seletor é virtualizada acima de 50); `q` busca em todas por projeto, commit, branch ou entrega |

No Agente Opex, `get_epic_test_telemetry` só lê. `publish_epic_environment` aceita `telemetry` (projetos que recebem) e, sem ele, segue a
última escolha.

## Leitura e comparação

- `server/read.ts` lê **uma** publicação já resolvida pelo servidor. Quem lê não escolhe projeto, ambiente nem outra publicação.
- **Período**: só entram os lotes com a janela inteira nele. A hora que ele corta é somada de novo, lote a lote, e os lotes que cruzam uma
  borda ficam de fora e aparecem como lacuna antes do disparo. Vale também quando ele começa na entrada no ar ou termina no encerramento: o
  que a versão mediu antes de passar no teste de saúde não entra na análise. Os lotes de antes só dizem até onde a
  sequência já tinha chegado: o que se perdeu na preparação não conta como perda do período. Se o salto atravessa o começo do período (o
  lote anterior terminou antes dele e o que fecha o salto começou depois), nenhum dos que faltam entra em
  "lotes perdidos" (`missingBatches`): viram uma lacuna à parte (`unplacedBatches`). O contrato pede janelas contínuas, mas a recepção
  aceita o emissor que retoma depois de uma pausa, e os lotes recebidos não distinguem os dois casos. A lacuna só acrescenta, como
  condição ("se a coleta não parou, pelo menos N eram dele"), o mínimo que seria do período (`unplacedWithin`), pelo limite de 5 minutos
  e da hora cheia. Se os lotes que faltam não bastam para cobrir o salto, a coleta parou nele e não há mínimo.
- **Perdas** somam o que a aplicação descartou e os lotes que faltam na sequência. **Cobertura** é a parte do tempo no ar coberta por janelas
  recebidas. A perda dos últimos lotes não deixa salto na sequência: aparece só como queda de cobertura.
- **Percentis** saem das faixas somadas: p50 a partir de 20 medições e p95 a partir de 100. Acima da última faixa, só se conhece o mínimo.
- **Comparação** (`compare.ts`): os valores de uma dimensão `comparable`, com operação, métrica, unidade, faixas e demais dimensões
  iguais e 30 medições **da própria série** em cada lado. Totais e razões não são comparados: o contrato não diz quantas medições os
  sustentam, e a amostra de outra métrica não serve. Para comparar, a aplicação envia uma distribuição. Sem par válido, volta a lacuna com
  o motivo.

## Limites conhecidos

- As outras variáveis do ambiente continuam no `.env` da pasta durante o build. Projeto com `COPY . .` precisa de `.env` no `.dockerignore`
  para elas não entrarem na imagem.
- A prévia do Opex não publica ambientes de teste: o caminho completo só pode ser conferido com o Opex em produção.
- O aceite integrado depende de o Dndicas enviar os lotes (DND-207).

## Testes

`__tests__/features/epics/`: `test-telemetry-contract` (exemplos e limites), `-merge` (soma, percentis, comparação e perdas), `-ingest`
(rota real: reenvio, conflito, corrida, vigência durante o envio e falha do banco), `-publication` (credencial saindo do `.env`, troca de versão, falha, retomada, queda
depois da troca, revogação, busca e encerramento) e `-screen`. A análise é coberta por `test-origin*` em `__tests__/features/prognostic-agent/`.
