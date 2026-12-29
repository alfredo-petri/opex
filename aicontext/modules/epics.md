# Módulo: Épicos, dependências, grafo e execução (OPE-272, OPE-273, OPE-274, OPE-278, OPE-279, OPE-289, OPE-290, OPE-291, OPE-292, OPE-293)

Um **épico** é uma tarefa principal que organiza outras. Ele tem coluna própria no quadro, progresso calculado pelas
tarefas filhas e dependências que **travam o início** até a entrega anterior ser comprovada. O Opex é a fonte de verdade;
o GitHub recebe a filiação (sub-issues) e os bloqueios (`blocked by`). Código em `src/features/epics/`.

## Regras

- **Tarefa principal (raiz)**: `DevTask.kind = "epic"`. Não é um tipo de tarefa (`TASK_TYPES` não muda). Ela **nunca** abre
  mesa, refinamento nem entra na fila (409 `EPIC_ROOT_NOT_EXECUTABLE`). A coluna e o arquivamento dela só mudam pelo próprio
  épico (409 `EPIC_ROOT_COLUMN`) e ela só é excluída sem filhas (409 `EPIC_HAS_CHILDREN`).
- **Filha**: `DevTask.epicId` (id da raiz) e `epicOrder`. Pertence a **um** épico, no máximo 100 por épico, e épico não fica
  dentro de épico. O vínculo **não depende da coluna**: mover a filha não a tira do épico, e estar na coluna não a vincula.
  Entrar vindo de outro épico é uma **transferência**, sempre confirmada: o pedido informa o épico de origem que a tela
  mostrou (`transferFrom`) e o servidor recusa se ele não for o atual (409 `EPIC_CHILD_OTHER_EPIC`).
- **Dependências** (`task_dependencies`, no máximo 50 por tarefa): a bloqueadora é uma tarefa (`task:<id>`) ou uma issue
  externa (`issue:<repo>#<n>`). Ciclos são recusados com o caminho; o vínculo filha → épico entra na conta. Excluir a
  bloqueadora não libera ninguém: a dependência passa a apontar para a issue dela ou fica como `deleted:<id>`.
- Filhas aguardam as dependências. Na avulsa, a entrega com rota isolada exige prova final desde antes do PR, salvo exceção auditada.
  A rota gravada na mesa prevalece sobre a configuração atual. As demais dependências da avulsa são informativas.
- **Épico ativo sempre tem coluna.** A coluna e o épico têm a mesma identidade (nome, cor e ícone): editar um lado atualiza o
  outro. A coluna de um épico não pode ser excluída pelo quadro (409 `COLUMN_OF_EPIC`).
  O diálogo de edição (`EpicEditDialog`) cabe na altura da janela: os campos rolam e o título e as ações ficam sempre visíveis.
  Tem as abas **Geral** (gravada no Salvar) e **Modelos por etapa** (ver a seção); trocar de aba não perde o rascunho da Geral.
- As gravações que conferem ciclo e filiação passam pela trava `epic_locks`, no banco e com prazo, porque a prévia e a
  produção usam a mesma base (409 `EPIC_LOCKED`). Na troca de bloqueadoras, as novas entram antes de as antigas saírem: a
  tarefa nunca aparece livre no meio. Mudança de vínculo não altera o `updatedAt` da tarefa: ela não pode
  vencer uma edição real feita na issue (last-write-wins).

### Prova de entrega (`delivery-proof.ts`, puro)

Só um PR **mergeado na branch de destino** libera quem depende (entre filhas do mesmo épico com branch própria, ver "Branch de
integração"): a da central do projeto da bloqueadora
(`git.prTargetBranch`) ou, sem central, a branch padrão do repositório. Issue fechada e tarefa em Concluído são conclusões
administrativas e **não** liberam.

- O PR precisa ser o da mesa, fechar a issue (ligação do GitHub ou `Closes #N` no corpo) ou ter o código da tarefa no
  título. Semelhança de título não vale.
- `task_deliveries` guarda **fatos** (os PRs lidos); a prova é calculada na leitura, então trocar a branch de destino
  reavalia tudo. Merge já comprovado não se perde numa leitura parcial ou com erro.
- Bloqueadora que é **épico** libera quando ele está concluído e **todas** as filhas têm merge comprovado. A filha cancelada
  ou arquivada sem merge sai do progresso, mas aqui continua pendente até uma decisão auditada (exceção ou desvincular a filha).
- Pré-requisito cancelado, excluído ou sem PR possível (tarefa de plugin) só libera com **exceção**: por dependência, com
  motivo, auditada e **só pela interface do dono**. Agentes não criam exceções. A auditoria
  recebe a decisão **pedida** antes (se falhar, nada é aplicado: 503 `EPIC_AUDIT_FAILED`) e, depois, **aplicada** ou o motivo de
  não ter sido (dependência alterada no meio: 409). O registro "aplicada" é gravado junto com a exceção (`exceptionAudit`) e, se
  a entrega falhar, a rotina `epics-sync` o entrega sem repetir. Excluir tarefa espera a decisão em andamento.
- Editar as bloqueadoras entrega **antes** os registros pendentes das que saem: se a auditoria falhar, nada da edição é gravado.
- Os motivos exibidos estão em `DEPENDENCY_REASONS` (`constants.ts`). Dado ausente, antigo ou com erro mantém o bloqueio.

### Portão de início (`server/gate.ts`)

`assertTaskStartable(taskId)` recusa a raiz e a filha com dependência pendente (409 `TASK_BLOCKED`, com `blocks`). Lê
**somente o banco local**, porque roda dentro da trava de vagas da central. É chamado antes de a mesa existir, nos dois únicos
pontos que a criam (`startWorkbenchInCentral` e `openRefinementInCentral`), e na **reabertura** de mesa concluída (também
quando a que esperou vaga é liberada). A conferência e a gravação ocorrem sob a trava dos vínculos (`withStartableTask`);
na reabertura, essa gravação única já tira a mesa de "Concluída" e a põe em planejamento, e os efeitos na tarefa vêm depois.
`launchTurn` e retomada recusam só a raiz: a filha com mesa em andamento segue, e uma dependência nova apenas avisa. A filha
bloqueada ainda pode ser refinada pela página da tarefa.

### Branch de integração (OPE-289)

Na prévia compartilhada (`OPEX_PREVIEW=1`) ou sem a proteção de rollback do Compose de produção
(`deployment.md`), a simulação indica o bloqueio e desabilita a confirmação de criação ou ativação.
A gravação e a execução de mesas isoladas são recusadas. O observador ignora essas mesas e a fila
preserva as retomadas isoladas para o original. A seleção da fila e as conferências de prioridade
durante a abertura, o refinamento e a retomada só consideram esperas executáveis nesta instância.
A prévia nunca substitui a rota pela da central.

Cada conferência reserva as entregas antes de ler as pontas. Uma resposta atrasada perde a reserva; duas aberturas podem
usar a última conferência concluída se ambas confirmaram a mesma integração, commit e ponta. Uma consulta pendente,
inconclusiva ou negativa impede o início. Um 404 só comprova ausência se o repositório
continuar acessível. Perda de acesso preserva a prova anterior, conta como falha de consulta e impede um novo início dependente.
Durante a recarga das branches ou após erro, o cache não habilita o início. Na abertura direta pelo grafo ou pela mesa,
`expectedRoute` identifica épico, integração, repositório, modo, base e destinos; mudança exige nova confirmação.
Ao iniciar entregas selecionadas, `expectedRoutes` identifica as rotas por projeto. Sob a trava, uma divergência recusa
o lote inteiro antes do encaminhamento e a tela recarrega as branches para nova confirmação.
Cada encaminhamento da seleção guarda `expectedRoute`. Se a rota mudar enquanto o card espera vaga, a fila segura
só esse card (`route_changed`), inclusive na abertura pelo refinamento. Em **Iniciar disponíveis**, selecionar de novo
mostra a rota atual e, ao confirmar, atualiza o encaminhamento existente. Enquanto aguarda essa confirmação,
o card não reserva vaga no limite de mesas do épico; as demais entregas disponíveis podem avançar.
Desvincular a bloqueadora preserva a rota da mesa: se isolada, uma avulsa dependente ainda exige prova final ou exceção auditada.
Sem vínculo, a conferência usa o repositório, o PR individual e a branch de origem registrados em `evidence.routes`.
Excluir a mesa concluída mantém a exigência de prova final ou exceção auditada. Mesmo se a tarefa mudar de projeto,
a prova exige o repositório original e a branch de destino desse repositório em conjunto.
Se a gravação falhar no merge, a sincronização recupera a rota da mesa junto com o PR. A exclusão de uma mesa
isolada com PR, inclusive em lote ao excluir a central, exige preservar essa entrega antes de remover os registros.
Sem confirmação local completa do merge, o Opex consulta o GitHub. Se o PR ainda estiver aberto ou fechado sem
merge, a rota e o número continuam disponíveis para a sincronização. Falha de consulta ou gravação impede a exclusão.
Reconferir um repositório preserva os PRs dos demais, inclusive quando os números coincidem.
Reabrir, inclusive pela fila, exige preservar a entrega anterior antes de trocar a rota. Se a gravação falhar,
a mesa continua concluída com o PR e a rota originais. A fila retira só essa reabertura da espera e registra
um aviso com o pedido e o motivo; após corrigir o acesso, o dono pode pedir a reabertura de novo.
Busca a incorporação por ancestralidade ou PR consolidado no destino atual da central original (sem central, na branch padrão
registrada), inclusive depois da remoção da branch de origem. As provas de destinos anteriores ficam no histórico.
Cada envio do comando da prévia remota confere os PRs, inclusive ao reconectar um job sem confirmação. Acompanhar um
job já confirmado não envia o comando de início.

Por padrão, as filhas saem da base da central e os PRs vão para o destino dela (**Herdar da central**). Cada repositório do épico pode
ter uma **branch de integração**, que passa a ser a base das próximas mesas e o destino dos PRs delas. Regras puras em `integration/`,
servidor em `server/integration/`. Levar a branch do épico ao destino final e apagá-la são ações do dono em "Entrega final". Mantê-la
atualizada com o destino continua com ele, fora do Opex.

- **Configuração** (`epics.integrations[]`; ausente = herda, sem migração): Herdar da central, Usar branch existente ou Criar branch, a
  partir do **destino final** da central (o que só está na base não entra no épico), com o nome sugerido `epic/<código>-<título>`. Só em
  épico ativo. A troca não apaga nada: a anterior fica
  como `retired`. Os resultados das conferências ficam em `integrationChecks`, à parte da configuração.
- **Sempre com prévia**: rota nova, consequências, impedimentos e avisos. O modo de merge da central entra no token e é
  reconferido depois da consulta de compartilhamento, sob a mesma trava da edição da central; se mudou,
  é preciso confirmar outra vez. A reserva vincula a revisão da central à gravação condicional no épico.
  Se a trava expirar, quem editar a central primeiro cancela a reserva no próprio épico, impedindo a
  gravação atrasada. A central recusa como destino final uma integração ativa, em criação ou com mesa aberta.
  Branch já usada por outro épico (`shared`) ou protegida no
  GitHub (`protected`) pede aceite. São recusadas a branch padrão, a base e o destino da central, a branch de uma mesa e nomes fora de
  letras, números e `. _ / -` (o nome entra em comandos). A prévia tem um `token`
  com o que ela mostrou: se a configuração, a rota ou os avisos mudaram, a gravação é recusada (409 `EPIC_INTEGRATION_CHANGED`) e a tela
  mostra a prévia nova.
- **Trocar ou remover** é recusado com mesa aberta nessa branch, com entrega que só existe nela, com criação em andamento ou com o PR
  final aberto. Sair de
  Herdar é permitido com mesas abertas: elas continuam no destino com que abriram.
- **Criar** grava a reserva (`creating`) antes de chamar o GitHub, que não sobrescreve uma branch existente. Sem resposta, a reserva
  fica e, depois de 1 minuto, a tela deixa a pessoa decidir se usa a branch encontrada, cria de novo ou volta a herdar. Numa troca, a
  branch anterior só é aposentada quando a nova está pronta; se a criação é recusada, ela continua valendo.
- **Rota da mesa** (`agentic_workbenches.gitRoute`, `agentic/git-route.ts`): calculada e conferida no GitHub fora da trava e gravada na
  mesma operação que cria a mesa. Se algo mudou no intervalo, a abertura é recusada (409 `EPIC_INTEGRATION_CHANGED`). A rota vale até o
  fim, com o repositório: mudar a central, o vínculo do projeto ou o épico não redireciona mesa aberta, nem no modo herdado. A reabertura calcula outra. Tarefa avulsa, plugin
  e mesa aberta antes da OPE-289 não têm rota e seguem a central.
- **Falha nunca vira outra branch.** Branch ausente, com histórico reescrito, sem acesso ou GitHub fora do ar: a mesa não abre, o card
  fica retido com "Branch do épico indisponível" sem segurar os demais, e o turno de uma mesa aberta não começa (409
  `EPIC_ROUTE_UNAVAILABLE`). A bomba da fila e a rotina `epics-sync` conferem de novo (no máximo 1 vez por minuto) e a fila volta
  sozinha.
- **Duas provas**: a **final** (`proof`) vale para quem está fora do épico, para o épico como bloqueador e para o Prognóstico. A **de
  integração** (`integrated`) vale entre filhas do mesmo épico, quando o repositório da bloqueadora tem branch própria; se ele herda,
  vale a final, inclusive entre repositórios. Uma tarefa avulsa que depende de uma entrega só integrada também espera a final.
- **A prova de integração acompanha a branch**: a cada conferência, o commit tem de continuar nela (`evidence.presence`). Se a branch volta
  a um ponto anterior ou some, as irmãs voltam a esperar; corrigida, são liberadas. Falha de leitura não muda o que já se sabia.
- **Entrega anterior à configuração** só libera as irmãs se o commit dela estiver na branch do épico. Sem isso, o motivo é "Entregue em
  …, ainda não está na branch do épico".
- **Chegada ao destino final** (`task_deliveries.evidence`): comprovada pelo commit no histórico do destino ou por um PR mergeado da
  integração para o destino que o continha (cobre squash e rebase, mesmo com a branch já apagada). O campo fica fora de `prs`, junto com
  a rota de cada PR. Falha de leitura nunca vira prova nem apaga a que existe. Mesa, rotina e tela gravam por `saveDelivery`
  (`server/delivery-store.ts`), que recalcula sobre a versão atual (`revision`), então nenhuma perde a gravação da outra.
- **Ao iniciar**: os diálogos de início mostram a rota de cada repositório e só liberam o botão com ela na tela (`useStartRoute`); se a
  consulta falha, há "Tentar novamente".
- **Estados**: "Integrada no épico" no grafo e na lista. Concluir o épico com entregas só na branch dele é permitido, com aviso.

### Sincronização e ambiente de teste (OPE-290)

Para cada repositório com branch própria, o épico **recebe o destino final** (Sincronizar) e **sobe o estado consolidado** (Publicar
ambiente de teste), sem mesa para a raiz e sem o épico concluído. Regras puras em `branches/`, servidor em `server/branches/` e
`server/environment/`, coleções `epic_branch_syncs` e `epic_environments` (`EpicBranches.ts`).

**Sincronização** (sempre do destino final para a branch do épico, nunca o contrário):

- **Comparar** lê as duas pontas e compara pelos commits, nos dois sentidos. A **revisão** traz também os arquivos em conflito e as mesas
  abertas que saem da branch, e devolve um `token` com os dois commits. Se uma ponta avançar, a confirmação recusa com 409
  `EPIC_BRANCHES_CHANGED`. Nada a trazer responde "já está atualizada", sem commit novo.
- **Sem conflito** (`land.ts`): o merge commit é montado numa branch auxiliar (`epic-merge/…`) e a branch do épico avança para ele por
  `updateRefs`, **só se a ponta dela ainda for a revisada**; se outro commit chegou, nada é gravado (409 `EPIC_BRANCHES_CHANGED`).
  `POST /merges` direto não serve: ele não aceita a ponta esperada do destino. Sem force-push nem rebase.
- **Com conflito ou branch protegida**: abre um PR a partir da branch auxiliar `epic-sync/…`, criada no commit do destino final. Se a
  origem fosse a própria branch final, resolver o conflito pelo GitHub gravaria nela. **Concluir** exige a mesma integração, o mesmo destino
  final e o PR ainda entre as duas branches da operação, e leva o conteúdo do PR à branch do épico pelo mesmo `land.ts`: a base do PR nunca
  decide onde o Opex grava, então trocá-la no GitHub não leva nada ao destino final. Branch do épico protegida se conclui pelo PR, no GitHub.
  **Cancelar** fecha o PR. A auxiliar só é apagada quando não há resolução que se perderia. Nome, título e texto não
  levam código de tarefa: o PR não pode virar prova de entrega.
- **Concluir ou cancelar, nunca os dois** (`claim.ts`): quem decide reserva a operação (`holder`, 90 s sem notícia) antes de ler ou gravar no
  GitHub, e o outro pedido recebe 409 `EPIC_BRANCHES_BUSY`. Se a conclusão parou além do prazo, o cancelamento assume e apaga a auxiliar
  do merge: ela faz parte da mesma troca condicionada, então uma gravação atrasada é recusada pelo GitHub. Se o conteúdo já tinha chegado,
  a operação é registrada como concluída e o cancelamento é recusado.
- PR concluído por squash ou rebase não traz o histórico: a operação falha com o motivo (`EPIC_SYNC_SQUASHED`).
- **Arquivos em conflito** (`conflicts.ts`): a API do GitHub não os informa, então o servidor calcula com `git merge-tree`, sem tocar em
  worktree nem branch. Sem resposta dele, a tela diz que a lista está indisponível.
- **Uma operação aberta por repositório e branch**, mesmo entre épicos (`openKey` única). Resposta perdida é resolvida perguntando ao
  GitHub se o commit chegou, sem repetir (`EPIC_SYNC_UNCERTAIN`). O próximo clique e a rotina `epics-sync` terminam a que ficou aberta.
- As mesas abertas não são tocadas; a revisão só avisa quais podem ter conflito depois.

**Ambiente de teste** (um por épico e projeto):

- **Revisão**: fixa o commit de cada repositório escolhido e mostra as entregas comprovadas nele, as que faltam, os que ficam de fora com o
  motivo, os impedimentos e os avisos. O `token` muda com commits, versão no ar, variáveis, impedimentos ou avisos.
- **Publicar** grava a versão-alvo de todos antes de começar; depois cada repositório avança e falha sozinho. Etapas: na fila → preparando
  → verificando o isolamento → construindo → testando a resposta → no ar.
- **Método** Local ou GitHub Action, o da central. O Local entra na fila global de builds; o GitHub Action usa o
  `scripts/preview-github.ts` do projeto. Roda sempre no Servidor do Opex, nunca no PC. Pasta, projeto do Compose, porta e branch auxiliar
  (`epic-env/…`) são próprios: os ambientes das mesas não são tocados. A porta sai da faixa da central, do fim para o começo, e só é gravada
  por quem ainda tem a posse da tentativa: um processo atrasado não reserva porta num ambiente já encerrado.
- **Servidor** (`host.ts`): o destino SSH é gravado na publicação, e preparar, construir, conferir, retomar, limpar o job e encerrar usam
  só ele. Se o Servidor do Opex passar a ser outro, publicar e encerrar recusam com o motivo, em vez de agir na máquina errada.
- **Pasta por tentativa**: a versão nova é preparada, conferida e construída em outra pasta (`candidatePath`). Nenhum arquivo nem o `.env` da
  versão no ar muda até os containers trocarem. A pasta sem uso (`retiredPaths`) sai depois, só se nenhum container a monta.
- **Versão exibida** é sempre a publicada. Se a branch avança, o ambiente fica **Desatualizado** até alguém clicar em **Atualizar**, que
  mostra a versão atual e a nova. Falha antes da troca do container mantém a anterior no ar; depois dela, o ambiente aparece fora do ar.
- **Uma falha não esconde os outros**: central removida, branch apagada, GitHub ou servidor sem resposta viram impedimento daquele repositório na revisão.
- **Encerrar** cancela a publicação em curso, derruba os containers, apaga pastas e branch auxiliar e só então libera a porta. Containers,
  redes e volumes são achados pela etiqueta do projeto do Compose, sem depender da pasta nem do arquivo: repetir depois de uma limpeza parcial
  termina o que faltou. A confirmação leva a `revision` do que a pessoa viu (versão no ar e tentativa); se outra publicação entrou, 409
  `EPIC_BRANCHES_CHANGED` e nada é derrubado. Apagar os volumes de teste é opção à parte, desligada; o que o teste gravou direto numa pasta do projeto sai com ela. O banco externo nunca é apagado. Funciona também com o épico concluído ou arquivado.
- **Retomada**: quem conduz renova uma reserva de 60 s. Vencida, a rotina `agentic-queue-pump` assume e reencontra o mesmo job do build,
  sem iniciar outro. Antes de o build ser enviado, recomeça com tentativa e pasta novas. Cada retomada cria uma posse nova (`holder`), exigida em
  toda gravação e conferida antes de cada comando no servidor: quem a perdeu para sem gravar, sem comandar e sem cancelar o job.
- Com ambiente no servidor ou operação em andamento (mesmo na fila, ainda sem porta), excluir o épico (`EPIC_HAS_ENVIRONMENT`) ou a central do projeto (`CENTRAL_IN_USE`) é recusado.

**Variáveis** (`server/environment/variables.ts`): cifradas no banco, por repositório do épico; **não** vêm do `.env` das prévias, que aponta
para o banco da produção. O valor só sai pelo Visualizar (auditado como `REVELAR_SEGREDO`, só com o nome) ou para o servidor, pela entrada
padrão do SSH do Servidor do Opex. Sem esse SSH configurado em Ambientes › Servidores, a publicação é bloqueada.

**Isolamento** (`branches/isolation.ts`, puro), na revisão e de novo antes do build, comparando a configuração final do Compose com a
produção. O banco **em uso** vem das variáveis dos containers (`containerEnvsCommand`, no ar ou parados): os dos Ambientes implantados do
projeto, os da origem de um mover que não terminou e os que o Compose subiu de qualquer pasta do checkout da central
(`checkoutContainerEnvsCommand`, pelo caminho real e sem os worktrees; o arquivo do Compose da prévia não identifica a produção). O `.env` da central e, nos
Ambientes, o `environment` e o `build.args` do Compose em disco também entram na comparação, mas não confirmam o banco em uso, porque podem ter
mudado depois que o container subiu. **Cada container** precisa mostrar o próprio banco: o de um não vale
pelo de outro, nem no mesmo stack, porque o Docker não diz se quem não mostra é um proxy ou lê a conexão de um arquivo. Banco que não passa por
variável é declarado em `DATABASE_NAME` no serviço, no Compose da produção; serviço sem banco (proxy, cache) declara `OPEX_SEM_BANCO=1`
(variável própria: qualquer texto em `DATABASE_NAME`, até `nenhum`, é um nome de banco e entra na comparação). Sem nenhum container, a produção não foi identificada: a publicação só segue com "Este projeto não tem
produção" marcado, e o banco dos arquivos continua proibido. As regras:

- **Bloqueia**: banco com o mesmo nome do da produção, mesmo em outro host (no Redis, o mesmo índice, porque dois nomes de host podem ser o mesmo servidor), no `.env`,
  no `environment` ou no `build.args` dos serviços (o Dockerfile pode usar o banco já no build); Redis
  cujo índice depende do cliente que lê a URL (caminho e `?db=` diferentes, ou `?db=` sem caminho), e do mesmo jeito Postgres ou MySQL com `?dbname=`/`?database=` diferente
  do caminho; no Postgres sem nome de banco, vale o do usuário, como no libpq (URL ou `PGHOST` e `PGUSER` sem `PGDATABASE`); banco do
  Postgres que vem do arquivo de serviços (`PGSERVICE`, ou `?service=` numa URL sem nome de banco), no teste ou na produção, mesmo com
  outro banco reconhecido, porque o Opex não lê esse arquivo; banco que a
  produção usa em execução não reconhecido em algum container, mesmo que o `build.args` dela ou outro container tenha um; banco ou produção não reconhecidos,
  sem a pessoa marcar que não existem; produção ilegível, inclusive o Docker dela; Ambiente implantado sem containers; serviço com banco no
  Compose (ou no `.env` da central) que não aparece no container dele; volume externo ou de nome fixo; volume com `driver`
  próprio ou com qualquer `driver_opts`, inclusive `type: tmpfs` (com `o: bind`, o Linux ignora o tipo e monta a pasta do `device`; nem a
  pasta do ambiente serve, porque ela sai ao atualizar e ao encerrar, e o volume perderia os dados; memória só pelo `tmpfs` do serviço); volumes de um container de fora; `secrets` (inclusive os do build) ou `configs` de um serviço que vêm de arquivo fora do ambiente, de origem externa, de driver ou de
  variável que não está nas do teste, porque podem trazer a conexão da produção mesmo com a variável de banco certa; arquivo de `secrets` ou `configs` do próprio repositório (ou `content`
  de um config) com a conexão da produção: o texto é lido no servidor, do commit na revisão e do worktree antes do build, e bloqueia se uma URI (no texto ou no valor já lido, com a linha continuada e os escapes do TOML e do YAML resolvidos, sejam quais forem as chaves do YAML, e sem o `;` que fecha a diretiva do proxy; o `;` entre aspas ou escapado é parte do endereço, e o nome com ele só é igual ao mesmo nome: `app;teste` não é `app` nem `app-teste`) ou
  linha `CHAVE=valor` levar ao mesmo banco ou se um campo que escolhe banco trouxer o nome do da produção, mesmo só com números (`branches/file-connection.ts`:
  JSON, YAML, `.env`, INI, TOML (pelo `smol-toml`, com valor em várias linhas) e configuração de proxy do Nginx, Caddy, Apache e HAProxy). Contam o campo com nome de banco ou dentro de um, o `name` ao lado de
  servidor ou usuário, o usuário de uma conexão sem nome de banco (o Postgres usa o dele; vale mesmo que a seção não diga que é um banco, menos em e-mail e outros serviços conhecidos; só `name`, mesmo em `postgres`, não dispensa, porque pode ser o rótulo da conexão), a variável marcada, `dbname=` dentro de um valor, o endereço de conexão que o Opex não
  lê e, no Redis, o índice. Não contam servidor, usuário, senha, endereço da web nem os outros campos (`server_name app;`). Referência a outro valor (`${VAR}`, `{{ var }}`, `!env VAR`, `process.env`) no campo ou no trecho da URL que escolhe o banco bloqueia, porque o Opex não a resolve; em usuário, senha e servidor ao lado do nome do banco, não. Numa URL do Postgres sem o banco, contam também o usuário e o servidor da query. O conteúdo de um mapa, lista ou texto com etiqueta própria do YAML (`!Connection`) é lido como o dos outros; numa lista, vale qualquer posição, e no campo de banco a etiqueta que não deixa ver o nome bloqueia; o mapa etiquetado só passa quando todos os campos são de uma conexão e um deles diz o banco (com `docs` ou `variable` ao lado, não dá para saber de onde a etiqueta tira o nome). Em formato não reconhecido, basta o nome aparecer; arquivo que não dá para ler (pasta, binário, acima de 64 KB, fora do Git) também bloqueia, e a mensagem nunca traz o conteúdo; arquivo do ambiente montado por bind
  (`./migration.yml:/etc/app/migration.yml`, ou qualquer um dentro da pasta montada) com a conexão da produção, conferido do mesmo jeito e nos mesmos dois momentos. Numa pasta, o binário
  é ignorado (UTF-16 bloqueia), página, estilo e documentação (`.html`, `.css`, `.svg`, `.md`) contam pelos campos e conexões, inclusive no cabeçalho, em bloco de código e em comentário, e só o nome solto no texto não conta, desde que o arquivo também tenha nome de página no container: em `./migration.md:/etc/app/migration.toml`, ou com um link
  `migration.toml` para ele, é lido como qualquer configuração; o link dentro da pasta é resolvido como o container o vê, e bloqueia quando sai do que o Opex conferiu (`../` acima da montagem, caminho da imagem, volume), mesmo que no servidor leve a um arquivo do projeto; arquivo de texto acima de 64 KB, sem
  permissão ou binário montado sozinho, pasta com mais de 500 arquivos e leitura acima de 8 MB bloqueiam. O que o bind traz não vale como a variável de banco do ambiente; pasta do
  servidor fora do ambiente, inclusive por link simbólico do repositório, seguido até o destino final mesmo quando passa por outro link;
  `container_name` fixo; rede do host; porta diferente da reservada; `.env` no commit (arquivo, pasta ou link, mesmo quebrado) ou fora do
  `.gitignore`. Nos dois casos do `.env`, nada é gravado e o Compose nem é lido. A gravação cria um arquivo novo e troca o nome, sem seguir link.
- **Avisa e pede aceite**: S3, SMTP, Pusher, webhooks, tokens e afins com o mesmo valor da produção, inclusive no `build.args`, pelo nome da variável. O teste pode
  então enviar e-mail ou gravar arquivo de verdade (decisão do dono: só o banco bloqueia).
- As migrações do projeto rodam só no banco de teste. O Opex não copia dados da produção: o banco começa vazio.

**Na prévia** do Opex, sincronizar, publicar e encerrar são recusados.

**Telemetria da versão** (OPE-293): ao publicar, a pessoa pode ligar "Receber telemetria desta versão". O Opex acrescenta três variáveis
`OPEX_TELEMETRY_*` ao `.env` do ambiente, a aplicação envia os agregados e a publicação pode ser analisada pelo Agente Prognóstico.
Esses nomes são reservados na tela de variáveis. Contrato, credencial e situações em `epic-test-telemetry.md`.

### Entrega final (OPE-291)

Leva a branch do épico de cada repositório ao **destino final da central** por um PR só. Regras puras em `promotion/`, servidor em
`server/promotion/`, coleção `epic_promotions` (um documento por entrega; no máximo uma aberta por integração, garantido por índice).
A raiz nunca entra na fila nem ganha mesa, e o merge automático das filhas não autoriza nada aqui.

- **Desenvolvido × Entregue** (`development-state.ts`): **Desenvolvido** é quando tudo está na branch do épico ou no destino, sem mesa
  aberta, e algo ainda falta chegar ao destino. Concluir o épico não muda isso para Entregue. Quem herda da central segue como antes.
- **Conteúdo**: cada filha é `included`, `pending` ou `excluded` (cancelada, arquivada), com o motivo. Com pendente não se abre PR nem se
  faz merge: para deixá-la de fora, cancele, arquive ou desvincule. Os commits são atribuídos às filhas pelos merges delas; os que só
  trouxeram o destino contam como sincronização e o resto aparece como **commit sem tarefa**. Acima de 500 commits a tela avisa que a
  lista é parcial.
- **Presença no commit**: a cada leitura o Opex confere no GitHub se o commit de cada tarefa incluída está na ponta comparada
  (`comparison.missing`). Se a branch foi reescrita e perdeu uma, a tarefa vira `pending` e trava abertura, aprovação e merge. Não
  conseguir conferir é falha de leitura, nunca presença nem ausência.
- **Etapas** (`PROMOTION_STAGES`): em desenvolvimento → pronto para abrir → espera aprovação / precisa de correção / aguardando o GitHub
  → pronto para o merge (aqui ou no GitHub) → **mergeado** → **entregue**. Mergeado e entregue são diferentes: só o commit de cada tarefa comprovado no
  destino libera quem depende dela fora do épico.
- **Abrir e reabrir confirmam o que a tela mostrou**: branch, destino, os dois commits comparados (`baseSha` e `headSha`), tarefas e, ao
  reabrir, o número do PR. O servidor compara
  de novo e recusa com 409 `EPIC_PROMOTION_CHANGED` se algo mudou. Sem comparação ainda, a tela só oferece **Conferir agora**. As duas
  pontas são relidas depois da procura do PR, logo antes de criar, reabrir ou reutilizar. O GitHub abre o PR pelos nomes das branches: se
  uma delas mudar no instante do pedido, o PR fica registrado e acompanhado, mas a ação devolve `EPIC_PROMOTION_CHANGED` com a comparação
  nova na tela (`EPIC_PROMOTION_UNCERTAIN` se o GitHub não deixou conferir). Confirmar de novo reaproveita esse PR.
- **Abrir** procura antes um PR aberto da mesma branch para o mesmo destino e o reutiliza, sem tocar no texto da pessoa (o Opex só
  reescreve o próprio bloco marcado). O bloco leva o id do épico: dois épicos na mesma branch dividem o PR, cada um com a sua lista. Ler e
  gravar o texto é um passo só por PR (`withPullTextLock`, em `epic_locks`), para um épico não apagar o bloco do outro. PR para outro destino é mostrado e nunca aproveitado. Resposta perdida é resolvida procurando de
  novo, nunca abrindo outro. O texto não usa palavras que fecham issues. PR fechado sem merge oferece Reabrir ou Abrir outro.
- **Aprovar e fazer merge são dois atos.** A aprovação vale para o PR, o commit, o destino e a lista de tarefas; se um deles muda, ela
  cai e a tela diz por quê. O destino receber commits não a derruba, mas o merge pede nova conferência.
- **Merge**: relê o GitHub, compara com o que o diálogo mostrou (409 `EPIC_PROMOTION_CHANGED`) e cria o merge commit por
  `POST /repos/{repo}/merges`, com o **commit e o destino aprovados** no pedido. A API de merge do PR não serve: ela usa a base que o PR
  tiver na hora, e trocá-la nesse instante levaria o código a outra branch. O GitHub marca o PR como mergeado sozinho. Quem comprova o
  resultado é o destino conter o commit, e não o estado do PR. Se a resposta se perder, o Opex confere e **não repete** (409
  `EPIC_PROMOTION_UNCERTAIN` até confirmar). Merge feito direto no GitHub é reconhecido. Logo antes do pedido, a rota da central, as
  tarefas e o PR (origem, destino e commits) são relidos: comparar só o SHA não basta, porque duas branches podem estar no mesmo commit.
  Rascunho, revisões, verificações e aceites são reavaliados sobre essa última leitura, porque `POST /merges` não passa pelas regras do PR.
- **Destino protegido** (`baseProtected`): só o merge pelo PR passa pelas regras dele, então o Opex não escreve no destino. Depois da
  aprovação a etapa é **pronto para o merge no GitHub** (`github`), com o link do PR, e o merge feito lá é reconhecido.
- **Comprovação**: `refreshDeliveries` também conta como falha a leitura das branches que não respondeu. Com o merge feito e a
  comprovação sem resposta, o merge fica registrado, o cartão mostra o motivo e "Conferir agora" devolve erro. A varredura tenta de novo,
  sem repetir o merge. Tarefa que o GitHub respondeu ainda não estar no destino é espera, não falha.
- **Verificações**: se o GitHub declara obrigatórias, só elas bloqueiam e as outras com falha pedem aceite. Sem nenhuma declarada, todas
  bloqueiam, inclusive as canceladas. Sem verificação nenhuma, a ausência só vale na segunda leitura e também pede aceite.
- **Progresso parcial**: cada repositório anda sozinho. Falha num não desfaz nem repete o outro. Com todos comprovados e as tarefas
  concluídas a tela sugere **Concluir épico**, sem concluir sozinha. Trabalho novo na mesma branch abre outra entrega e a anterior vira
  histórico.
- **Limpeza** (`cleanup.ts`), opcional e à parte: só branch criada pelo Opex, com entrega comprovada. Recusada se for protegida, padrão,
  base ou destino de central, usada por outro épico, mesa ou PR aberto, ou se tiver commit posterior ao entregue. O destino é relido na
  hora: se a entrega saiu dele (branch restaurada, por exemplo) ou o GitHub não respondeu, a branch fica. No squash e no rebase vale o
  commit que o merge deixou no destino. Épico arquivado recusa, inclusive no meio da ação, e a limpeza pendente espera reabrir. A última
  conferência e a reserva do apagamento (`cleanup.erasingUntil`, `erasing.ts`) são gravadas na trava dos vínculos. Arquivar grava a
  própria reserva (`epics.archiving`) na mesma trava, antes de mexer na coluna ou na raiz: com a branch sendo apagada, devolve 409
  `EPIC_LOCKED` sem mudar nada; com o arquivamento reservado, nenhuma limpeza começa. A integração é
  aposentada antes (as próximas mesas voltam a herdar) e o GitHub só apaga se a ponta ainda for a conferida; se mudou, a integração volta
  a valer. Queda de rede deixa **Limpeza pendente**, que a varredura termina.
- **Acompanhamento** (`watch.ts`): na rotina `agentic-pr-watch` (2 min), depois das mesas e isolada delas, ou por **Conferir agora**. Só
  lê o GitHub e termina o que o dono já pediu: nunca abre PR, aprova nem faz merge. GitHub fora do ar mantém o último estado, com o
  motivo. Cada ação reserva a promoção por um prazo; se o processo cair, a reserva vence e a leitura seguinte retoma.
- **Na prévia** e no épico arquivado é só leitura.
- **Limite**: o GitHub garante o commit de origem no merge, não o do destino. Um commit que chegue ao destino entre a conferência e o
  merge entra sem nova pergunta. Do mesmo jeito, uma revisão que mude depois da última leitura não segura o pedido já enviado.

### Progresso (`progress.ts`, puro)

Conta as filhas na coluna de conclusão do projeto **delas**; a raiz nunca entra. Canceladas (issue "não planejada") sem merge
e arquivadas sem concluir saem do total e aparecem à parte. "Entregues" é o número com merge comprovado. Épico vazio não tem
percentual nem pode ser concluído.

### Ciclo de vida (`server/service.ts`)

- **Concluir**: exige todas as filhas que contam concluídas; fecha a issue da raiz e a leva à coluna de conclusão do projeto.
- **Arquivar**: a raiz sai das listas; as filhas mantêm vínculo e coluna. A reserva `archiving` impede dois arquivamentos ao mesmo tempo e
  vence em 2 min se o processo cair; aí a ação pode ser repetida. Ela é conferida e renovada antes de cada passo, e a situação só é gravada
  com essa mesma reserva ainda válida. Reabrir e concluir a limpam: uma tentativa que ficou parada devolve 409 `EPIC_LOCKED` e não arquiva o
  ciclo novo. A coluna é solta do épico antes de a raiz sair dela, só com a reserva válida e se ainda for a coluna que a ação encontrou
  (concluir confere a mesma coluna): quem perdeu a vez não troca a coluna do ciclo novo nem tira a raiz dela. A coluna solta
  fica em `removingColumnKey` até sair do quadro. Se o processo cair nesse meio, o diálogo continua oferecendo a remoção, e arquivar, concluir
  ou reabrir primeiro devolvem a coluna ao épico (`reclaimColumn`): a ação então a remove ou fica com ela. Essa retomada
  troca a marca `claim` da coluna, e a exclusão só apaga a coluna com a marca lida antes de soltá-la: uma tentativa antiga que volte não apaga a
  coluna mantida. Cada retomada grava antes a própria marca no épico (`removingColumnClaim`) e só troca a da coluna se ela for a que leu: uma
  retomada substituída recebe 409 e não invalida a remoção da vigente. Se a coluna já é de outro épico ou
  saiu do quadro, só a pendência é encerrada. Se a situação não puder ser gravada, a raiz volta às listas e à coluna
  do épico (recriada, se saiu); os outros cards ficam no destino escolhido. Se outra tentativa já arquivou ou está arquivando, nada é
  desfeito. Desativa o acompanhamento contínuo e cancela a análise que a
  rotina dele tenha em curso.
- **Acompanhamento ao concluir** (OPE-279): se está ativo, o diálogo oferece mantê-lo, já marcado. Reabrir não reativa o que foi desativado.
- **Estado de desenvolvimento** (`development-state.ts`, puro): calculado na leitura, sem mudar `Epic.status`. Arquivado; Entregue (concluído
  ou com todas as entregas comprovadas); Em evolução (retomado, ou com tarefa nascida de análise); Em desenvolvimento (alguma entrega
  iniciada); Planejado. É independente do acompanhamento, mostrado ao lado.
- Nos dois, remover a coluna é opcional e pede o destino dos cards que restarem. O quadro muda primeiro e a situação do épico
  por último: se um card chegar à coluna no meio, ela e a raiz ficam como estavam, o épico segue ativo e a ação pode ser
  repetida. A auditoria registra se a coluna saiu de fato.
- Ao concluir, as filhas são conferidas de novo na trava dos vínculos, junto com a mudança da situação. Se uma tarefa pendente
  entrou no épico no meio, ele segue ativo e volta para a coluna dele (recriada, se já tinha saído).
- **Reabrir** (na tela, "Retomar desenvolvimento"): volta a ativo, recria a coluna, se ela foi removida, e abre um ciclo novo com a
  execução desligada (ver "Execução").
- Concluído ou arquivado, o épico não aceita mudanças nas filhas (409 `EPIC_NOT_ACTIVE`).

## Criação e conversão (`server/operations.ts`)

As duas são **retomáveis**: o pedido revisado fica em `epic_operations` com uma chave de idempotência gerada pelo assistente
e o resultado por item. Repetir o envio ou usar "Tentar novamente" continua de onde parou, sem duplicar tarefa nem issue. Cada
item reserva o id da tarefa, e a issue criada leva esse id numa marca invisível (`<!-- opex-tarefa:<id> -->`): se a resposta do
GitHub se perder, a issue é reconhecida pela marca, nunca pelo título. A marca não aparece na descrição da tarefa.

Se alguém editar a descrição e a marca sumir, ela é lida da versão original no histórico de edições do GitHub
(`github/server/issue-marks.ts`), e o texto da pessoa vale para a tarefa. Com a versão original apagada não dá para saber,
seja quem for o autor (a conta da integração pode ter mudado): a operação para (409 `GITHUB_ISSUE_UNCERTAIN`) sem criar outra
issue, e a mensagem diz qual marca acrescentar à descrição para confirmar que a issue é ou não é daquele item.

Enquanto houver operação em aberto, a rotina do GitHub deixa para depois a issue que pode ser de um item dela
(`server/open-operations.ts`): a marcada com o id de um item ou, sem marca, a do **mesmo repositório** criada depois do início do
item e cuja origem não dá para excluir. Ela é relida a cada ciclo (`modules/github.md`).

A aprovação de propostas (`proposals`, OPE-278) usa a mesma operação: a raiz é a reserva das propostas e cada filha é uma tarefa nova.

Importar uma issue (épico ou rotina do GitHub) passa pela mesma reserva por repositório e número (`modules/github.md`).

- **Criar** (`/tarefas/epicos/novo`): identidade, tarefas (novas, existentes ou issues), dependências e revisão. O rascunho
  fica no navegador. Em Tarefas dá para informar uma issue e **trazer as sub-issues** dela (`server/sub-issues.ts`, só
  leitura): lista com busca, escolha, impedimentos, bloqueios entre elas e, na revisão, as que mudam de pai no GitHub.
- **Converter** (`/tarefas/epicos/converter/[id]`): a prévia (`server/conversion-preview.ts`) é só leitura e mostra a
  **origem** de cada candidata. Sub-issue, índice da tarefa principal e texto que declara o épico comprovam a filiação e vêm
  marcadas; só bloqueio, só citação ou só a mesma coluna não bastam. `index-parser.ts` lê tabelas com apelidos (`P05`) e
  "Depende de:"; o que não vira tarefa aparece para ligação manual.
- A conversão não move as filhas. É recusada com mesa não concluída, tarefa arquivada ou já filha de outro épico. A coluna
  escolhida não pode ser de entrada, de conclusão, de fila nem de outro épico. Épico só nasce concluído sem filha aberta.

## GitHub (`server/relation-sync.ts`, `server/sync.ts`)

- Cada mutação grava o **estado desejado** em `task_relation_sync` e o envio roda após a resposta, aplicando só a diferença
  lida antes. A falha não desfaz a mudança no Opex: é repetida com espera crescente (1 a 60 min).
- Rotina **`epics-sync`** (5 min, Integrações › Crons): reenvia falhas, compara os dois lados, consulta as entregas que faltam
  comprovar e entrega à auditoria os registros de exceção pendentes. Não roda sozinha na prévia.
- **Divergências** (relação que só existe no GitHub, que foi apagada lá, ou issue da raiz fechada/reaberta por lá) esperam
  decisão na página do épico: aplicar o Opex ou trazer do GitHub (`divergences.ts`). O Opex não apaga nem recria sozinho.
- Fechar a issue da raiz no GitHub **não** conclui o épico, e `pushTaskToIssue` só envia o estado da raiz quando informado.
- **Leitura incompleta**: issue sem acesso ou resposta parcial não conta como conferida. A última conferência válida é
  mantida, o épico mostra quais issues não foram lidas, e nenhuma divergência é criada nem resolvida a partir do que faltou.
- Situações: sincronizado, envio pendente, desatualizado (30 min sem comparar), divergente, erro e sem issue.

## Interface

- **Quadro**: coluna do épico com a raiz fixa no topo, progresso, criação rápida e opção de recolher
  (`opex:epic-columns-collapsed:v1`). Soltar na coluna uma tarefa de fora pergunta se é para vincular (ou transferir) ou só mover.
- **Tabela e filtros**: coluna Épico e filtro Épico (raiz e filhas em qualquer coluna, com "Sem épico").
- **Formulário e página da tarefa**: Épico e Dependências; a raiz mostra o painel com filhas, divergências e ações.
- **Central de desenvolvimento**: a filha bloqueada traz o selo "Bloqueada" na lista, e a tela inicial da mesa desabilita
  **Abrir mesa** e **Refinar tarefa** com o motivo. O mesmo vale para a raiz.
- `EpicsProvider` (layouts de `/tarefas` e `/desenvolvimento`) compartilha épicos e bloqueios. Fora dele, cards e formulário
  funcionam sem épicos.
- **Branch de cada repositório** (`components/integration/`): seção do diálogo de edição do épico. Cada mudança é gravada na
  confirmação, sem depender do Salvar. A rota aparece antes de abrir a mesa (central, grafo e início da execução) e no cabeçalho da mesa.
- **Branch e testes** (`components/branches/`): aba da raiz no painel do grafo e seção da página do épico, só com branch do épico em algum
  repositório ou ambiente a encerrar. Por repositório: a última comparação, a sincronização e o ambiente, com progresso, link, versão no ar,
  log do build e variáveis. Sincronizar, publicar e encerrar confirmam num diálogo.
- **Entrega final** (`components/promotion/`): aba da raiz no painel do grafo e seção da página do épico, só com branch do épico em algum
  repositório. Um cartão por repositório, com os passos, o conteúdo, o que falta e **uma** ação principal. Cada ação confirma num diálogo;
  se a entrega mudar com ele aberto, o botão trava até a pessoa ver o estado atual.
- **Visualização Épicos e grafo**: ver "Grafo interativo".
- **Observabilidade**: o painel da raiz tem um botão que abre a observabilidade do projeto com o épico já filtrado (ver
  `modules/observability.md`).
- **Prognóstico**: o botão **Analisar** do painel da raiz abre a nova análise do Agente Prognóstico já com o épico escolhido (ver
  `modules/prognostic-agent.md`).
- **Portal do cliente**: nada de épico é exposto (ver `modules/orcamentos.md`).

## Grafo interativo (OPE-273)

Terceira visualização de `/tarefas`, só do dono: a galeria em `/tarefas?visao=epicos` e o grafo de cada épico em
`/tarefas/epicos/ope-271?tarefa=ope-273&aba=dependencias` (`epicGraphPath`). O nó selecionado e a aba ficam na URL, então
voltar de uma mesa devolve o mesmo foco. O portal continua com Kanban | Tabela: `TaskViewSwitch` só mostra Épicos quando a tela
pede. O grafo **não tem regra própria de prontidão**: usa os vínculos, as provas de entrega e as mesas reais.

### Regras puras (`graph/`)

- **Tipos de nó** (`node-kinds.ts`): `epic` (raiz, nunca executável), `delivery` e `external` (pré-requisito de fora do épico,
  aparece uma vez e não conta no progresso). O registro declara tamanho, abas e capacidades (`executable`, `countsInProgress`,
  `canBlock`). Tipo novo entra ali e no mapa de componentes do canvas.
- **Relações** (`relations.ts`): `membership` (filiação, não editável), `code_dependency` (a única editável e a única que muda
  a prontidão) e as da evolução (`analysis_scope`, `analysis_proposal` e `analysis_origin`; ver "Saúde, análises e propostas"). Ligação redundante (A → C quando já há A → B → C) fica mais
  discreta, nunca escondida.
- **Estado** (`delivery-state.ts`): o fim da entrega vence a mesa, que vence a fila, o bloqueio e o disponível. Etapa nova de
  mesa sem entrada em `STAGE_STATES` é erro de tipo. Cada estado define a ação principal do cartão.
- **Cor do disponível**: azul (`info`) no grafo, selos, contadores e galeria. O verde (`success`) indica o que foi concluído
  ou entregue.
- **Ações** (`actions.ts`): uma lista só alimenta cartão, menu, painel e lista do celular, com apenas o que vale para o nó. A raiz
  abre a página do épico, edita, cria e vincula tarefas, sincroniza, conclui (só com tudo terminado) e reabre.
- **Layout** (`layout.ts`): Dagre da esquerda para a direita. Só é refeito quando nós, ligações ou o recolhimento mudam.
- **Recolher entregues** troca por um nó só as que não bloqueiam mais ninguém. Concluída sem merge comprovado continua visível
  enquanto bloquear.

### Tela (`components/graph/`)

- Nós e ligações sem mudança mantêm o **mesmo objeto**. Hover, seleção e nível de zoom ficam no `graph-store`, lidos dentro do
  cartão: levá-los para `data` faz o React Flow medir tudo de novo e o canvas pisca.
- **Cartão por zoom**: longe, código e estado; no meio, título e progresso; perto, resumo, pré-requisitos resolvidos/total
  (`linkCounts`, sobre o grafo inteiro), desbloqueios, etapa e tempo da mesa e a ação. O tamanho não muda.
- **Ligações** se desenham na entrada; quando um pré-requisito é entregue, um pulso corre até quem dependia dele.
- **Câmera guardada** por épico em `opex:epicos:camera:<id>:v1`: ao voltar, vale se ainda mostrar algum cartão (ou o da URL).
- **Link direto** para uma entrega recolhida expande as entregues antes de posicionar a câmera.
- **Trocar de épico** no cabeçalho (`EpicSwitcher`), inclusive para os concluídos.
- **A câmera só se move por ação da pessoa** ou na primeira abertura (na frente de trabalho, se o épico inteiro ficar ilegível).
  Evento de tempo real nunca muda câmera, seleção nem posição.
- **Cartões não são arrastáveis**: a posição é sempre a do layout automático. Arrastar sobre um cartão move a câmera. Posições
  guardadas por versões antigas são ignoradas, inclusive no rascunho.
- **Recolhimento, foco, minimapa, visão por ondas e caminho crítico** ficam no navegador, por épico (`opex:epicos:grafo:<id>:v1`).
- **Teclado**: setas andam pelas dependências, Enter abre, Shift+F10 abre o menu, Esc fecha. "Adicionar pré-requisito" é a
  alternativa a puxar a ligação de um cartão a outro.
- **Celular** (abaixo de 768 px, `useIsMobile`): leiaute próprio; ver "Página no celular". O painel abre em folha de baixo com duas alturas.
- **Maximizar** e **Tela cheia** são botões separados. Na tela cheia, menus e diálogos abrem dentro do quadro
  (`PortalContainerProvider`) e as falhas aparecem nele, porque o toast fica fora.
- **Iniciar mesa** confirma central, fluxo e modelo. Sem vaga (`CENTRAL_BUSY`), oferece a coluna de fila da central.
- **Amostra** em `/tarefas/epicos/amostra`: 24 tarefas com 58 dependências, 50 e 100. Só no desenvolvimento e na prévia (404 em
  produção), sem ler nem gravar nada.

### Página no celular (OPE-288)

Mesmo padrão da mesa (OPE-166): uma ação principal à vista e o resto na folha "Mais ações" (`components/ui/action-sheet.tsx`). Alvo:
em 360 × 800 px, sem avisos, o grafo ou a lista fica com pelo menos 60% do quadro.

- **Cabeçalho**: voltar (ícone), código e título em até duas linhas e trocar de épico; desenvolvimento e acompanhamento; GitHub com o progresso; contadores.
- **Faixa de execução** (`EpicExecutionMobileBar`): modo, estado e ocupação ("2 de 3"); abaixo, o motivo da espera (tocar abre todos) e
  **uma** ação. Sem motivo, mostra o resumo da configuração. "Precisa de mim" ganha uma linha só quando há pendência.
- **Ação à vista** (`execution/actions.ts`, a mesma lista da barra do desktop): a primeira que puder ser usada entre Retomar
  desenvolvimento, Iniciar épico, Retomar, Iniciar disponíveis (N) e Pausar. Ação bloqueada nunca ocupa esse lugar: vai para a folha.
- **Controles** (`mobile/EpicMobileToolbar`), numa linha: Buscar, Grafo | Lista e "Mais ações". "Ajustar à visão" flutua sobre o grafo,
  também no épico ainda sem tarefas.
- **Folha** (`mobile/EpicMoreSheet`): Execução, Visualização, Grafo e Épico, com nome por extenso e o motivo do que está bloqueado
  (`graph/view-tools.ts`). Chaves e seletores deixam a folha aberta; as ações a fecham. A legenda abre em folha própria. Na Lista, a
  seção Grafo e o "Ajustar à visão" somem. Ao fechar, o foco volta ao "Mais ações", salvo se a ação abriu outro diálogo (`returnFocus`). Controle novo da barra do desktop entra também na folha.
- **Escolha e edição**: a faixa encolhe para a linha do estado e a ação principal passa a ser a da barra do pé. Na edição, Nova tarefa,
  Vincular tarefa e Descartar ficam na folha da própria barra.
- **Esqueleto**: mesmas constantes de classe da tela pronta (`graph-layout-classes.ts`, `execution-layout.ts`), com o leiaute escolhido
  por CSS para não trocar na hidratação. O cabeçalho tem sempre as mesmas linhas, de altura fixa e sem quebra, qualquer que seja o
  dado. A dos contadores é reservada mesmo sem nenhum e rola na horizontal se eles não couberem.
- O minimapa não aparece no celular.

### Saúde, análises e propostas (OPE-278)

Regras puras em `graph/evolution.ts` e `graph/evolution-layout.ts`; leitura em `prognostic-agent/server/evolution.ts`, na mesma resposta
do grafo (`evolution`). A análise e as propostas são do Agente Prognóstico (`prognostic-agent.md`).

- **Desenvolvimento | Saúde**: troca só o conteúdo dos cartões. Posições, seleção, câmera, foco e recolhimento não mudam, e a escolha
  fica no navegador, por épico. A saúde só é lida com o modo ligado. Carregando ou com erro, o cartão diz isso: nunca "Estável".
- **Análises e propostas têm tipo próprio** (`DiagnosticNode`), fora de `GraphNodeDto`: não têm mesa, issue nem dependência e não
  entram em progresso, ondas, caminho crítico ou prontidão. São vistas nos dois modos.
- **O que aparece**: a análise em curso, a última encerrada e todas as que têm proposta à espera ou tarefa no épico. As demais
  ficam no histórico do agente.
- **Ligações**: entrega → análise (ou a raiz, se nada dela está no épico), análise → proposta e análise → tarefa aprovada, no lugar da
  linha da raiz. Nenhuma tem efeito na execução. Só a entrega que a coleta já conferiu (`taskIds`) conta como examinada e ganha linha;
  as escolhidas que faltam (`uncheckedIds`) aparecem à parte no painel da análise.
- **Painel da análise**: motor, modelo, variante e o consumo do relatório, com custo efetivo, estimado ou "Desconhecido".
- **Criação pela metade**: se a tarefa já existe e a operação parou depois (falta a issue, por exemplo), o cartão dela avisa e o painel
  traz "Acompanhar a criação", que retoma a mesma operação.
- **Lugar**: um bloco à direita das entregas, com as análises em ordem de tempo. Análise nova, proposta ou aprovação não move o que já
  estava na tela, e a tarefa aprovada ocupa o lugar exato da proposta. Em Ondas, análises e propostas ficam numa coluna final, sem linhas.
- **Seleção**: entrega em `?tarefa=`, análise e proposta em `?no=analysis:<id>` ou `?no=proposal:<id>`. Aba Saúde: `aba=saude`.
- **Ações**: Analisar (o épico, uma entrega ou o mesmo recorte de novo) abre a nova análise do agente; as propostas podem ser
  escolhidas em conjunto e aprovadas. No celular, tudo está também na Lista.

### Ciclos encerrados (OPE-279)

Regras puras em `graph/cycles.ts`; o que é um ciclo está em `prognostic-agent.md`, "Ciclos".

- **Recolhe** só o ciclo cujas correções outra análise já mediu depois de publicadas (ou sem correção, com uma análise seguinte), sem
  proposta à espera, sem criação pela metade e com todas as tarefas terminadas.
  O cartão fica no lugar da análise, mostra o resultado das correções e herda as ligações externas; as demais posições não mudam.
- Se agrupar fechasse um laço nas ligações, o ciclo continua aberto.
- Clicar no cartão (ou Enter) abre o ciclo sem mexer na câmera. A busca e os links diretos (`?tarefa=`, `?no=`) abrem o ciclo do item.
- O botão da barra (no celular, a chave da folha "Mais ações") mostra ou recolhe todos; a escolha fica no navegador, por épico. No
  celular, o ciclo é uma linha da Lista.

### Editar estrutura

- O **rascunho** (`graph/draft.ts`, `opex:epicos:rascunho:<id>:v1`) é uma lista de operações com desfazer/refazer, reaplicada
  sobre cada leitura nova. A tarefa nova só nasce, no Opex e no GitHub, ao salvar.
- `PUT /api/epics/[id]/structure` recebe a **diferença** por tarefa, a `revision` lida e a chave de idempotência. Se a estrutura
  mudou, responde 409 `EPIC_STRUCTURE_CHANGED`: o rascunho continua, sobre a versão atual, e pede conferência.
- As ligações e as tarefas que já existem entram numa só passagem pela trava, conferidas contra o resultado final, com as
  inclusões antes das remoções. As auditorias de exceção pendentes das que saem são entregues antes: se falharem, nada é gravado.
- Cada **remoção** leva a versão da dependência que a pessoa viu (`version` da aresta, `linkVersion`: id e decisão de exceção),
  conferida na trava, inclusive nas tarefas que entram no épico, que a `revision` não cobre. Recriada ou com outra exceção, nada
  da edição é gravado; no rascunho, a remoção fica sem efeito e a pessoa é avisada.
- O **plano** (`structure` em `epic_operations`) é guardado antes da primeira gravação. Cada gravação deixa a prova no próprio
  documento, de forma atômica: `parked` em `task_dependencies` (a dependência que ainda vai entrar ou já saiu, fora de uso) e
  `structurePlans` em `dev_tasks` (vínculo). As provas somem quando a edição termina. Leitura de todas as dependências filtra
  `parked: null`.
- A **retomada** só continua se as tarefas do plano estiverem como a própria operação as deixou; se alguém mexeu, entrega os
  efeitos (GitHub, auditoria, eventos) só do que ela comprovadamente gravou e responde `EPIC_STRUCTURE_CHANGED`. Uma dependência
  que sumiu por outra edição nunca é atribuída a ela. A recusa e o motivo dela (`refusal`) ficam guardados no plano (`stage: "conflict"`)
  até as provas serem apagadas; se parar no meio, tentar novamente repete só a limpeza e devolve o mesmo motivo.
- A **tarefa nova** nasce antes das ligações, já bloqueada. Se ela só couber depois de uma remoção da mesma edição
  (`afterLinks`), nasce depois; outra tarefa não pode esperar por ela nessa edição, e o pedido é recusado antes de gravar.
- **Transferência**: cada tarefa vinculada leva a origem confirmada (`fromEpicId`, `null` = avulsa; em `/children`, `origins`).
  Se ela mudou de épico depois, o vínculo é recusado.
- Só ligações que **chegam** a uma entrega do épico são editáveis (`isEditableLink`, a mesma regra no canvas, no painel e no
  envio). A de uma tarefa de fora é alterada no épico dela.
- Ao salvar, a tarefa nova aberta no painel continua aberta: a URL troca a referência provisória pela definitiva.
- É uma operação retomável (`epic_operations`): uma falha no meio aparece na barra de edição com "Tentar novamente", e reenviar
  com a mesma chave não duplica. Falha no GitHub não desfaz o Opex.

### Tempo real e medição

- A tela relê em `epic-updated`, `task-dependencies-updated`, `tasks-updated`, `task-columns-updated`, `agentic-updated` e
  `epic-execution-updated`, no máximo uma vez a cada 600 ms. O evento da mesa também relê os detalhes dela (o modelo em uso no painel).
- `epic_graph.load` (até ficar interativo, ou erro) e `epic_graph.relayout` vão em lotes de até 20 para `epic_graph_metrics`:
  contadores por hora, 90 dias, com ambiente, versão, resultado e faixas de nós, ligações e duração. O schema recusa qualquer
  outro campo. A reorganização é amostrada em 25%.
- **Versão**: a da publicação em execução (`releaseLabel`: versão e commit curto, ex.: `1.2.3+a1b2c3d`; sem commit, o build). Sem
  nada que a identifique fica `null`. O ambiente é o mesmo de `telemetry.md`; a coleta do grafo continua própria.

## Execução (OPE-274)

O épico conduz as entregas pela **fila que já existe** na central: ele leva o card à coluna da fila e a fila abre a mesa. Não há
outro motor nem outro agendador. Regras puras em `execution/`, servidor em `server/execution/`.

### Configuração (`epics.execution`)

- **Modo**: `manual` (o dono abre cada mesa), `assisted` (padrão: sugere, avisa o que foi liberado e o dono escolhe) e
  `automatic` (abre sozinho, mas só depois de **Iniciar épico**). Criar, converter, mudar o modo ou incluir uma filha nunca abre mesa.
- **Limite em paralelo** (`maxParallel`, 1 a 10; `null` = só o da central): vale **só para a execução automática**, e vence o mais
  restritivo entre ele e as vagas da central. Contam as mesas do épico que executam ou esperam vaga para retomar, inclusive as
  abertas à mão. Não contam as que esperam o dono (plano, prévia, PR) nem as que falharam (`countsTowardLimit`). O limite só segura
  novos inícios: aprovar, reabrir ou retomar uma mesa nunca é travado por ele.
- **Fluxo das filhas** (`flow`): a escolha da tarefa vence, depois a do épico, depois o padrão da central (`resolveCentralFlow`). A
  tela mostra a origem.
- **Critério de entrega** fixo: a mesma prova do portão (na branch do épico, quando o repositório tem uma, ou no destino da central).
- Épico anterior à OPE-274 não tem o campo: `executionOf` aplica os padrões na leitura, sem migração.

### Modelos por etapa (`epics.modelOverrides`, OPE-292)

- O épico define modelo e variante por etapa (Refinamento, Planejamento, Implementação, Agente Adversário, Build e ambiente, Pull
  Request e Fork da conversa) para as mesas das entregas. **Mesa > Épico > Central > Padrão**; a regra e o momento da leitura
  estão em `modules/agentic-dev.md`, "Trocar o modelo na mesa e no fork". Agente e fallbacks continuam os do papel.
- O valor é **herdado, não copiado**: trocar no épico vale para as mesas novas e para o próximo turno das abertas que não têm
  troca própria. O turno em andamento não muda. Voltar a herdar apaga só aquela etapa. Etapa ausente = herda (sem migração).
- O Refinamento do épico também vale para o refinamento iniciado pela página da tarefa, sem mesa.
- O **Guia da entrega** fica de fora: segue a central, mesmo quando herda o modelo do Pull Request.
- **Tela** (`EpicModelsTab`, aba do Editar épico): cada troca é gravada na hora, com resposta otimista e reversão só daquela etapa
  na falha. Atalhos **Modelos por etapa** nas ações da raiz do grafo (e na folha do celular) e no painel da raiz. O Agente
  Adversário só aparece quando revisa alguma central do épico ou já tem modelo salvo.
- Se modelo, variante ou origem divergem, a tela mostra uma linha por projeto (`byCentral`). `agentic-updated` da central
  ou das configurações dos agentes atualiza a herança com a aba aberta.
- Definir um modelo exige validação no OpenCode (409 se desconectado). Remover a escolha dispensa conexão.
  O PUT e `set_epic_model` confirmam a etapa gravada (`epic`, `role`, `definedInEpic`, `model`, `variant`).
  A tela consulta o resumo separadamente; falha nessa leitura preserva a troca confirmada, avisa que a herança
  pode estar desatualizada e permite tentar novamente sem repetir a gravação.
- Épico concluído ou arquivado: a aba é só para consulta (409 `EPIC_NOT_ACTIVE` ao gravar), mas os modelos continuam valendo para
  as mesas que ficaram abertas.
- Servidor: `server/model-overrides.ts` (leitura do turno, sem importar o fluxo da mesa) e `server/models.ts` (consulta e gravação,
  uma etapa por vez dentro da trava). Audita na entidade `Epico` e publica `epic-updated` com `change: "models"`, que relê mesas e
  forks e **não** reavalia a execução.

### Estado e encaminhamentos

- `execution.state`: `idle`, `running` ou `paused`, com quem decidiu, quando e o motivo.
- `epic_dispatches` guarda um registro por card que o épico pôs na fila (`automatic` ou `selection`). É o que o distingue do card
  que o dono arrastou, que **não tem registro e segue como sempre**. Um índice único parcial impede dois pendentes da mesma tarefa.
- `reconcileEpicExecution` é a única função que decide, e pode rodar a qualquer hora sem duplicar: acerta os registros com o que
  aconteceu, encaminha só até completar o limite e move os cards. Ela roda quando a coluna, o vínculo ou a entrega de uma filha
  muda, quando a mesa avança, falha ou termina e na rotina `agentic-queue-pump` (1 min), que cobre reinício e evento perdido.
  Gatilho novo entra com um teste que falha sem ele.
- **Ordem** (`graph/planning.ts`): prioridade, entregas que destrava, tamanho da cadeia restante e ordem no épico.
- **Aviso de entrega liberada** (modo Assistido): `releaseNotice` é gravado junto com `suggestedTaskIds` e só sai depois de
  publicado (`publishAppEventStrict`). Os épicos assistidos ativos passam pela rotina, que repete o aviso pendente com a mesma `key`
  se o Opex caiu ou o Pusher falhou; a tela ignora a chave repetida. Entrega que deixou de estar disponível sai do aviso.
- **Retidos na fila** (`holdsFor`): "Épico pausado", "Limite do épico", nova tentativa, tentativas esgotadas, branch do épico indisponível, entrega já terminada
  ou registro de um ciclo anterior. O card fica sem posição e não segura os demais. Tudo é conferido de novo na trava que cria a
  mesa (409 `EPIC_EXECUTION_HELD`).
- **Card sem mais o que abrir** (entrega comprovada por fora, tarefa que saiu do épico, épico ou ciclo encerrado): volta à coluna de
  origem ou, se ela não existe mais, à de entrada do projeto. Sem nenhuma das duas, continua na fila, retido. A volta da entrega já
  terminada não mexe na issue (`moveTask` com `syncIssue: false`), para não reabrir a que o merge fechou. A devolução só vale se o
  card ainda estiver na coluna da fila (`fromColumn`, conferido na própria gravação): se o dono o moveu antes, fica onde ele deixou.
- **Pausar** usa a mesma trava: depois da resposta, nenhuma mesa automática nasce. As mesas em andamento continuam. Tirar do
  Automático com a execução em curso também pausa.
- **Iniciar disponíveis** (`selection`) é uma escolha do dono: não obedece à pausa nem ao limite do épico, só às vagas da central.
- **Abrir a mesa à mão** não passa por nenhuma dessas regras e encerra o registro como aberta pelo dono.
- Card **retirado da fila pelo dono** fica como "Retirada por você" e só volta com "Devolver à automação".
- Falha ao abrir: 3 tentativas (espera de 1 e 5 min) e depois "Precisa de mim", com "Tentar novamente". Mesa que falha segura só as
  sucessoras dela.
- Projeto sem central, com a central desativada ou sem coluna de fila: a entrega não é encaminhada e a tela diz o motivo. A que já
  estava na fila continua lá, mas não reserva posição no limite do épico.
- Com todas as entregas terminadas, a execução volta a `idle` sozinha e sugere concluir. Filha nova exige outro "Iniciar épico".

### Tarefa aprovada numa análise (OPE-278)

Nasce com a situação "Aprovada na análise: aguarda sua liberação" (`awaiting_release`): fica fora do automático e das sugestões, mesmo com
o épico em execução. **Iniciar ou retomar o épico não a libera**, e o diálogo diz quantas estão retidas. Ela sai da retenção por:

- **Liberar para o automático** (ação `release`): passa a valer como qualquer outra entrega;
- **Iniciar disponíveis**: escolher a entrega já é liberá-la;
- mesa aberta à mão.

A retenção é gravada na proposta antes de a tarefa existir (`createdTaskId` com `releasedAt` vazio), então não há momento em que o
automático a encontre livre.

Ela vale também na **fila da central**, na escolha e na conferência final antes de abrir a mesa (`holdsFor`): o card que chega à coluna da
fila por qualquer caminho fica lá com "Aguarda liberação". Fora de um épico a retenção não vale, porque não haveria onde liberar.

### Ciclos (`epics.cycles`)

Concluir ou arquivar desliga a execução, cancela o que estava na fila (o card volta à coluna de origem) e fecha o ciclo com as
entregas que têm merge comprovado. **Retomar desenvolvimento** mostra o impacto, aceita um motivo e abre um ciclo novo com a
execução desligada. "Adicionar trabalho" num épico encerrado passa por essa mesma confirmação.

### Tela

- **Assistente e edição**: etapa "Execução" antes da revisão, com os mesmos campos da edição do épico.
- **Barra de execução** (`components/execution/`), no alto do grafo: modo, estado, "2 de 3 em execução", por que está esperando
  (`waitingReasons`) e as ações. Iniciar, retomar e pausar pedem confirmação. Pausar e configurar aparecem na hora e voltam atrás se
  o servidor recusar; iniciar e retomar esperam a resposta. No celular ela é compacta: ver "Página no celular".
- **Iniciar disponíveis**: escolha no grafo ou na lista, com teclado e toque, e previsão de quantas abrem agora em cada repositório.
- **Próximas entregas**: ordem recomendada com o motivo, caminho crítico, gargalos e ondas. O caminho crítico é em horas só quando
  todas as pendentes têm estimativa; senão mostra a maior sequência e oferece "Estimar com IA" nas que faltam.
- **Dependências | Ondas**: a onda é o caminho mais longo até a entrega. As tarefas de fora do épico entram só como condição.
- **Precisa de mim** (`execution/attention.ts`): planos, perguntas, prévias, revisões bloqueadas, PRs, falhas, entregas sem prova, a
  entrega final (um item só para a raiz) e divergências, com navegação entre elas. O item abre o nó na aba em que a pendência se resolve (`ATTENTION_TABS`).
- **Métricas** (aba da raiz, `execution/metrics.ts`): cada valor traz a cobertura e, sem dado, mostra "—", nunca zero. Tokens,
  custos e revisões vêm só de `agent_runs`; as horas, de `time_logs`. O mesmo PR conta uma vez.
- **Fila e lista de tarefas** mostram "Épico pausado" e "Limite do épico". Quando algo é liberado, falha ou termina, um aviso
  aparece em qualquer tela (`useEpicExecutionToasts`, no `AppLayoutShell`).

### Auditoria e contadores

Cada decisão é auditada na entidade `Epico`, com autor, motivo e `origem` (`tela` ou `agente`). `epic_execution_metrics` soma por hora
(90 dias) ambiente, build (versão e horário, sem o commit), modo, evento e categoria do motivo, com quantidade e duração. Cada espera
(pré-requisito, central, falta de vaga na central, pausa, limite do épico, nova tentativa) conta uma vez: `held` quando começa e `unheld`, com a duração, quando termina.
Medir nunca faz parte da reconciliação: não regrava o épico, não segura a trava dos vínculos nem atrasa filas e retomadas.

- **Observação** (`server/execution/observe.ts`): o que segura cada entrega num instante. Roda em segundo plano depois de cada decisão
  e, na rotina de 1 minuto, **depois** das filas e retomadas, com 5 s para observar e 5 s para gravar (`OBSERVE_BUDGET_MS`). O épico
  que ficar de fora vai primeiro na passada seguinte. Cada observação é um registro próprio em `epic_hold_observations`, com horário e
  id: a de um processo nunca descarta a de outro.
- **Conta** (`drainHoldCounts`, `server/execution/holds.ts`): depois da observação, com prazo de 5 s (`DRAIN_BUDGET_MS`). Lê as observações
  na ordem dos horários, tira delas as mudanças e as guarda em `epic_hold_ledgers` (um documento por épico) até entrarem nos
  contadores. O mesmo motivo visto duas vezes, até por processos diferentes, é a mesma espera. Uma observação só entra na conta 15 min
  depois (`HOLD_SETTLE_MS`), para dar tempo às que demoram a gravar.
- **Observação atrasada:** as já contadas ficam guardadas por 7 dias (`HOLD_KEEP_MS`). Quando chega uma de um período já contado, a
  conta é refeita com ela e só a diferença entra nos contadores, que podem diminuir. Depois dos 7 dias, ela conta apenas como `missed`.
- **Repetição e falha:** cada contador guarda o recibo da contagem (`receipts`, id aleatório): repetir depois de uma queda não duplica. A
  contagem que falha ou demora cede a vez e vai por último na passada seguinte.
- **Contadores fora do ar:** mudanças iguais da mesma hora se juntam numa contagem só, e a hora fica exata enquanto a conta ainda puder
  ser refeita. Com mais de 200 pendentes (`HOLD_COUNTS_MAX`), as de antes desses 7 dias se juntam às de outra hora com o mesmo
  ambiente, build, modo, evento e motivo (`compactHoldCounts`): quantidade e duração continuam exatas, a hora fica aproximada. Um
  desconto pendente nunca muda de hora.
- **Observação recusada pelo banco:** fica na memória até ser gravada, com o horário original. Perde-se se o Opex reiniciar antes ou
  se passarem de 10.000 pendentes (as mais antigas saem, com aviso no log).

Nos contadores, nunca ids de tarefa ou épico nem textos.

## APIs

| Rota | Descrição |
|---|---|
| `GET/POST /api/epics` | Lista (épicos, bloqueios e disponíveis) · cria (operação retomável) |
| `GET /api/epics/gallery` · `GET /api/epics/[id]/graph` | Galeria · nós, relações e mesas (só banco local, em lote) |
| `PUT /api/epics/[id]/structure` | Grava a edição do grafo (operação retomável) |
| `POST /api/epics/graph-metrics` | Lote de medições do grafo |
| `GET/PATCH /api/epics/[id]` | Detalhe · edita título, descrição, prioridade e identidade |
| `POST/PUT/DELETE /api/epics/[id]/children` | Vincula (`transfer` confirma) · reordena · desvincula |
| `POST /api/epics/[id]/import` | Traz issues para o épico |
| `POST /api/epics/[id]/{conclude,reopen,archive}` | Ciclo de vida |
| `GET/PUT /api/epics/[id]/models` | Modelos por etapa, com o herdado e a origem · grava uma etapa (`{ role, model, variant }`; `model: null` volta a herdar) |
| `GET/PATCH /api/epics/[id]/execution` | Situação da execução · modo, limite e fluxo |
| `POST /api/epics/[id]/execution/{start,pause,resume}` | Inicia · pausa (motivo opcional) · retoma a execução automática |
| `POST /api/epics/[id]/execution/selection` | Inicia as entregas escolhidas (`taskIds`) |
| `POST /api/epics/[id]/execution/tasks/[taskId]` | `return` devolve à automação · `retry` tenta abrir de novo · `release` libera a tarefa aprovada numa análise |
| `GET /api/epics/[id]/integrations` | Rota, conferência e impedimento de cada repositório do épico |
| `POST/PUT /api/epics/[id]/integrations/[projectId]` | `preview`, `check` ou `branches` · grava a escolha (recusa se a configuração mudou desde a prévia) |
| `GET/POST /api/epics/[id]/branches` | Sincronização e ambiente de cada repositório (só banco local) · `review` ou `publish` do ambiente de teste |
| `POST /api/epics/[id]/branches/[projectId]` | `compare`, `review`, `start`, `finish` ou `cancel` da sincronização |
| `DELETE /api/epics/[id]/branches/[projectId]/environment` | Encerra o ambiente (`removeVolumes` opcional) |
| `GET/DELETE …/environment/telemetry` · `GET /api/epics/[id]/test-publications` | Situação da telemetria de teste · parar de receber · publicações que entraram no ar |
| `GET …/environment/builds` · `GET …/environment/builds/[buildId]/log` | Builds do ambiente · log ao vivo |
| `PUT …/variables` · `POST …/variables/reveal` | Grava as variáveis (a resposta só traz nomes) · Visualizar, auditado |
| `GET /api/epics/[id]/promotions` | Entrega final de cada repositório (só banco local) |
| `POST /api/epics/[id]/promotions/[projectId]` | `check`, `open`, `reopen`, `approve`, `merge` ou `cleanup`; aprovar, mergear e apagar levam o que a tela mostrou |
| `GET /api/epics/[id]/metrics` | Indicadores do épico, com cobertura |
| `POST /api/epics/[id]/sync` · `/reconcile` | Sincroniza agora · decide uma divergência |
| `POST /api/epics/sub-issues` | Sub-issues de uma issue, para o assistente (só leitura) |
| `POST /api/epics/conversion/preview` · `/api/epics/conversion` | Prévia (só leitura) · conversão |
| `GET/POST /api/epics/operations/[key]` | Andamento · retomada |
| `GET/PUT /api/tasks/[id]/dependencies` | Dependências · grava a lista completa |
| `POST /api/tasks/[id]/dependencies/sync` | Verifica de novo |
| `PUT/DELETE /api/tasks/[id]/dependencies/[dependencyId]/exception` | Libera com motivo · remove a exceção |

`POST /api/tasks` e `PATCH /api/tasks/[id]` aceitam `epicId` e `blockers` (na edição, `transferFrom` confirma a
troca de épico). São rotas do dono, fora da API pública por token.

**Tempo real** (`private-app`): `epic-updated` (`{ epicId, change }`), `epic-environment-updated` (`{ epicId, environmentId, status }`), `epic-telemetry-updated` (`{ epicId, environmentId }`), `task-dependencies-updated` (`{ taskIds }`) e
`epic-execution-updated` (`{ epicId, kind, key? }`; `key` só em `released`). Uma
entrega comprovada também acorda as filas das centrais.

**Auditoria**: entidade `Epico` (ciclo de vida e identidade) e `Tarefa` (épico, dependências e exceções, no Histórico).

## Agentes

Grupo `epics` do Agente Opex (`src/features/opex-agent/server/tools/epics.ts`), também no Maddox do dono e fora do portal.
Ver `modules/opex-agent.md`. As ferramentas de execução usam os mesmos comandos e proteções da tela; iniciar, retomar e reabrir pedem
confirmação, e `list_epic_available_tasks` usa a mesma elegibilidade da automação. `get_epic` traz `branches`. `preview_epic_branch` mostra a mudança e devolve o
`token` que `configure_epic_branch` exige; a confirmação traz repositório, antes e depois, consequências e avisos lidos no servidor, e só a
pessoa os aceita. `get_epic_promotion` mostra a entrega final e só
lê: abrir o PR, aprovar, fazer o merge e apagar a branch ficam com o dono. `get_epic_test_status`, `get_epic_test_telemetry`, `preview_epic_sync` e
`preview_epic_environment` só leem; `sync_epic_branch`, `publish_epic_environment` e `stop_epic_environment` pedem confirmação, e as duas
primeiras exigem o `token` da prévia; a de encerrar exige a `revision` do ambiente consultado. Serviço igual ao da produção só é aceito pela pessoa, no card. Concluir ou cancelar o PR da
sincronização e ver ou gravar variáveis ficam na tela. `needsOwner` traz a mesma lista "Precisa de mim" da
tela, com o tipo da pendência, a ação e o link.

## Testes

`__tests__/features/epics/`: `epic-rules` (ciclos, prova e progresso), `index-parser`, `epic-services` (portão, vínculos,
envio e entregas), `epic-lifecycle` (criação, retomada, conversão, reconciliação, ciclo de vida e aprovação de propostas), `epic-tools`,
`wizard-draft` e `epic-wizard`. Do grafo: `graph-rules`, `graph-view` (leituras), `graph-draft`, `epic-gallery`,
`epic-graph-screen`, `graph-metrics`, `epic-evolution` (análises, propostas e lugar no desenho), `epic-health-screen`, `epic-cycles` (regras
e estado de desenvolvimento) e `epic-cycles-screen`. Da execução: `epic-planning`, `epic-execution` (fila real, com só a abertura da mesa
simulada, e um caso por gatilho), `epic-metrics`, `epic-execution-screen`, `epic-execution-actions` e `epic-mobile-screen` (a página no celular). Dos modelos: `epic-models` (serviço), `epic-models-tab` e
`__tests__/features/agentic/epic-model-inheritance` (precedência); os conjuntos de 25, 50 e 100 tarefas vêm de `graph/sample.ts`. Da branch de integração: `epic-integration-rules`, `-service`, `-delivery`,
`-flow`, `-telemetry` e `-screen`, mais `agentic/git-route` e `agentic/workflow-git-route` (mesa e varredura do PR). Da sincronização e do ambiente de teste: `epic-branches-rules` (com Git de verdade nos conflitos), `epic-sync-service`, `epic-sync-pull`,
`epic-environment-isolation`, `-publish` (também telemetria e ferramentas) e `-resume`, e `epic-branches-screen`; as portas em `agentic/preview-ports`; a telemetria da versão em `test-telemetry-*`. Da entrega final: `epic-promotion-rules`, `-flow`, `-cleanup`, `-telemetry` e `-screen`. O GitHub é simulado com estado em `__tests__/helpers/fake-github.ts`; branches, commits e CI em `fake-refs.ts`. Fora desses testes, o `setup.ts` deixa as mesas sem rota.
