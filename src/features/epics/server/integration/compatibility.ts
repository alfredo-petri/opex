import { DomainError } from "@/lib/api/route"
import { isPreviewInstance } from "@/lib/instance"
import { INTEGRATION_ERROR } from "../../integration/constants"

export function isolationBlocker(): string | null {
    if (isPreviewInstance()) return "A prévia compartilha o banco com o Opex original. Use a branch do épico no original após atualizar os executores."
    if ((process as NodeJS.Process & { opexEpicRoutesRuntime?: string }).opexEpicRoutesRuntime !== "v1") return "A proteção de rollback das branches de épico não está ativa. Atualize a imagem e o Compose de produção antes de continuar."
    return null
}

export function assertIsolationSupported() {
    const reason = isolationBlocker()
    if (reason) throw new DomainError(409, reason, INTEGRATION_ERROR.unavailable)
}
