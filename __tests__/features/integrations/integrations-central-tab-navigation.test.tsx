/** @vitest-environment happy-dom */

import { cleanup, renderHook } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ search: "aba=agente-opex" }))

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(mocks.search) }))
vi.mock("@nandobfer/integracoes/react", () => ({ IntegrationsCentral: () => null }))

import { INTEGRATION_TAB_CHANGE_EVENT, useIntegrationTabSoftNavigation } from "@/features/integrations/components/IntegrationsCentralPage"

afterEach(() => cleanup())

describe("central de integrações — aba pela navegação do Next (OPE-229)", () => {
    it("mudar só a consulta (?aba=) avisa a aba da lib para reler a URL", () => {
        const listener = vi.fn()
        window.addEventListener(INTEGRATION_TAB_CHANGE_EVENT, listener)
        const { rerender } = renderHook(() => useIntegrationTabSoftNavigation())
        expect(listener).toHaveBeenCalledTimes(1)

        mocks.search = "aba=agente-maddox"
        rerender()
        expect(listener).toHaveBeenCalledTimes(2)

        // Renderizar de novo com a mesma consulta não repete o aviso.
        rerender()
        expect(listener).toHaveBeenCalledTimes(2)
        window.removeEventListener(INTEGRATION_TAB_CHANGE_EVENT, listener)
    })

    it("o evento é o mesmo que o useIntegrationTab da lib escuta", async () => {
        const { readFileSync } = await import("node:fs")
        const { createRequire } = await import("node:module")
        const require = createRequire(import.meta.url)
        const entry = require.resolve("@nandobfer/integracoes/react")
        const source = readFileSync(entry.replace(/index\.js$/, "central/tabs/useIntegrationTab.js"), "utf8")
        expect(source).toContain(`"${INTEGRATION_TAB_CHANGE_EVENT}"`)
    })
})
