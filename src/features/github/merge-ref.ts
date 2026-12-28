import { createHash } from "node:crypto"
import { getIntegrationConfig } from "@/lib/integrations/runtime"
import { htmlBaseOf } from "./logic"
import { GITHUB_TIMEOUT_MS, githubRequest } from "./client"

type MergeRef = { base: string; baseSha: string; head: string; merge: string }

/** Git receive-pack valida o valor anterior da ref sob a trava do servidor. O commit
 * de teste do PR já existe no GitHub: não há objetos para enviar no pack. */
export async function prepareMergeRef(repo: string, { base, baseSha, head, merge }: MergeRef) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[\w./-]+$/.test(base) ||
        ![baseSha, head, merge].every(sha => /^[a-f0-9]{40}$/.test(sha) && !/^0+$/.test(sha))) return null
    const commit = await githubRequest<{ sha: string; parents: { sha: string }[] }>(`/repos/${repo}/git/commits/${merge}`)
    if (commit.sha !== merge || commit.parents.length !== 2 || commit.parents[0]?.sha !== baseSha || commit.parents[1]?.sha !== head) return null

    const config = await getIntegrationConfig("github")
    const host = htmlBaseOf(config.apiUrl || "https://api.github.com")
    if (!config.token || !host.startsWith("https://")) return null
    const ref = `refs/heads/${base}`
    const command = `${baseSha} ${merge} ${ref}\0 report-status\n`
    const packet = (line: string) => (line.length + 4).toString(16).padStart(4, "0") + line
    const pack = Buffer.from("5041434b0000000200000000", "hex")
    const body = Buffer.concat([Buffer.from(packet(command) + "0000"), pack, createHash("sha1").update(pack).digest()])
    const expected = packet("unpack ok\n") + packet(`ok ${ref}\n`) + "0000"
    return async () => {
        const response = await fetch(`${host}/${repo}.git/git-receive-pack`, {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
            headers: {
                Authorization: `Basic ${Buffer.from(`x-access-token:${config.token}`).toString("base64")}`,
                "Content-Type": "application/x-git-receive-pack-request",
                Accept: "application/x-git-receive-pack-result",
            },
            body,
        })
        if (!response.ok) return false
        const status = await response.text()
        if (status === expected) return true
        // O receive-pack também usa "failed to update ref" para uma ponta antiga.
        // O chamador ainda precisa comprovar o avanço por ancestralidade.
        for (const reason of ["failed to update ref", "stale info", "incorrect old value provided"]) {
            if (status === packet("unpack ok\n") + packet(`ng ${ref} ${reason}\n`) + "0000") return "ref-conflict" as const
        }
        return false
    }
}
