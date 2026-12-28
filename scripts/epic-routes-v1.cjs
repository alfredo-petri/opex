// O comando do Compose sozinho não protege contra um deploy que substitui o
// próprio Compose. Exija também o preload do .env persistente do servidor.
if (process.env.NODE_OPTIONS?.split(/\s+/).includes(`--require=${__filename}`)) {
    process.opexEpicRoutesRuntime = "v1"
}
