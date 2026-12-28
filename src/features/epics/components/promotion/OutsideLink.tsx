import { ExternalLink } from "lucide-react"

export function OutsideLink({ href, children }: { href: string; children: string }) {
    return (
        <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
            {children} <ExternalLink className="h-3 w-3 shrink-0" aria-hidden />
        </a>
    )
}
