# Telemetria dos ambientes de teste (OPE-293)

Uma aplicação publicada num **ambiente de teste de épico** (ver `epics.md`, "Sincronização e ambiente de teste") envia, pelo
servidor dela, os agregados do uso direto para o Opex. Cada publicação é isolada das outras, inclusive das do mesmo projeto em
outro épico, e pode ser analisada pelo Agente Prognóstico (ver `prognostic-agent.md`, "Análise de uma publicação de teste").

Não depende de séries novas no Prometheus nem de acesso do Opex ao banco da aplicação. Vale para qualquer projeto com ambiente
de teste publicado pelo Opex; o primeiro consumidor é o Dndicas (DND-207).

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
