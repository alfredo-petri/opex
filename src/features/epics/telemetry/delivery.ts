import { composeEnvs, type IsolationConfig } from "../branches/isolation"
import { TELEMETRY_ENV, TELEMETRY_ENV_PREFIX, TEST_TELEMETRY_VERSION } from "./contract"

export interface EnvVariable {
    key: string
    value: string
}

/** O que o Compose lê durante o build, no lugar da configuração: um campo que exige a variável (`${X:?}`) precisa de algum valor. */
export const BUILD_PLACEHOLDERS: readonly EnvVariable[] = [
    { key: TELEMETRY_ENV.url, value: "https://telemetria.invalid" },
    { key: TELEMETRY_ENV.token, value: "indisponivel-no-build" },
    { key: TELEMETRY_ENV.version, value: String(TEST_TELEMETRY_VERSION) },
]

export interface TelemetryDelivery {
    /** Algum serviço recebe a credencial ao rodar. */
    delivered: boolean
    /** A credencial iria para a imagem ou para o navegador. */
    exposed: boolean
}

interface BuildContexts {
    context?: string
    additional_contexts?: Record<string, string>
}

/** O contexto do build alcança a pasta em que a credencial espera? */
const buildSees = (config: IsolationConfig, directory: string) =>
    Object.values(config.services ?? {}).some((service) => {
        const { context, additional_contexts: extra } = ((service as { build?: BuildContexts | null }).build ?? {}) as BuildContexts
        return [context, ...Object.values(extra ?? {})].some((path) => path?.startsWith("/") && `${directory}/`.startsWith(`${path.replace(/\/+$/, "")}/`))
    })

/** Confere, no Compose final, para onde vai a configuração da telemetria (OPE-293). `secretDir` guarda a credencial durante o build. */
export function telemetryDelivery(config: IsolationConfig, variables: readonly EnvVariable[], secretDir: string): TelemetryDelivery {
    const valueOf = (name: string) => variables.find((item) => item.key === name)?.value
    const [token, url] = [valueOf(TELEMETRY_ENV.token), valueOf(TELEMETRY_ENV.url)]
    const carries = (value: string) => [token, url].some((secret) => secret !== undefined && value.includes(secret))
    const { runtime, build } = composeEnvs(config)
    const inBuild = build.some((env) => Object.entries(env).some(([key, value]) => key.startsWith(TELEMETRY_ENV_PREFIX) || carries(value)))
    const inBrowser = runtime.some((env) => Object.entries(env).some(([key, value]) => key.startsWith("NEXT_PUBLIC_") && carries(value)))
    return { delivered: token !== undefined && runtime.some((env) => env[TELEMETRY_ENV.token] === token), exposed: inBuild || inBrowser || buildSees(config, secretDir) }
}
