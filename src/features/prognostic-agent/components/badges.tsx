import { FlaskConical, Loader2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { COMPARISON_LABELS, CONFIDENCE_LABELS, HEALTH_LABELS, isActiveStatus, RUN_ORIGIN_LABELS, RUN_STATUS_LABELS, SEVERITY_LABELS, type ComparisonResult, type Confidence, type HealthState, type RunStatus, type Severity } from "../constants"
import { MONITOR_STATE_LABELS, type MonitorState } from "../monitor/constants"
import type { TestOriginDto } from "../types"

const OK = "border-transparent bg-(--chart-positive-1)/15 text-(--chart-positive-1)"
const INFO = "border-transparent bg-primary/15 text-foreground"
const WARN = "border-transparent bg-(--chart-negative-3)/15 text-(--chart-negative-3)"
const HIGH = "border-transparent bg-(--chart-negative-2)/15 text-(--chart-negative-2)"
const BAD = "border-transparent bg-(--chart-negative-1)/15 text-(--chart-negative-1)"
const MUTED = "text-muted-foreground"

const STATUS_TONE: Record<RunStatus, string> = { collecting: INFO, analyzing: INFO, validating: INFO, completed: OK, no_evidence: MUTED, failed: BAD, cancelled: MUTED, interrupted: WARN }
const HEALTH_TONE: Record<HealthState, string> = { not_evaluated: MUTED, waiting: MUTED, stable: OK, could_improve: INFO, attention: WARN, problem: BAD, reassessing: INFO }
const SEVERITY_TONE: Record<Severity, string> = { low: MUTED, medium: WARN, high: HIGH, critical: BAD }
const COMPARISON_TONE: Record<ComparisonResult, string> = { regression: BAD, persistent: HIGH, partial: WARN, resolved: OK, inconclusive: MUTED }
const MONITOR_TONE: Record<MonitorState, string> = { disabled: MUTED, collecting: INFO, monitoring: OK, analyzing: INFO, paused: WARN }

const BASE = "shrink-0 gap-1 whitespace-nowrap"

export const RunStatusBadge = ({ status }: { status: RunStatus }) => (
    <Badge variant="outline" className={cn(BASE, STATUS_TONE[status])}>
        {isActiveStatus(status) && <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden />}
        {RUN_STATUS_LABELS[status]}
    </Badge>
)

/** Só as análises de teste levam a marca: sem ela, a origem é a produção. */
export const OriginBadge = ({ origin: { projectName, sha } }: { origin: Pick<TestOriginDto, "projectName" | "sha"> }) => (
    <Badge variant="outline" className="max-w-full gap-1 border-transparent bg-(--chart-info-2)/15 text-foreground">
        <FlaskConical className="h-3 w-3 shrink-0" aria-hidden />
        <span className="truncate">
            {RUN_ORIGIN_LABELS.test}: {projectName} <span className="font-mono">{sha.slice(0, 7)}</span>
        </span>
    </Badge>
)

export const HealthBadge = ({ state }: { state: HealthState }) => (
    <Badge variant="outline" className={cn(BASE, HEALTH_TONE[state])}>
        {HEALTH_LABELS[state]}
    </Badge>
)

export const SeverityBadge = ({ severity }: { severity: Severity }) => (
    <Badge variant="outline" className={cn(BASE, SEVERITY_TONE[severity])}>
        Gravidade {SEVERITY_LABELS[severity].toLowerCase()}
    </Badge>
)

export const ConfidenceBadge = ({ confidence }: { confidence: Confidence }) => (
    <Badge variant="outline" className={cn(BASE, MUTED)}>
        Confiança {CONFIDENCE_LABELS[confidence].toLowerCase()}
    </Badge>
)

export const ComparisonBadge = ({ result }: { result: ComparisonResult }) => (
    <Badge variant="outline" className={cn(BASE, COMPARISON_TONE[result])}>
        {COMPARISON_LABELS[result]}
    </Badge>
)

export const MonitorBadge = ({ state }: { state: MonitorState }) => (
    <Badge variant="outline" className={cn(BASE, MONITOR_TONE[state])}>
        {state === "analyzing" && <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden />}
        {MONITOR_STATE_LABELS[state]}
    </Badge>
)
