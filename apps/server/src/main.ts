import { buildServer } from './app'

async function main() {
  const { app, config } = await buildServer()
  try {
    const address = await app.listen({ port: config.port, host: config.host })
    app.log.info(`AI Arena server listening at ${address}`)
  } catch (err) {
    app.log.error(err)
    process.exit(1)
  }
}

void main()
