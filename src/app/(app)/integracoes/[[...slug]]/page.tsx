import { notFound, redirect } from "next/navigation"
import { integrationsRegistry } from "@/features/integrations/registry/definitions"
import { IntegrationsCentralPage } from "@/features/integrations/components/IntegrationsCentralPage"

/**
 * Central de integrações inteira (`/integracoes`, `/integracoes/<id>`, `/integracoes/provedores-ia/<provedor>`,
 * `/integracoes/clientes/<cliente>`...): o registro resolve a página, os caminhos legados e os redirecionamentos. Os
 * caminhos antigos dos provedores de IA (`/integracoes/ia/<provedor>` e `ia/custom-<slug>`, antes da OPE-230) vão para
 * `provedores-ia/...` mantendo a query (ex.: `?aba=consumo`). Provedores customizados são resolvidos no navegador.
 */
export default async function IntegracoesPage({ params, searchParams }: { params: Promise<{ slug?: string[] }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
    const { slug = [] } = await params
    const match = integrationsRegistry.match(slug)
    if (match?.kind === "redirect") redirect(withQuery(match.to, await searchParams))
    if (!match) notFound()
    return <IntegrationsCentralPage slug={slug} />
}

function withQuery(path: string, query: Record<string, string | string[] | undefined>): string {
    const search = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) search.append(key, item)
    const text = search.toString()
    return text ? `${path}?${text}` : path
}
