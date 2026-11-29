import { TAB_PARAM } from "@nandobfer/integracoes/react"

/** Botão da aba `tab` na página da integração aberta (`IntegrationTabs` da lib: `id="integration-tab-<aba>"`). */
function integrationTabButton(tab: string): HTMLButtonElement | null {
    const button = document.getElementById(`integration-tab-${tab}`)
    return button instanceof HTMLButtonElement && button.getAttribute("role") === "tab" ? button : null
}

/**
 * Navega para uma aba da central (`/integracoes/...?aba=<aba>`, OPE-229). Já estando na mesma página,
 * pede a aba pelo próprio botão dela: passa pelo `requestTab` da lib, que, com alterações não salvas,
 * abre "Descartar alterações?" e mantém a aba e a URL atuais até confirmar. Em outra página (ou sem o
 * botão da aba na tela), navega normalmente.
 */
export function navigateToIntegrationTab(href: string, push: (href: string) => void): void {
    const target = new URL(href, window.location.origin)
    const tab = target.searchParams.get(TAB_PARAM)
    if (tab && target.pathname === window.location.pathname) {
        const button = integrationTabButton(tab)
        if (button) {
            button.click()
            return
        }
    }
    push(href)
}
