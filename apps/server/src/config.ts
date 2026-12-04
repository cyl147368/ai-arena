export interface ServerConfig {
  port: number
  host: string
  logLevel: string
  maxRooms: number
  maxPlayersPerRoom: number
  defaultMaxPlayers: number
  decisionIntervalMs: number
  modelTimeoutMs: number
  maxModelResponseBytes: number
  allowPrivateModelUrl: boolean
}

export function loadConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    port: Number(process.env.PORT ?? 3000),
    host: process.env.HOST ?? '0.0.0.0',
    logLevel: process.env.LOG_LEVEL ?? 'info',
    maxRooms: Number(process.env.MAX_ROOMS ?? 50),
    maxPlayersPerRoom: 8,
    defaultMaxPlayers: 4,
    decisionIntervalMs: Number(process.env.DECISION_INTERVAL_MS ?? 2000),
    modelTimeoutMs: Number(process.env.MODEL_TIMEOUT_MS ?? 15000),
    maxModelResponseBytes: Number(process.env.MAX_MODEL_RESPONSE_BYTES ?? 65536),
    allowPrivateModelUrl: process.env.ALLOW_PRIVATE_MODEL_URL === 'true',
    ...overrides,
  }
}
