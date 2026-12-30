import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { formatCount } from "@/features/observability/format"
import { formatBand, formatContext, formatLimits, formatMeasure, metricLabel } from "../format"
import type { MissingPairDto, PairDto } from "../types"

/** Condições iguais nos dois lados, inclusive as faixas. */
const Conditions = ({ context, limits, unit }: Pick<PairDto, "context" | "limits" | "unit">) => (
    <p className="break-words text-xs text-muted-foreground">
        {context.length > 0 && `${formatContext(context)} · `}Faixas até: {formatLimits(limits, unit)}
    </p>
)

/** Pares com todo o resto igual e as duas amostras. */
export const PairList = ({ pairs }: { pairs: readonly PairDto[] }) => (
    <section className="space-y-2">
        <h4 className="text-sm font-medium">Comparações</h4>
        <p className="text-xs text-muted-foreground">Observacional: mostra a diferença entre os lados nas mesmas condições medidas, não o que a causou. Máquinas e cargas podem ser diferentes.</p>
        <ul className="max-h-[32rem] space-y-3 overflow-y-auto" aria-label="Comparações da versão">
            {pairs.map((pair, index) => (
                <li key={index} className="space-y-1.5 rounded-lg border p-3">
                    <p className="break-words text-sm">
                        {pair.label} <span className="text-xs text-muted-foreground">{metricLabel(pair.metric)}</span>
                    </p>
                    <Conditions {...pair} />
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead className="h-8">{pair.dimension}</TableHead>
                                <TableHead className="h-8">Medições</TableHead>
                                <TableHead className="h-8">Média</TableHead>
                                <TableHead className="h-8">p50</TableHead>
                                <TableHead className="h-8">p95</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {pair.sides.map(({ value, sample, average, p50, p95 }) => (
                                <TableRow key={value} className="tabular-nums">
                                    <TableCell className="py-1.5">{value}</TableCell>
                                    <TableCell className="py-1.5">{formatCount(sample)}</TableCell>
                                    <TableCell className="whitespace-nowrap py-1.5">{formatMeasure(average, pair.unit)}</TableCell>
                                    <TableCell className="whitespace-nowrap py-1.5">{formatBand(p50, pair.unit)}</TableCell>
                                    <TableCell className="whitespace-nowrap py-1.5">{formatBand(p95, pair.unit)}</TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </li>
            ))}
        </ul>
    </section>
)

/** Os pares mais próximos de poder ser comparados e quanto falta em cada lado. */
export const MissingList = ({ items }: { items: readonly MissingPairDto[] }) => (
    <section className="space-y-2">
        <h4 className="text-sm font-medium">O que falta coletar</h4>
        <ul className="divide-y rounded-lg border" aria-label="O que falta coletar">
            {items.map((item, index) => (
                <li key={index} className="space-y-0.5 px-3 py-2.5 text-sm">
                    <p className="break-words">
                        {item.label} <span className="text-xs text-muted-foreground">{metricLabel(item.metric)}</span>
                    </p>
                    <p className="text-xs tabular-nums">
                        {item.sides.map(({ value, sample }) => `${value}: ${formatCount(sample)} de ${item.need}`).join(" · ")}
                    </p>
                    <Conditions {...item} />
                </li>
            ))}
        </ul>
    </section>
)
