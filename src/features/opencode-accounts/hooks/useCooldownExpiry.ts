"use client"

import { useEffect, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import type { OpencodeAuthProviderDto } from "../types"
import { OPENCODE_ACCOUNTS_QUERY_KEY } from "./useOpencodeAccounts"

/** Próximo fim de cooldown depois de `now` entre as contas, ou `null`. */
export function nextCooldownEnd(rows: readonly OpencodeAuthProviderDto[], now: number): number | null {
    let next: number | null = null
    for (const row of rows) for (const account of row.accounts) if (account.cooldown && account.cooldown.until > now && (next === null || account.cooldown.until < next)) next = account.cooldown.until
    return next
}

/**
 * Relógio dos selos de cooldown: devolve o "agora" e o renova quando o próximo cooldown termina, para o
 * selo sumir na hora; ao mesmo tempo relê as contas (a ativa pode ter mudado com o fim do cooldown).
 */
export function useCooldownExpiry(rows: readonly OpencodeAuthProviderDto[]): number {
    const queryClient = useQueryClient()
    const [now, setNow] = useState(() => Date.now())
    const next = nextCooldownEnd(rows, now)
    useEffect(() => {
        if (next === null) return
        const timer = setTimeout(() => {
            setNow(Date.now())
            void queryClient.invalidateQueries({ queryKey: OPENCODE_ACCOUNTS_QUERY_KEY })
        }, Math.max(0, next - Date.now()) + 250)
        return () => clearTimeout(timer)
    }, [next, queryClient])
    return now
}
