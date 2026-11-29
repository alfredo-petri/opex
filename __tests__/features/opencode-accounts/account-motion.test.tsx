/** @vitest-environment happy-dom */

import React from "react"
import { cleanup, render } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { framerMotionMock } from "../../helpers/framer-motion"
import type { OpencodeAuthProviderDto } from "@/features/opencode-accounts/types"

/** Selos e arraste das contas (OPE-224): animação só sem movimento reduzido. */
const motionState = vi.hoisted(() => ({ reduce: false, recorded: [] as { tag: string; props: Record<string, unknown> }[] }))
vi.mock("framer-motion", () => {
    const base = framerMotionMock()
    const recording = new Proxy(
        {},
        {
            get: (_, tag: string) =>
                function Motion(props: Record<string, unknown>) {
                    motionState.recorded.push({ tag, props })
                    const rest = { ...props }
                    delete rest.animate
                    delete rest.initial
                    delete rest.exit
                    delete rest.transition
                    delete rest.layout
                    const Inner = (base.motion as Record<string, React.FC<Record<string, unknown>>>)[tag]!
                    return <Inner {...rest} />
                },
        },
    )
    return { ...base, motion: recording, useReducedMotion: () => motionState.reduce }
})
vi.mock("@dnd-kit/sortable", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@dnd-kit/sortable")>()
    return { ...actual, useSortable: (args: { id: string }) => ({ ...actual.useSortable(args), transition: "transform 200ms ease" }) }
})
vi.mock("@/features/opencode-accounts/hooks/useOpencodeAccounts", () => {
    const idle = { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }
    return { useActivateOpencodeAccount: () => idle, useToggleOpencodeAccount: () => idle, useReorderOpencodeAccounts: () => idle, useRemoveOpencodeAccount: () => idle, useRenameOpencodeAccount: () => idle }
})

import { AccountRotationList } from "@/features/opencode-accounts/components/AccountRotationList"

const NOW = Date.UTC(2026, 10, 28, 18, 0, 0)
const row: OpencodeAuthProviderDto = {
    id: "anthropic",
    name: "Anthropic",
    providers: [],
    methods: [],
    envNames: [],
    accounts: [{ id: "cred_a", label: "Pessoal", method: "key", active: true, needsAuth: null, inRotation: true, cooldown: { until: NOW + 60_000, source: "default" } }],
    envConnections: [],
    activeAccountId: "cred_a",
    connected: true,
    rotation: { available: true, reason: null },
}

const badges = () => motionState.recorded.filter((item) => item.props["data-slot"] === "cooldown-motion" || item.props["data-slot"] === "current-motion")
const sortableItem = () => document.querySelector<HTMLLIElement>("li[data-account-id]")!
/** Regressão (OPE-224): o transform do dnd-kit no `motion.*` era descartado pelo Framer Motion e o card não se movia. */
const motionCards = () => motionState.recorded.filter((item) => typeof item.props.className === "string" && item.props.className.startsWith("group relative rounded-lg border"))

afterEach(() => {
    cleanup()
    motionState.recorded = []
})

describe("animações das contas da rotação", () => {
    it("sem movimento reduzido: selos entram com escala e o item desliza ao reordenar", () => {
        motionState.reduce = false
        render(<AccountRotationList row={row} now={NOW} />)
        expect(badges().length).toBeGreaterThanOrEqual(2)
        for (const badge of badges()) expect(badge.props.initial).toEqual({ scale: 0.8, opacity: 0 })
        expect(sortableItem().style.transition).toBe("transform 200ms ease")
        expect(motionCards().length).toBeGreaterThan(0)
        for (const card of motionCards()) {
            expect(card.tag).toBe("div")
            expect(card.props.style).toBeUndefined()
        }
    })

    it("com movimento reduzido: selos sem animação de entrada e sem transição do arraste", () => {
        motionState.reduce = true
        render(<AccountRotationList row={row} now={NOW} />)
        expect(badges().length).toBeGreaterThanOrEqual(2)
        for (const badge of badges()) {
            expect(badge.props.initial).toBe(false)
            expect(badge.props.exit).toEqual({ opacity: 0 })
        }
        expect(sortableItem().style.transition).toBe("")
    })
})
