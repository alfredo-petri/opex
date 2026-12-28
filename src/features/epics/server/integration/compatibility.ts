import { DomainError } from "@/lib/api/route"
import { isPreviewInstance } from "@/lib/instance"
import { INTEGRATION_ERROR } from "../../integration/constants"

// A prévia compartilha as mesas com executores que podem ignorar gitRoute.
// Sem confirmação de compatibilidade de todos eles, só o original pode operar a rota.
export function assertIsolationSupported() {
    if (isPreviewInstance()) throw new DomainError(409,
        "A prévia compartilha o banco com o Opex original. Use a branch do épico no original após atualizar os executores.",
        INTEGRATION_ERROR.unavailable)
}
