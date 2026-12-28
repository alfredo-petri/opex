// Pré-carregado pelo Compose de produção antes do servidor. Uma imagem sem este
// contrato não pode iniciar pelo mesmo comando, inclusive num rollback por tag.
process.opexEpicRoutesRuntime = "v1"
