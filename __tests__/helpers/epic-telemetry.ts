import { memoryModel, type Doc, type MemoryModel } from './memory-model'

/** Telemetria dos ambientes de teste (OPE-293): coleções em memória com os padrões do schema e os índices únicos da hora e do lote. */

const PUBLICATION = { delivered: true, activatedAt: null, endedAt: null, revokedAt: null, expiresAt: null, catalogRevision: 0, rate: null, accepted: 0, duplicated: 0, refused: 0, lastReceivedAt: null, lastRefusedAt: null, lastRefusal: null, notifiedAt: null, notifiedAs: null }

export function telemetryModels() {
  const [EpicTestPublication, EpicTestTelemetryHour, EpicTestTelemetryBatch] = [memoryModel(), memoryModel(), memoryModel()]
  const createPublication = EpicTestPublication.create
  EpicTestPublication.create = async (doc: Doc) => createPublication({ ...PUBLICATION, catalog: { operations: [], dimensions: [] }, ...doc })
  const unique = (model: MemoryModel, same: (a: Doc, b: Doc) => boolean) => {
    const create = model.create
    model.create = async (doc: Doc) => {
      if (model.docs.some((item) => item.publicationId === doc.publicationId && same(item, doc))) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 })
      return create(doc)
    }
  }
  unique(EpicTestTelemetryHour, (a, b) => Number(a.hour) === Number(b.hour))
  unique(EpicTestTelemetryBatch, (a, b) => a.batch === b.batch)
  return { EpicTestPublication, EpicTestTelemetryHour, EpicTestTelemetryBatch }
}
