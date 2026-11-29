"use client"

import { Suspense, useEffect } from "react"
import { useSearchParams } from "next/navigation"
import { IntegrationsCentral } from "@nandobfer/integracoes/react"

/**
 * Evento que a aba da central (`useIntegrationTab` da lib) escuta para reler `?aba=` da URL. A lib só
 * escuta `popstate` e esse evento; o `router.push` do Next (ex.: botão de configurações de um agente
 * na sidebar, OPE-229) usa `pushState`, que não dispara nenhum dos dois.
 */
export const INTEGRATION_TAB_CHANGE_EVENT = "integration-tab-change"

/** Navegação do Next que muda só a consulta (`/integracoes/ia?aba=…` estando já na página) troca a aba. */
export function useIntegrationTabSoftNavigation() {
    const search = useSearchParams()?.toString() ?? ""
    useEffect(() => {
        window.dispatchEvent(new Event(INTEGRATION_TAB_CHANGE_EVENT))
    }, [search])
}

function IntegrationsCentralRoute({ slug }: { slug: string[] }) {
    useIntegrationTabSoftNavigation()
    return <IntegrationsCentral slug={slug} />
}

/** Página da central (a lista, a página de cada integração e as páginas próprias dos adaptadores). */
export function IntegrationsCentralPage({ slug }: { slug: string[] }) {
    return (
        <Suspense>
            <IntegrationsCentralRoute slug={slug} />
        </Suspense>
    )
}
