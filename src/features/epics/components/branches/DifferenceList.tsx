"use client"

import { Disclosure } from "@/components/ui/disclosure"
import type { BranchDifferenceDto } from "../../branches/types"
import { OutsideLink } from "../promotion/OutsideLink"
import { BRANCHES_LIST } from "./branches-layout"

/** Commits de um dos sentidos da comparação, recolhidos até a pessoa abrir. */
export function DifferenceList({ label, difference, defaultOpen }: { label: string; difference: BranchDifferenceDto; defaultOpen?: boolean }) {
    const { total, commits, partial } = difference
    if (!total) return <p className="text-xs text-muted-foreground">{label}: nada</p>
    return (
        <Disclosure label={`${label}: ${total} ${total === 1 ? "commit" : "commits"}`} defaultOpen={defaultOpen}>
            <ul aria-label={label} className={`${BRANCHES_LIST} max-h-48 overflow-y-auto`}>
                {commits.map((commit) => (
                    <li key={commit.sha} className="flex min-w-0 items-baseline gap-2">
                        <span className="shrink-0 font-mono">
                            <OutsideLink href={commit.url}>{commit.sha.slice(0, 7)}</OutsideLink>
                        </span>
                        <span className="min-w-0 break-words">{commit.title}</span>
                    </li>
                ))}
                {(partial || total > commits.length) && <li className="text-muted-foreground">O GitHub não devolveu a lista inteira.</li>}
            </ul>
        </Disclosure>
    )
}
