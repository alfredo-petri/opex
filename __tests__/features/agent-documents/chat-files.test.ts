import { describe, expect, it } from 'vitest'
import { CHAT_FILE_INSTRUCTION, CHAT_FILES_INSTRUCTION, chatFileModelOutput, chatFileResult, fileCardDetails, fileCardsOf, OMITTED_LINK, withoutDownloadUrls } from '@/features/agent-documents/chat-files'

const PDF_ID = '6af650affbe1defce0845967'
const PNG_ID = '6af650affbe1defce0845968'
const OTHER_ID = '6af650affbe1defce0845969'
const signed = (name: string) => `https://s3.nandoburgos.dev/opex/agent-files/${PDF_ID}/${name}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=abc&X-Amz-Signature=def`

const prepared = {
  id: PDF_ID,
  nome: 'cv.pdf',
  paginas: 1,
  tamanho: 120 * 1024,
  coube: true,
  url: signed('cv.pdf'),
  html: { id: OTHER_ID, url: signed('cv.html') },
  previa: { id: PNG_ID, url: signed('cv.png') },
  expiraEm: '2026-11-28T18:15:00.000Z',
  arquivo: { id: PDF_ID, nome: 'cv.pdf', tamanho: 120 * 1024, paginas: 1, tipo: 'application/pdf', previaId: PNG_ID },
}

describe('cartão de arquivo no chat (OPE-222)', () => {
  it('detecta o envelope no topo do resultado', () => {
    expect(fileCardsOf(prepared)).toEqual([{ id: PDF_ID, nome: 'cv.pdf', tamanho: 120 * 1024, paginas: 1, tipo: 'application/pdf', previaId: PNG_ID }])
  })

  it('detecta um cartão por item das listas (obter_pdf/obter_curriculo), sem repetir', () => {
    const list = { total: 3, curriculos: [prepared, { ...prepared, id: OTHER_ID, arquivo: { ...prepared.arquivo, id: OTHER_ID, nome: 'cv-2.pdf' } }, prepared] }
    expect(fileCardsOf(list).map((card) => card.nome)).toEqual(['cv.pdf', 'cv-2.pdf'])
  })

  it('ignora envelope inválido: id fora do catálogo, sem nome ou resultado sem envelope', () => {
    expect(fileCardsOf({ arquivo: { id: '../x', nome: 'a.pdf' } })).toEqual([])
    expect(fileCardsOf({ arquivo: { id: PDF_ID } })).toEqual([])
    expect(fileCardsOf({ total: 1, arquivos: [{ id: PDF_ID, nome: 'a.pdf', url: signed('a.pdf') }] })).toEqual([])
    expect(fileCardsOf('texto')).toEqual([])
    expect(chatFileResult({ ok: true })).toBeNull()
  })

  it('tira url, html.url, previa.url e expiraEm em qualquer nível e mantém os ids', () => {
    const clean = withoutDownloadUrls({ total: 1, curriculos: [prepared] }) as { curriculos: Record<string, unknown>[] }
    const item = clean.curriculos[0]!
    expect(item).not.toHaveProperty('url')
    expect(item).not.toHaveProperty('expiraEm')
    expect(item.html).toEqual({ id: OTHER_ID })
    expect(item.previa).toEqual({ id: PNG_ID })
    expect(item.arquivo).toEqual(prepared.arquivo)
    expect(JSON.stringify(clean)).not.toMatch(/https?:|X-Amz|agent-files\//)
  })

  it('troca URL assinada solta em outro campo por [link omitido]', () => {
    expect(withoutDownloadUrls({ aviso: signed('a.pdf'), nota: 'sem link' })).toEqual({ aviso: OMITTED_LINK, nota: 'sem link' })
  })

  it('texto para o modelo: JSON sem URL e a instrução literal (plural com mais de um arquivo)', () => {
    const one = chatFileResult(prepared)!
    expect(one.modelOutput.endsWith(`\n\n${CHAT_FILE_INSTRUCTION}`)).toBe(true)
    expect(CHAT_FILE_INSTRUCTION).toBe('O arquivo já aparece para a pessoa como cartão na conversa, com o botão de baixar. Não escreva link, URL nem caminho do arquivo; só comente o conteúdo.')
    expect(one.modelOutput).not.toMatch(/https?:|X-Amz/)
    expect(JSON.parse(one.modelOutput.slice(0, one.modelOutput.lastIndexOf('\n\n')))).toMatchObject({ id: PDF_ID, coube: true, html: { id: OTHER_ID } })
    const cards = [one.cards[0]!, { ...one.cards[0]!, id: OTHER_ID }]
    expect(chatFileModelOutput({ curriculos: [] }, cards).endsWith(CHAT_FILES_INSTRUCTION)).toBe(true)
  })

  it('resultado grande: corta o JSON antes e a instrução continua no fim, dentro do teto', () => {
    const big = { total: 1, curriculos: [{ ...prepared, conteudo: { perfil: 'x'.repeat(40_000) } }] }
    const result = chatFileResult(big, 30_000)!
    expect(result.cards).toHaveLength(1)
    expect(result.modelOutput.length).toBeLessThanOrEqual(30_000)
    expect(result.modelOutput.endsWith(`\n\n${CHAT_FILE_INSTRUCTION}`)).toBe(true)
    expect(result.modelOutput).toContain('[resultado cortado: peça menos itens ou um item por id]')
    expect(result.modelOutput).not.toMatch(/https?:|X-Amz/)
  })

  it('linha de detalhes do cartão em pt-BR', () => {
    expect(fileCardDetails({ tamanho: 120 * 1024, paginas: 1, tipo: 'application/pdf' })).toBe('120 KB · 1 página · PDF')
    expect(fileCardDetails({ tamanho: 2.5 * 1024 * 1024, paginas: 3, tipo: 'application/pdf' })).toBe('2,5 MB · 3 páginas · PDF')
    expect(fileCardDetails({ tamanho: null, paginas: null, tipo: 'application/pdf' })).toBe('PDF')
  })
})
