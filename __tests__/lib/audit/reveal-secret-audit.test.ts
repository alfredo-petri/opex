import { describe, expect, it } from 'vitest'
import { AuditLog } from '@/lib/db/models/AuditLog'
import { AcaoAuditoria } from '@/lib/audit/record'

/**
 * O "Visualizar" do campo privado da Central de Integrações (`@nandobfer/integracoes` ≥ 0.6.0) audita com a ação
 * `REVELAR_SEGREDO`. Fora do enum do `AuditLog`, o `recordAudit` engoliria o erro de validação e a revelação ficaria
 * sem registro.
 */
const revealEntry = (acao: string) =>
  new AuditLog({ userId: 'local', entidade: 'integracao', entidadeId: 'github', acao, dadosNovos: { campo: 'token', origem: 'db' } })

describe('auditoria do Visualizar da central (REVELAR_SEGREDO)', () => {
  it('a ação que a lib envia é válida no AuditLog', () => {
    expect(revealEntry('REVELAR_SEGREDO').validateSync()).toBeUndefined()
    expect(AcaoAuditoria.REVELAR_SEGREDO).toBe('REVELAR_SEGREDO')
  })

  it('ação desconhecida continua recusada', () => {
    expect(revealEntry('ACAO_INEXISTENTE').validateSync()?.errors.acao).toBeTruthy()
  })
})
