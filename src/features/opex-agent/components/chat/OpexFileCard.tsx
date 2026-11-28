"use client"

import { useState } from "react"
import { motion, useReducedMotion } from "framer-motion"
import { toast } from "sonner"
import { Download, FileText, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { withBasePath } from "@/lib/base-path"
import { fileCardDetails, type AgentFileCardRef } from "@/features/agent-documents/chat-files"
import { useAgentFileDownload } from "../../hooks/useAgentFileDownload"

/**
 * Cartão do arquivo entregue na conversa (OPE-222, porte do `AssistantFileCard` do ZC-30): nome, tamanho e páginas,
 * com Baixar. O download pede a URL assinada à rota autenticada na hora do clique; nenhum link fica no chat. Com
 * prévia PNG, a miniatura vem da rota do dono e cai para o ícone se não carregar.
 */
export function OpexFileCard({ file }: { file: AgentFileCardRef }) {
    const reduceMotion = useReducedMotion() ?? false
    const { download, downloading } = useAgentFileDownload(file)
    const [thumbFailed, setThumbFailed] = useState(false)
    const details = fileCardDetails(file)
    const thumbnail = file.previaId && !thumbFailed ? withBasePath(`/api/agent-files/${file.previaId}/thumbnail`) : null
    const handleDownload = async () => {
        try {
            const result = await download()
            if (result.error) throw result.error
        } catch {
            toast.error("Não consegui preparar o download agora. Tente novamente em instantes.")
        }
    }
    return (
        <motion.div
            initial={reduceMotion ? undefined : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="flex items-center gap-2.5 rounded-lg border border-primary/30 bg-primary/5 px-2.5 py-2"
            data-testid="opex-file-card"
        >
            {thumbnail ? (
                // eslint-disable-next-line @next/next/no-img-element -- rota autenticada que redireciona à URL assinada (sem otimização do Next).
                <img src={thumbnail} alt="" loading="lazy" className="h-11 w-8 shrink-0 rounded-sm border border-border object-cover object-top" onError={() => setThumbFailed(true)} data-testid="opex-file-card-thumbnail" />
            ) : (
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary" aria-hidden>
                    <FileText className="h-4 w-4" />
                </span>
            )}
            <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-foreground" title={file.nome}>
                    {file.nome}
                </span>
                <span className="block text-[11px] text-muted-foreground">{details}</span>
            </span>
            <Button type="button" size="sm" variant="outline" className="h-7 shrink-0 gap-1 px-2 text-[11px]" disabled={downloading} onClick={() => void handleDownload()}>
                {downloading ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : <Download className="h-3 w-3" aria-hidden />}
                Baixar
            </Button>
        </motion.div>
    )
}
