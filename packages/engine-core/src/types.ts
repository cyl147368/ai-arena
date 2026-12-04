export type JSONSchema = Record<string, unknown>

export interface PlayerMeta {
  id: string
  name: string
  model?: string
  isBot?: boolean
}

export interface GameConfig {
  seed: number
  mapId?: string
  durationSeconds?: number
  decisionIntervalMs?: number
  extra?: Record<string, unknown>
}

export interface GameEvent {
  tick: number
  type: string
  actorId?: string
  targetId?: string
  message?: string
  data?: Record<string, unknown>
}

export interface GameResult {
  playerId: string
  name: string
  rank: number
  kills: number
  deaths: number
  survivalMs: number
  score: number
}

export interface ReplayActionRecord<TAction = unknown> {
  tick: number
  playerId: string
  action: TAction
}

export interface ReplayData<TAction = unknown> {
  version: 1
  gameId: string
  createdAt: string
  config: GameConfig
  players: PlayerMeta[]
  actions: ReplayActionRecord<TAction>[]
  results: GameResult[]
}
