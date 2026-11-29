/** @vitest-environment happy-dom */
import { describe, expect, it } from "vitest"
import { clampOffsetY, createClickGuard, pointerOutsideList, rotationCollisionDetection, orderAccounts, reorderedIds, restrictToVerticalAxis, rotationAnnouncements, rotationPositions, shouldStartCardDrag } from "@/features/opencode-accounts/rotation-drag"
import type { OpencodeAccountDto } from "@/features/opencode-accounts/types"

const account = (id: string, inRotation = true): OpencodeAccountDto => ({ id, label: id.toUpperCase(), method: "oauth", active: false, needsAuth: null, inRotation, cooldown: null })

describe("arrastar as contas da rotação (OPE-224)", () => {
    it("soltar sobre outra conta gera a nova ordem; no mesmo lugar ou fora da lista, nada muda", () => {
        expect(reorderedIds(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"])
        expect(reorderedIds(["a", "b", "c"], "a", "c")).toEqual(["b", "c", "a"])
        expect(reorderedIds(["a", "b", "c"], "a", "a")).toBeNull()
        expect(reorderedIds(["a", "b", "c"], "a", null)).toBeNull()
        expect(reorderedIds(["a", "b"], "x", "a")).toBeNull()
    })

    it("aplica uma ordem às contas, com as desconhecidas no fim", () => {
        expect(orderAccounts([account("a"), account("b"), account("c")], ["c", "a"]).map((item) => item.id)).toEqual(["c", "a", "b"])
    })

    it("a posição na rotação conta só as contas em uso, na ordem da lista", () => {
        const positions = rotationPositions([account("a", false), account("b"), account("c", false), account("d")])
        expect([...positions]).toEqual([
            ["b", 1],
            ["d", 2],
        ])
        expect(positions.has("a")).toBe(false)
    })

    it("o arraste fica no eixo vertical e dentro da lista", () => {
        const args = { transform: { x: 40, y: 10, scaleX: 1, scaleY: 1 } } as Parameters<typeof restrictToVerticalAxis>[0]
        expect(restrictToVerticalAxis(args)).toEqual({ x: 0, y: 10, scaleX: 1, scaleY: 1 })
        const rect = { top: 100, bottom: 160 }
        const list = { top: 50, bottom: 300 }
        expect(clampOffsetY(20, rect, list)).toBe(20)
        expect(clampOffsetY(-200, rect, list)).toBe(-50)
        expect(clampOffsetY(500, rect, list)).toBe(140)
        expect(clampOffsetY(500, null, list)).toBe(500)
    })

    it("com o ponteiro fora da lista não há colisão; dentro dela e no teclado, a conta mais próxima", () => {
        const box = (top: number) => ({ top, bottom: top + 60, left: 0, right: 400, width: 400, height: 60 })
        const rects = new Map([
            ["a", box(0)],
            ["b", box(70)],
        ])
        expect(pointerOutsideList({ x: 100, y: 100 }, rects.values())).toBe(false)
        expect(pointerOutsideList({ x: 100, y: 200 }, rects.values())).toBe(true)
        expect(pointerOutsideList({ x: 500, y: 10 }, rects.values())).toBe(true)
        expect(pointerOutsideList({ x: 0, y: 0 }, [])).toBe(true)
        const containers = ["a", "b"].map((id) => ({ id, key: id, data: { current: undefined }, disabled: false, node: { current: null }, rect: { current: rects.get(id)! } }))
        const args = { active: { id: "a" }, collisionRect: box(130), droppableRects: rects, droppableContainers: containers } as unknown as Parameters<typeof rotationCollisionDetection>[0]
        expect(rotationCollisionDetection({ ...args, pointerCoordinates: { x: 100, y: 300 } })).toEqual([])
        expect(rotationCollisionDetection({ ...args, pointerCoordinates: { x: 100, y: 100 } })[0]?.id).toBe("b")
        expect(rotationCollisionDetection({ ...args, pointerCoordinates: null })[0]?.id).toBe("b")
    })

    it("só arrasta por eventos do próprio card, fora de campos de texto", () => {
        const card = document.createElement("li")
        const inner = document.createElement("span")
        const input = document.createElement("input")
        card.append(inner, input)
        const portal = document.createElement("div")
        expect(shouldStartCardDrag(inner, card)).toBe(true)
        expect(shouldStartCardDrag(input, card)).toBe(false)
        // Diálogo do item em portal: no React o evento borbulha até o card, mas no DOM está fora dele.
        expect(shouldStartCardDrag(portal, card)).toBe(false)
    })

    it("o clique logo depois de soltar é ignorado e volta a valer em seguida", () => {
        let release: (() => void) | null = null
        const guard = createClickGuard((fn) => (release = fn))
        expect(guard.allows()).toBe(true)
        guard.arm()
        expect(guard.allows()).toBe(false)
        guard.release()
        expect(guard.allows()).toBe(false)
        release!()
        expect(guard.allows()).toBe(true)
    })

    it("anuncia o arraste em pt-BR", () => {
        const announcements = rotationAnnouncements(["a", "b", "c"], (id) => id.toUpperCase())
        const active = { id: "c" } as never
        expect(announcements.onDragStart({ active })).toBe("Conta C levantada, posição 3 de 3.")
        expect(announcements.onDragEnd({ active, over: { id: "a" } } as never)).toBe("Conta C movida para a posição 1 (1º).")
        expect(announcements.onDragEnd({ active, over: null } as never)).toBe("Conta C solta fora da lista; a ordem não mudou.")
        expect(announcements.onDragCancel({ active, over: null } as never)).toBe("Arraste cancelado. Conta C voltou para a posição 3.")
    })
})
