import type { GameResult, PlayerMeta, ReplayData } from '@ai-arena/engine-core'

export interface RoomSummary {
  roomId: string
  gameId: string
  mapId: string
  status: 'waiting' | 'playing' | 'finished'
  intentMode: 'window' | 'immediate'
  playerCount: number
  maxPlayers: number
  spectatorCount: number
  players: PlayerMeta[]
  createdAt: number
  results?: GameResult[]
  hasReplay: boolean
}

export interface JoinRequest {
  playerName: string
  modelConfig: {
    baseUrl: string
    apiKey: string
    model: string
  }
  room?: string
  mapId?: string
  maxPlayers?: number
  durationSeconds?: number
  intentMode?: 'window' | 'immediate'
  fillWithBots?: boolean
  verifyOnJoin?: boolean
}

export interface CustomBattleParticipantInput {
  playerName?: string
  isBot?: boolean
  modelConfig?: {
    baseUrl: string
    apiKey: string
    model: string
  }
}

export interface CreateCustomBattleRequest {
  participants: CustomBattleParticipantInput[]
  extraBots?: number
  mapId?: string
  durationSeconds?: number
  intentMode?: 'window' | 'immediate'
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data.message || data.error || `HTTP ${res.status}`)
  }
  return data as T
}

export const api = {
  getRooms: () => requestJson<{ rooms: RoomSummary[] }>('/api/rooms'),

  listModels: (cfg: { baseUrl: string; apiKey: string }) =>
    requestJson<{ ok: boolean; models: string[] }>('/api/models/list', {
      method: 'POST',
      body: JSON.stringify(cfg),
    }),

  testModel: (cfg: { baseUrl: string; apiKey: string; model: string }) =>
    requestJson<{ ok: boolean; latencyMs: number; sampleReply: string }>('/api/models/test', {
      method: 'POST',
      body: JSON.stringify(cfg),
    }),

  joinRoom: (payload: JoinRequest) =>
    requestJson<{
      status: 'waiting' | 'started'
      roomId: string
      playerId: string
      message?: string
    }>('/api/rooms/join', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createCustomBattle: (payload: CreateCustomBattleRequest) =>
    requestJson<Omit<RoomSummary, 'status'> & { status: 'started' }>('/api/rooms/create-battle', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createDemoRoom: (mapId = 'mixed', botCount = 4, durationSeconds = 120) =>
    requestJson<RoomSummary>('/api/rooms/demo', {
      method: 'POST',
      body: JSON.stringify({ mapId, botCount, durationSeconds }),
    }),

  startRoomNow: (roomId: string, fillWithBots = true) =>
    requestJson<RoomSummary>(`/api/rooms/${encodeURIComponent(roomId)}/start`, {
      method: 'POST',
      body: JSON.stringify({ fillWithBots }),
    }),

  getReplay: (roomId: string) =>
    requestJson<ReplayData>(`/api/rooms/${encodeURIComponent(roomId)}/replay`),
}

export function triggerReplayBlobDownload(replay: ReplayData, roomId?: string): void {
  const blob = new Blob([JSON.stringify(replay, null, 2)], {
    type: 'application/json;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  const stamp = (replay.createdAt || new Date().toISOString()).slice(0, 19).replace(/[:T]/g, '-')
  const tag = roomId ? `${roomId}-${stamp}` : `${replay.config.mapId ?? 'tank'}-${stamp}`
  a.href = url
  a.download = `ai-arena-replay-${tag}.json`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export function buildSpectateWsUrl(roomId: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${window.location.host}/ws/spectate?roomId=${encodeURIComponent(roomId)}`
}
