/** Versões no tempo (funções puras): intervalos no ar, trocas e o que cada troca trouxe ou retirou. */

export interface ReleaseStarts {
    id: string
    commit: string | null
    starts: readonly (Date | string)[]
}

export interface ReleaseSpan {
    id: string
    commit: string | null
    startAt: number
    endAt: number
}

/** Quando cada versão esteve no ar. Um início encerra o anterior; reinícios seguidos da mesma versão formam um só trecho. */
export function releaseSpans(releases: readonly ReleaseStarts[], until: number): ReleaseSpan[] {
    const starts = releases.flatMap(({ id, commit, starts: all }) => all.map((at) => ({ id, commit, at: new Date(at).getTime() }))).sort((a, b) => a.at - b.at)
    const spans: ReleaseSpan[] = []
    for (const { id, commit, at } of starts) {
        if (at >= until) break
        const last = spans.at(-1)
        if (last?.id === id) continue
        if (last) last.endAt = at
        spans.push({ id, commit, startAt: at, endAt: until })
    }
    return spans
}

/** Fonte de deploy na configuração em que valeu: a mesma fonte escolhida de novo é outra. */
export const environmentProof = (id: string, since: Date | string | null) => `env-${id}-${since ? new Date(since).getTime() : 0}`
export const actionsProof = (since: Date | string) => `github-${new Date(since).getTime()}`

/** Quando uma fonte foi trocada ou retirada. */
export interface ProofCut {
    at: Date
    source: string
}

/** O que uma fonte comprova só vale até ela sair, mesmo que a leitura dela termine depois. */
export const provenBy = (cuts: readonly ProofCut[], source: string, at: number) => !cuts.some((cut) => cut.source === source && at >= new Date(cut.at).getTime())

/** Como a prova de um início fica guardada na versão. */
export const proofEntry = (source: string, at: Date | string) => `${source}|${new Date(at).getTime()}`

/** Inícios que ainda têm uma fonte que os comprove. Os gravados antes de a fonte ser registrada valem. */
export function provenStarts(starts: readonly (Date | string)[], proofs: readonly string[], cuts: readonly ProofCut[]): (Date | string)[] {
    return starts.filter((start) => {
        const at = new Date(start).getTime()
        const sources = proofs.filter((entry) => entry.endsWith(`|${at}`)).map((entry) => entry.slice(0, entry.lastIndexOf("|")))
        return sources.length === 0 || sources.some((source) => provenBy(cuts, source, at))
    })
}

export interface ProvenSpan extends ReleaseSpan {
    /** Terminou porque a fonte de deploy saiu, e nenhuma outra comprova o que veio logo depois. */
    cut: boolean
}

const UNPROVEN = ""

/** Trechos no ar. A saída de uma fonte de deploy encerra o que ela comprovou, até outra fonte dizer que versão estava no ar: o meio é lacuna. */
export function provenSpans(releases: readonly ReleaseStarts[], cuts: readonly ProofCut[], until: number): ProvenSpan[] {
    const spans: ProvenSpan[] = []
    for (const span of releaseSpans([{ id: UNPROVEN, commit: null, starts: cuts.map(({ at }) => at) }, ...releases], until)) {
        const last = spans.at(-1)
        if (span.id === UNPROVEN) {
            if (last && span.endAt > span.startAt) last.cut = true
        } else if (last?.id === span.id && last.endAt === span.startAt) last.endAt = span.endAt
        else spans.push({ ...span, cut: false })
    }
    return spans
}

export interface TimeSegment {
    startAt: number
    endAt: number
    releaseId: string | null
}

/** Divide o intervalo nos instantes de troca. Antes da primeira versão conhecida, e onde nenhuma é comprovada, `releaseId` é nulo. */
export function splitByRelease(spans: readonly ReleaseSpan[], from: number, to: number): TimeSegment[] {
    const segments: TimeSegment[] = []
    let cursor = from
    for (const span of spans) {
        const startAt = Math.max(span.startAt, from)
        const endAt = Math.min(span.endAt, to)
        if (endAt <= startAt) continue
        if (startAt > cursor) segments.push({ startAt: cursor, endAt: startAt, releaseId: null })
        segments.push({ startAt, endAt, releaseId: span.id })
        cursor = endAt
    }
    if (cursor < to) segments.push({ startAt: cursor, endAt: to, releaseId: null })
    return segments
}

/** Versão que esteve no ar no trecho inteiro, segundo o que se sabe agora; `undefined` = o trecho cruza uma troca, e o que ele soma não se separa. */
export function releaseOver(spans: readonly ReleaseSpan[], from: number, to: number): string | null | undefined {
    const found = new Set(splitByRelease(spans, from, to).map(({ releaseId }) => releaseId))
    return found.size > 1 ? undefined : [...found][0]
}

/** Diferença entre dois commits, como o GitHub a informou. */
export interface CommitDiff {
    added: readonly string[]
    removed: readonly string[]
}

export const commitPair = (base: string | null, head: string) => `${base ?? ""}..${head}`

/**
 * Trechos em que o commit de uma entrega esteve no ar: entra na troca que o trouxe e sai na que o retirou (rollback).
 * `unchecked` = alguma troca não pôde ser conferida, então a lista pode estar incompleta.
 */
export function spansWithCommit(spans: readonly ReleaseSpan[], diffs: ReadonlyMap<string, CommitDiff>, sha: string): { spans: ReleaseSpan[]; unchecked: boolean } {
    const found: ReleaseSpan[] = []
    let present: boolean | null = null
    let unchecked = false
    spans.forEach((span, index) => {
        const previous = spans[index - 1]
        const diff = span.commit ? diffs.get(commitPair(previous?.commit ?? null, span.commit)) : undefined
        if (!diff) {
            // O mesmo commit no ar de novo não muda nada; sem comparação, não se sabe mais.
            if (!(previous?.commit && previous.commit === span.commit)) {
                unchecked = true
                present = null
            }
        } else if (diff.added.some((item) => sameCommit(item, sha))) present = true
        else if (diff.removed.some((item) => sameCommit(item, sha))) present = false
        if (present) found.push(span)
    })
    return { spans: found, unchecked }
}

/** Os deploys guardam o commit abreviado. */
export function sameCommit(a: string, b: string): boolean {
    const length = Math.min(a.length, b.length)
    return length >= 7 && a.slice(0, length).toLowerCase() === b.slice(0, length).toLowerCase()
}

export const releaseName = ({ version, commit, id }: { version: string | null; commit: string | null; id: string }) => {
    if (commit) return version ? `${version}+${commit.slice(0, 7)}` : commit.slice(0, 7)
    return version ?? id
}
