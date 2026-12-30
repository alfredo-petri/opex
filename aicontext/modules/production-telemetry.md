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
