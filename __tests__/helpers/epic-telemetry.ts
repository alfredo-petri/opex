import { memoryModel, type Doc } from './memory-model'

/** Telemetria dos ambientes de teste (OPE-293): coleções em memória com os padrões do schema e o índice único da hora. */

const PUBLICATION = { delivered: true, activatedAt: null, endedAt: null, revokedAt: null, expiresAt: null, catalogRevision: 0, rate: null, accepted: 0, duplicated: 0, refused: 0, lastReceivedAt: null, lastRefusedAt: null, lastRefusal: null, notifiedAt: null, notifiedAs: null }

export function telemetryModels() {
  const [EpicTestPublication, EpicTestTelemetryHour] = [memoryModel(), memoryModel()]
  const [createPublication, createHour] = [EpicTestPublication.create, EpicTestTelemetryHour.create]
  EpicTestPublication.create = async (doc: Doc) => createPublication({ ...PUBLICATION, catalog: { operations: [], dimensions: [] }, ...doc })
  EpicTestTelemetryHour.create = async (doc: Doc) => {
    if (EpicTestTelemetryHour.docs.some((item) => item.publicationId === doc.publicationId && Number(item.hour) === Number(doc.hour))) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 })
    return createHour(doc)
  }
  return { EpicTestPublication, EpicTestTelemetryHour }
}
