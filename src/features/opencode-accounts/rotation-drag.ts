import { closestCenter, type Announcements, type ClientRect, type CollisionDetection, type Modifier } from "@dnd-kit/core"
import { arrayMove } from "@dnd-kit/sortable"
import type { OpencodeAccountDto } from "./types"

/** Nova ordem depois de soltar `activeId` sobre `overId`; `null` quando nada muda. */
export function reorderedIds(ids: readonly string[], activeId: string, overId: string | null): string[] | null {
    if (!overId || activeId === overId) return null
    const from = ids.indexOf(activeId)
    const to = ids.indexOf(overId)
    if (from < 0 || to < 0) return null
    return arrayMove([...ids], from, to)
}

/** Contas na ordem `order` (ids ausentes seguem no fim, na ordem atual). */
export function orderAccounts(accounts: readonly OpencodeAccountDto[], order: readonly string[]): OpencodeAccountDto[] {
    const position = new Map(order.map((id, index) => [id, index]))
    return [...accounts].sort((a, b) => (position.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (position.get(b.id) ?? Number.MAX_SAFE_INTEGER))
}

/** Posição (1, 2, …) de cada conta em uso na rotação, na ordem da lista; as fora de uso não têm posição. */
export function rotationPositions(accounts: readonly OpencodeAccountDto[]): Map<string, number> {
    const positions = new Map<string, number>()
    for (const account of accounts) if (account.inRotation) positions.set(account.id, positions.size + 1)
    return positions
}

interface Rect {
    top: number
    bottom: number
}

/** Deslocamento vertical que mantém `rect` dentro de `bounds` (o item não sai da lista). */
export function clampOffsetY(y: number, rect: Rect | null, bounds: Rect | null): number {
    if (!rect || !bounds) return y
    if (rect.top + y < bounds.top) return bounds.top - rect.top
    if (rect.bottom + y > bounds.bottom) return bounds.bottom - rect.bottom
    return y
}

/** O ponteiro está fora da área das contas (a união dos retângulos dos itens, que é a lista)? */
export function pointerOutsideList(pointer: { x: number; y: number }, rects: Iterable<ClientRect>): boolean {
    let top = Infinity
    let bottom = -Infinity
    let left = Infinity
    let right = -Infinity
    for (const rect of rects) {
        top = Math.min(top, rect.top)
        bottom = Math.max(bottom, rect.bottom)
        left = Math.min(left, rect.left)
        right = Math.max(right, rect.right)
    }
    if (top === Infinity) return true
    return pointer.y < top || pointer.y > bottom || pointer.x < left || pointer.x > right
}

/**
 * Colisão da lista: com mouse ou toque, soltar com o ponteiro fora da lista não cai sobre conta nenhuma (o
 * arraste é cancelado), mesmo com a cópia presa aos limites; dentro dela (e no teclado, sem ponteiro), a conta
 * de centro mais próximo.
 */
export const rotationCollisionDetection: CollisionDetection = (args) => {
    if (args.pointerCoordinates && pointerOutsideList(args.pointerCoordinates, args.droppableRects.values())) return []
    return closestCenter(args)
}

/** Arraste só no eixo vertical. */
export const restrictToVerticalAxis: Modifier = ({ transform }) => ({ ...transform, x: 0 })

/** Arraste preso aos limites da lista (o `containerNodeRect` é o `<ul>` das contas). */
export const restrictToList: Modifier = ({ transform, draggingNodeRect, containerNodeRect }) => ({ ...transform, y: clampOffsetY(transform.y, draggingNodeRect, containerNodeRect) })

/**
 * O arraste pelo card só começa em eventos do próprio card no DOM: cliques dentro de um diálogo do item
 * (portal, que no React borbulha até o card) e em campos de texto não arrastam.
 */
export function shouldStartCardDrag(target: EventTarget | null, card: EventTarget | null): boolean {
    if (!(target instanceof Element) || !(card instanceof Element)) return false
    if (!card.contains(target)) return false
    return !target.closest("input, textarea, select, [contenteditable='true'], [data-no-drag]")
}

/**
 * Trava de clique depois de um arraste: ao soltar o card, o navegador ainda dispara o `click`, que não
 * deve pôr nem tirar a conta de uso. Arma no início do arraste e solta depois do evento de clique.
 */
export function createClickGuard(schedule: (release: () => void) => void = (release) => setTimeout(release, 0)) {
    let armed = false
    return {
        arm: () => {
            armed = true
        },
        release: () => schedule(() => (armed = false)),
        allows: () => !armed,
    }
}

const ordinal = (position: number) => `${position}º`

/** Anúncios do leitor de tela em pt-BR (posição na lista, não na rotação). */
export function rotationAnnouncements(ids: readonly string[], labelOf: (id: string) => string): Announcements {
    const position = (id: string | number) => ids.indexOf(String(id)) + 1
    const total = () => ids.length
    const name = (id: string | number) => `Conta ${labelOf(String(id))}`
    return {
        onDragStart: ({ active }) => `${name(active.id)} levantada, posição ${position(active.id)} de ${total()}.`,
        onDragOver: ({ active, over }) => (over ? `${name(active.id)} sobre a posição ${position(over.id)} de ${total()}.` : `${name(active.id)} fora da lista.`),
        onDragEnd: ({ active, over }) => (over ? `${name(active.id)} movida para a posição ${position(over.id)} (${ordinal(position(over.id))}).` : `${name(active.id)} solta fora da lista; a ordem não mudou.`),
        onDragCancel: ({ active }) => `Arraste cancelado. ${name(active.id)} voltou para a posição ${position(active.id)}.`,
    }
}

export const ROTATION_DRAG_INSTRUCTIONS = "Para mudar a ordem, pressione Espaço ou Enter no puxador, use as setas para cima e para baixo e pressione Espaço ou Enter de novo para soltar. Esc cancela."
