import { Pause, Play, RotateCcw, type LucideIcon } from "lucide-react"
import type { EpicExecutionState } from "@/lib/db/models/Epic"
import type { ExecutionActionId } from "../../execution/actions"

export const EXECUTION_ACTION_ICONS: Record<ExecutionActionId, LucideIcon> = {
    "start-available": Play,
    "start-epic": Play,
    "pause-epic": Pause,
    "resume-epic": Play,
    "reopen-epic": RotateCcw,
}

export const EXECUTION_STATE_DOTS: Record<EpicExecutionState, string> = { idle: "bg-muted-foreground", running: "bg-success", paused: "bg-warning" }
