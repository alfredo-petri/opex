import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

/** Rotas do cartão de arquivo do chat (OPE-222): URL assinada nova a cada clique e miniatura só de PNG. */

const mocks = vi.hoisted(() => ({ getAgentFile: vi.fn(), auditRead: vi.fn(async () => {}), signs: 0 }))

vi.mock('@/features/agent-documents/server/store', async () => {
  const { DomainError } = await import('@/lib/api/route')
  return {
    getAgentFile: async (id: string) => {
      const doc = mocks.getAgentFile(id)
      if (!doc) throw new DomainError(404, 'Arquivo não encontrado no catálogo dos agentes', 'AGENT_FILE_NOT_FOUND')
      return doc
    },
    finalizePending: async (doc: unknown) => doc,
    urlTtl: async () => ({ seconds: 900, expiresAt: new Date('2026-11-28T18:15:00Z') }),
    agentFileDownloadUrl: async (doc: { name: string }) => `https://s3.nandoburgos.dev/opex/agent-files/x/${doc.name}?X-Amz-Signature=${++mocks.signs}`,
    auditAgentFileRead: mocks.auditRead,
  }
})

import { GET as download } from '@/app/api/agent-files/[id]/download/route'
import { GET as thumbnail } from '@/app/api/agent-files/[id]/thumbnail/route'

const ID = '6af650affbe1defce0845967'
const pdf = { _id: ID, name: 'cv.pdf', mimeType: 'application/pdf', status: 'ready' }
const png = { _id: ID, name: 'cv.png', mimeType: 'image/png', status: 'ready' }
const call = (route: typeof download, path: string, id = ID) => route(new NextRequest(`http://localhost/api/agent-files/${id}/${path}`), { params: Promise.resolve({ id }) })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.signs = 0
})

describe('GET /api/agent-files/[id]/download', () => {
  it('gera uma URL assinada nova a cada clique (funciona depois que a URL do turno venceu) e audita a leitura', async () => {
    mocks.getAgentFile.mockReturnValue(pdf)
    const first = await call(download, 'download')
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ success: true, data: { url: expect.stringContaining('X-Amz-Signature=1'), expiraEm: '2026-11-28T18:15:00.000Z' } })
    const second = (await (await call(download, 'download')).json()) as { data: { url: string } }
    expect(second.data.url).toContain('X-Amz-Signature=2')
    expect(mocks.auditRead).toHaveBeenCalledWith('local', [pdf], 'chat-download')
  })

  it('arquivo inexistente: 404; ainda aguardando envio: 409', async () => {
    mocks.getAgentFile.mockReturnValue(null)
    expect((await call(download, 'download')).status).toBe(404)
    mocks.getAgentFile.mockReturnValue({ ...pdf, status: 'pending' })
    const pending = await call(download, 'download')
    expect(pending.status).toBe(409)
    expect(mocks.auditRead).not.toHaveBeenCalled()
  })
})

describe('GET /api/agent-files/[id]/thumbnail', () => {
  it('redireciona para a URL assinada da prévia PNG, com cache privado', async () => {
    mocks.getAgentFile.mockReturnValue(png)
    const res = await call(thumbnail, 'thumbnail')
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toContain('cv.png')
    expect(res.headers.get('cache-control')).toMatch(/^private, max-age=\d+$/)
  })

  it('arquivo que não é PNG pronto: 404', async () => {
    mocks.getAgentFile.mockReturnValue(pdf)
    expect((await call(thumbnail, 'thumbnail')).status).toBe(404)
    mocks.getAgentFile.mockReturnValue({ ...png, status: 'pending' })
    expect((await call(thumbnail, 'thumbnail')).status).toBe(404)
  })
})
