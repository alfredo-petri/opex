import { composeEnvs, type IsolationConfig } from "../branches/isolation"
import { TELEMETRY_ENV, TELEMETRY_ENV_PREFIX } from "./contract"

export interface EnvVariable {
    key: string
    value: string
}

export interface TelemetryDelivery {
    /** Algum serviço recebe a credencial ao rodar. */
    delivered: boolean
    /** A credencial iria para a imagem ou para o navegador. */
    exposed: boolean
}

/** Confere, no Compose final, para onde vai a configuração da telemetria (OPE-293). */
export function telemetryDelivery(config: IsolationConfig, variables: readonly EnvVariable[]): TelemetryDelivery {
    const valueOf = (name: string) => variables.find((item) => item.key === name)?.value
    const [token, url] = [valueOf(TELEMETRY_ENV.token), valueOf(TELEMETRY_ENV.url)]
    const carries = (value: string) => [token, url].some((secret) => secret !== undefined && value.includes(secret))
    const { runtime, build } = composeEnvs(config)
    const inBuild = build.some((env) => Object.entries(env).some(([key, value]) => key.startsWith(TELEMETRY_ENV_PREFIX) || carries(value)))
    const inBrowser = runtime.some((env) => Object.entries(env).some(([key, value]) => key.startsWith("NEXT_PUBLIC_") && carries(value)))
    return { delivered: token !== undefined && runtime.some((env) => env[TELEMETRY_ENV.token] === token), exposed: inBuild || inBrowser }
}
