"use client"

import { motion, useReducedMotion } from "framer-motion"
import { ActiveItemRow } from "@/components/list/ActiveItemRow"
import { OPENCODE_METHOD_KIND_LABELS } from "../constants"
import type { OpencodeAccountDto } from "../types"
import { AccountBadges, AccountHandle } from "./AccountItemParts"

const noop = () => undefined

/** Cópia do card que acompanha o ponteiro no `DragOverlay`: levantada, com sombra; sem giro nem escala com movimento reduzido. */
export function AccountDragPreview({ account, position, now }: { account: OpencodeAccountDto; position: number | undefined; now: number }) {
    const reduce = useReducedMotion()
    return (
        <motion.div
            data-slot="account-drag-preview"
            className="pointer-events-none cursor-grabbing rounded-lg shadow-2xl shadow-primary/20 ring-1 ring-primary/40"
            initial={reduce ? false : { scale: 1, rotate: 0 }}
            animate={reduce ? undefined : { scale: 1.02, rotate: 1 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
        >
            <div aria-hidden>
                <ActiveItemRow
                    as="div"
                    label={account.label}
                    sublabel={OPENCODE_METHOD_KIND_LABELS[account.method]}
                    active={account.inRotation}
                    activatable={false}
                    activateLabel={account.label}
                    onActivate={noop}
                    leading={<AccountHandle label={account.label} position={position} decorative />}
                    badges={<AccountBadges account={account} rotation now={now} />}
                />
            </div>
        </motion.div>
    )
}
