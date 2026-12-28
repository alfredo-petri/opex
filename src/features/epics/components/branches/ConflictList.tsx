import { BRANCHES_LIST } from "./branches-layout"

/** `null` = a lista não pôde ser lida; vazia = sem conflito. */
export function ConflictList({ files }: { files: string[] | null }) {
    if (files === null) return <p className="text-xs text-muted-foreground">A lista de arquivos em conflito não está disponível: confira no GitHub.</p>
    if (!files.length) return null
    return (
        <div className="space-y-1">
            <p className="text-xs text-warning">
                {files.length} {files.length === 1 ? "arquivo em conflito" : "arquivos em conflito"}
            </p>
            <ul aria-label="Arquivos em conflito" className={`${BRANCHES_LIST} max-h-40 overflow-y-auto font-mono`}>
                {files.map((file) => (
                    <li key={file} className="break-all">
                        {file}
                    </li>
                ))}
            </ul>
        </div>
    )
}
