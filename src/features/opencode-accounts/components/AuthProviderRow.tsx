"use client"

import { AnimatePresence, motion } from "framer-motion"
import { AlertTriangle, ChevronRight, Info, Plus, Terminal } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import type { OpencodeAuthProviderDto } from "../types"
import { AccountRotationList } from "./AccountRotationList"

interface AuthProviderRowProps {
    row: OpencodeAuthProviderDto
    expanded: boolean
    onToggle: () => void
    onAdd: () => void
    /** Relógio dos selos de cooldown (`useCooldownExpiry`). */
    now: number
}

/** Linha de um provider: conta ativa (+ as demais em uso) no resumo; expandida, as contas e o botão Adicionar conta. */
export function AuthProviderRow({ row, expanded, onToggle, onAdd, now }: AuthProviderRowProps) {
    const active = row.accounts.find((account) => account.active)
    const othersInUse = row.rotation.available ? row.accounts.filter((account) => account.inRotation && !account.active).length : 0
    const attention = row.accounts.some((account) => account.needsAuth) || row.envConnections.some((connection) => connection.needsAuth)
    const panelId = `opencode-provider-${row.id}`

    return (
        <div role="listitem">
            <button type="button" className="flex w-full items-center gap-3 px-3 py-3 text-left hover:bg-muted/40" aria-expanded={expanded} aria-controls={panelId} onClick={onToggle}>
                <motion.span animate={{ rotate: expanded ? 90 : 0 }} transition={{ duration: 0.18 }} className="inline-flex shrink-0 text-muted-foreground">
                    <ChevronRight className="h-4 w-4" aria-hidden />
                </motion.span>
                <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{row.name}</span>
                    <span className="block truncate font-mono text-[11px] text-muted-foreground">{row.id}</span>
                </span>
                {attention && <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" aria-label="Precisa autenticar de novo" />}
                {active ? (
                    <span className="flex min-w-0 max-w-[50%] shrink-0 items-center gap-1.5">
                        <Badge variant="secondary" className="min-w-0 truncate font-normal" title={`Conta ativa: ${active.label}`}>
                            {active.label}
                        </Badge>
                        {othersInUse > 0 ? <span className="shrink-0 text-xs text-muted-foreground" title="Outras contas em uso na rotação">+{othersInUse} em uso</span> : null}
                    </span>
                ) : row.envConnections.length > 0 ? (
                    <Badge variant="outline" className="font-normal">
                        Variável de ambiente
                    </Badge>
                ) : (
                    <span className="shrink-0 text-xs text-muted-foreground">{row.connected ? "Nenhuma conta selecionada" : "Não conectado"}</span>
                )}
            </button>
            <AnimatePresence initial={false}>
                {expanded && (
                    <motion.div id={panelId} initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2, ease: "easeOut" }} className="overflow-hidden">
                        <div className="space-y-3 border-t bg-muted/20 px-3 py-3">
                            {row.providers.length > 0 && <p className="text-xs text-muted-foreground">Usado por: {row.providers.join(", ")}</p>}
                            {row.accounts.length === 0 ? (
                                <p className="text-sm text-muted-foreground">Nenhuma conta salva neste provider.</p>
                            ) : (
                                <>
                                    <p className={cn("flex items-start gap-1.5 text-xs", row.rotation.available ? "text-muted-foreground" : "text-warning")} data-slot="rotation-hint">
                                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                                        {row.rotation.available ? "Arraste para ordenar. Só as contas em uso entram na rotação do 429, nessa ordem; a ativa é a que o OpenCode usa agora." : row.rotation.reason}
                                    </p>
                                    <AccountRotationList row={row} now={now} />
                                </>
                            )}
                            {row.envConnections.map((connection) => (
                                <p key={connection.name} className={cn("flex items-center gap-2 text-xs", connection.needsAuth ? "text-destructive" : "text-muted-foreground")}>
                                    <Terminal className="h-3.5 w-3.5 shrink-0" aria-hidden />
                                    Via variável de ambiente <code className="font-mono">{connection.name}</code> na máquina do OpenCode
                                    {connection.needsAuth ? ` — ${connection.needsAuth}` : ""}
                                </p>
                            ))}
                            {row.methods.length > 0 ? (
                                <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={onAdd}>
                                    <Plus className="h-4 w-4" aria-hidden />
                                    Adicionar conta
                                </Button>
                            ) : (
                                <p className="text-xs text-muted-foreground">
                                    {row.envNames.length > 0 ? `Este provider só se conecta por variável de ambiente (${row.envNames.join(", ")}).` : "O OpenCode não oferece login para este provider."}
                                </p>
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    )
}
