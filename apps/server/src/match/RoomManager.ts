import crypto from 'node:crypto'
import type { WebSocket } from 'ws'
import {
  GameRegistry,
  type Game,
  type GameConfig,
  type GameResult,
  type PlayerMeta,
  type ReplayData,
} from '@ai-arena/engine-core'
import '@ai-arena/game-tank' // 确保注册 'tank' 游戏插件
import type { ServerConfig } from '../config'
import { MatchRunner, type IntentMode } from './MatchRunner'
import type { ModelCaller, SecretModelConfig } from './ModelCaller'
import { buildChatCompletionsUrl } from './ssrf'

export type RoomStatus = 'waiting' | 'playing' | 'finished'

export interface RoomSummary {
  roomId: string
  gameId: string
  mapId: string
  status: RoomStatus
  intentMode: IntentMode
  playerCount: number
  maxPlayers: number
  spectatorCount: number
  players: PlayerMeta[]
  createdAt: number
  results?: GameResult[]
  hasReplay: boolean
}

interface RoomRecord {
  roomId: string
  gameId: string
  mapId: string
  status: RoomStatus
  intentMode: IntentMode
  maxPlayers: number
  durationSeconds: number
  players: PlayerMeta[]
  /** 敏感配置仅在对局结束前驻留内存，结束瞬间立即清空 */
  secretConfigs: Map<string, SecretModelConfig>
  game: Game<any, any, any, any> | null
  runner: MatchRunner | null
  waitingSpectators: Set<WebSocket>
  createdAt: number
  finishedAt?: number
  results?: GameResult[]
  replay?: ReplayData
}

const BOT_NAMES = ['铁甲先锋', '幽灵猎手', '雷霆战车', '风暴哨兵', '赤色彗星', '零号机甲']
const MAX_FINISHED_HISTORY = 25

export interface CustomBattleParticipant {
  playerName?: string
  isBot?: boolean
  modelConfig?: SecretModelConfig
}

export interface CreateCustomBattleParams {
  participants: CustomBattleParticipant[]
  extraBots?: number
  gameId?: string
  mapId?: string
  durationSeconds?: number
  intentMode?: IntentMode
}
export interface JoinRoomParams {
  playerName: string
  modelConfig: SecretModelConfig
  room?: string
  gameId?: string
  mapId?: string
  maxPlayers?: number
  durationSeconds?: number
  intentMode?: IntentMode
  fillWithBots?: boolean
  verifyOnJoin?: boolean
}

export class RoomManager {
  private readonly rooms = new Map<string, RoomRecord>()
  private quickMatchRoomId: string | null = null
  private cleanupTimer: NodeJS.Timeout | null = null

  constructor(
    private readonly config: ServerConfig,
    private readonly modelCaller: ModelCaller,
    private readonly onLog?: (level: 'info' | 'warn' | 'error', msg: string) => void,
  ) {
    this.cleanupTimer = setInterval(() => this.sweepStaleRooms(), 60_000)
    this.cleanupTimer.unref()
  }

  dispose(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer)
      this.cleanupTimer = null
    }
    for (const room of this.rooms.values()) {
      room.runner?.stop()
      room.secretConfigs.clear()
    }
    this.rooms.clear()
  }

  private activeRoomCount(): number {
    let count = 0
    for (const r of this.rooms.values()) {
      if (r.status !== 'finished') count += 1
    }
    return count
  }

  async joinRoom(params: JoinRoomParams): Promise<Record<string, unknown>> {
    // 1. 立即执行 URL/SSRF 静态校验（失败不进房间）
    buildChatCompletionsUrl(params.modelConfig.baseUrl, this.config.allowPrivateModelUrl)

    if (params.verifyOnJoin) {
      await this.modelCaller.testConnection(params.modelConfig)
    }

    const gameId = params.gameId ?? 'tank'
    const mapId = params.mapId ?? 'mixed'
    const maxPlayers = Math.max(
      2,
      Math.min(this.config.maxPlayersPerRoom, params.maxPlayers ?? this.config.defaultMaxPlayers),
    )
    const durationSeconds = Math.max(10, Math.min(600, params.durationSeconds ?? 180))
    const intentMode = params.intentMode ?? 'window'

    let room: RoomRecord | undefined

    if (!params.room || params.room === 'quick-match') {
      if (this.quickMatchRoomId) {
        const candidate = this.rooms.get(this.quickMatchRoomId)
        if (candidate && candidate.status === 'waiting' && candidate.players.length < candidate.maxPlayers) {
          room = candidate
        }
      }
      if (!room) {
        room = this.createRoomRecord({
          roomId: `room_${crypto.randomBytes(4).toString('hex')}`,
          gameId,
          mapId,
          maxPlayers,
          durationSeconds,
          intentMode,
        })
        if (!params.fillWithBots) {
          this.quickMatchRoomId = room.roomId
        }
      }
    } else {
      const requestedId = params.room.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32)
      const existing = this.rooms.get(requestedId)
      if (existing) {
        if (existing.status !== 'waiting' || existing.players.length >= existing.maxPlayers) {
          const err = new Error('指定房间已满或已开局')
          ;(err as any).code = 'ROOM_FULL'
          throw err
        }
        room = existing
      } else {
        room = this.createRoomRecord({
          roomId: requestedId || `room_${crypto.randomBytes(4).toString('hex')}`,
          gameId,
          mapId,
          maxPlayers,
          durationSeconds,
          intentMode,
        })
      }
    }

    const playerId = `p${room.players.length + 1}`
    const safeName = params.playerName.trim().slice(0, 24) || `坦克_${playerId}`
    const safeModelName = params.modelConfig.model.trim().slice(0, 48)

    room.players.push({
      id: playerId,
      name: safeName,
      model: safeModelName,
      isBot: false,
    })
    room.secretConfigs.set(playerId, {
      baseUrl: params.modelConfig.baseUrl.trim(),
      apiKey: params.modelConfig.apiKey.trim(),
      model: safeModelName,
    })

    if (params.fillWithBots) {
      this.fillRemainingWithBots(room)
    }

    if (room.players.length >= room.maxPlayers) {
      if (this.quickMatchRoomId === room.roomId) {
        this.quickMatchRoomId = null
      }
      this.startRoom(room)
      return {
        status: 'started',
        roomId: room.roomId,
        playerId,
        gameId: room.gameId,
        mapId: room.mapId,
        players: room.players,
        rules: room.game!.getRulesPrompt(),
      }
    }

    this.broadcastWaitingStatus(room)
    return {
      status: 'waiting',
      roomId: room.roomId,
      playerId,
      playerCount: room.players.length,
      maxPlayers: room.maxPlayers,
      players: room.players,
      message: '等待其他玩家加入（也可点击立即补齐 Bot 开战）...',
    }
  }

  /** 单人自由编排多辆不同模型坦克（+ 可选 Bot），无需等待匹配，立即开局 */
  createCustomBattle(params: CreateCustomBattleParams): RoomSummary {
    const rawList = Array.isArray(params.participants) ? params.participants : []
    const extraBots = Math.max(0, Math.min(7, params.extraBots ?? 0))
    const totalCount = rawList.length + extraBots

    if (totalCount < 2) {
      throw new Error('自由编排至少需要 2 辆参战坦克（可添加多个模型或补充内置 Bot）')
    }
    if (totalCount > this.config.maxPlayersPerRoom) {
      throw new Error(`单局最多支持 ${this.config.maxPlayersPerRoom} 辆坦克同场混战`)
    }

    // 先校验全部非 Bot 参与者的 URL 安全性
    for (const item of rawList) {
      if (!item.isBot) {
        if (
          !item.modelConfig?.baseUrl?.trim() ||
          !item.modelConfig?.apiKey?.trim() ||
          !item.modelConfig?.model?.trim()
        ) {
          throw new Error('每辆 AI 模型坦克均需填写完整的 Base URL、API Key 与模型名称')
        }
        buildChatCompletionsUrl(item.modelConfig.baseUrl, this.config.allowPrivateModelUrl)
      }
    }

    const room = this.createRoomRecord({
      roomId: `arena_${crypto.randomBytes(3).toString('hex')}`,
      gameId: params.gameId ?? 'tank',
      mapId: params.mapId ?? 'mixed',
      maxPlayers: totalCount,
      durationSeconds: Math.max(15, Math.min(600, params.durationSeconds ?? 120)),
      intentMode: params.intentMode ?? 'window',
    })

    let botSerial = 0
    rawList.forEach((item, idx) => {
      if (item.isBot) {
        const botId = `bot_${botSerial + 1}`
        const botName =
          item.playerName?.trim().slice(0, 24) ||
          `${BOT_NAMES[botSerial % BOT_NAMES.length]} (Bot)`
        room.players.push({
          id: botId,
          name: botName,
          model: 'Built-in Tactical AI',
          isBot: true,
        })
        botSerial += 1
      } else {
        const mc = item.modelConfig!
        const pid = `p${idx + 1}`
        const modelShort = mc.model.trim().slice(0, 48)
        const pName =
          item.playerName?.trim().slice(0, 24) ||
          modelShort.split('/').pop()?.slice(0, 20) ||
          `坦克_${pid}`
        room.players.push({
          id: pid,
          name: pName,
          model: modelShort,
          isBot: false,
        })
        room.secretConfigs.set(pid, {
          baseUrl: mc.baseUrl.trim(),
          apiKey: mc.apiKey.trim(),
          model: modelShort,
        })
      }
    })

    while (room.players.length < totalCount) {
      const botId = `bot_${botSerial + 1}`
      room.players.push({
        id: botId,
        name: `${BOT_NAMES[botSerial % BOT_NAMES.length]} (Bot)`,
        model: 'Built-in Tactical AI',
        isBot: true,
      })
      botSerial += 1
    }

    this.startRoom(room)
    return this.toSummary(room)
  }

  /** 一键创建纯内置 Bot 演示对局（零 API Key 即可体验观战） */
  createBotDemoRoom(opts?: {
    mapId?: string
    botCount?: number
    durationSeconds?: number
  }): RoomSummary {
    const botCount = Math.max(2, Math.min(8, opts?.botCount ?? 4))
    const room = this.createRoomRecord({
      roomId: `demo_${crypto.randomBytes(3).toString('hex')}`,
      gameId: 'tank',
      mapId: opts?.mapId ?? 'mixed',
      maxPlayers: botCount,
      durationSeconds: Math.max(10, Math.min(300, opts?.durationSeconds ?? 120)),
      intentMode: 'window',
    })
    this.fillRemainingWithBots(room)
    this.startRoom(room)
    return this.toSummary(room)
  }

  startWaitingRoom(roomId: string, fillWithBots = true): RoomSummary {
    const room = this.rooms.get(roomId)
    if (!room) {
      const err = new Error('房间不存在')
      ;(err as any).code = 'ROOM_NOT_FOUND'
      throw err
    }
    if (room.status !== 'waiting') {
      return this.toSummary(room)
    }
    if (fillWithBots && room.players.length < 2) {
      this.fillRemainingWithBots(room)
    } else if (fillWithBots && room.players.length < room.maxPlayers) {
      this.fillRemainingWithBots(room)
    }
    if (room.players.length < 2) {
      throw new Error('至少需要 2 名玩家或开启 Bot 补位才能开局')
    }
    if (this.quickMatchRoomId === room.roomId) {
      this.quickMatchRoomId = null
    }
    this.startRoom(room)
    return this.toSummary(room)
  }

  leaveRoom(roomId: string, playerId: string): void {
    const room = this.rooms.get(roomId)
    if (!room) return
    room.secretConfigs.delete(playerId)
    if (room.status === 'waiting') {
      room.players = room.players.filter((p) => p.id !== playerId)
      if (room.players.length === 0) {
        this.rooms.delete(roomId)
        if (this.quickMatchRoomId === roomId) this.quickMatchRoomId = null
      } else {
        this.broadcastWaitingStatus(room)
      }
    } else if (room.status === 'playing' && room.game) {
      room.game.clearAction(playerId)
    }
  }

  terminateRoom(roomId: string): boolean {
    const room = this.rooms.get(roomId)
    if (!room) return false
    room.runner?.stop()
    room.secretConfigs.clear()
    this.rooms.delete(roomId)
    if (this.quickMatchRoomId === roomId) this.quickMatchRoomId = null
    return true
  }

  attachSpectator(roomId: string, ws: WebSocket): boolean {
    const room = this.rooms.get(roomId)
    if (!room) return false

    if (room.status === 'playing' && room.runner) {
      room.runner.addSpectator(ws)
      return true
    }

    if (room.status === 'waiting') {
      room.waitingSpectators.add(ws)
      ws.send(
        JSON.stringify({
          type: 'room_waiting',
          roomId: room.roomId,
          players: room.players,
          maxPlayers: room.maxPlayers,
        }),
      )
      ws.on('close', () => room.waitingSpectators.delete(ws))
      ws.on('error', () => room.waitingSpectators.delete(ws))
      return true
    }

    if (room.status === 'finished') {
      ws.send(
        JSON.stringify({
          type: 'game_over',
          roomId: room.roomId,
          results: room.results ?? [],
          players: room.players,
          durationSeconds: room.durationSeconds,
          mapId: room.mapId,
        }),
      )
      return true
    }

    return false
  }

  getRoomDetail(roomId: string): Record<string, unknown> | null {
    const room = this.rooms.get(roomId)
    if (!room) return null
    const snapshot = room.game && room.status === 'playing' ? room.game.spectatorState() : null
    return {
      ...this.toSummary(room),
      onlineStates: room.runner?.getPlayerOnlineStates() ?? {},
      ...(snapshot
        ? {
            tick: snapshot.tick,
            timeLeft: snapshot.timeLeft,
            scoreboard: snapshot.scoreboard,
          }
        : {}),
    }
  }

  getReplay(roomId: string): ReplayData | null {
    return this.rooms.get(roomId)?.replay ?? null
  }

  listRooms(): RoomSummary[] {
    return [...this.rooms.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((r) => this.toSummary(r))
  }

  /** 测试辅助：断言房间密钥已被彻底清除 */
  getSecretKeyCount(roomId: string): number {
    return this.rooms.get(roomId)?.secretConfigs.size ?? 0
  }

  private createRoomRecord(init: {
    roomId: string
    gameId: string
    mapId: string
    maxPlayers: number
    durationSeconds: number
    intentMode: IntentMode
  }): RoomRecord {
    if (this.activeRoomCount() >= this.config.maxRooms) {
      const err = new Error('服务器活跃房间数已达上限，请稍后再试')
      ;(err as any).code = 'SERVER_BUSY'
      throw err
    }

    const room: RoomRecord = {
      roomId: init.roomId,
      gameId: init.gameId,
      mapId: init.mapId,
      status: 'waiting',
      intentMode: init.intentMode,
      maxPlayers: init.maxPlayers,
      durationSeconds: init.durationSeconds,
      players: [],
      secretConfigs: new Map(),
      game: null,
      runner: null,
      waitingSpectators: new Set(),
      createdAt: Date.now(),
    }
    this.rooms.set(room.roomId, room)
    return room
  }

  private fillRemainingWithBots(room: RoomRecord): void {
    let botIdx = 0
    while (room.players.length < room.maxPlayers) {
      const id = `bot_${botIdx + 1}`
      const botName = `${BOT_NAMES[botIdx % BOT_NAMES.length]} (Bot)`
      room.players.push({
        id,
        name: botName,
        model: 'Built-in Tactical AI',
        isBot: true,
      })
      botIdx += 1
    }
  }

  private startRoom(room: RoomRecord): void {
    const game = GameRegistry.create(room.gameId)
    const gameConfig: GameConfig = {
      seed: crypto.randomInt(1, 2_147_483_647),
      mapId: room.mapId,
      durationSeconds: room.durationSeconds,
      decisionIntervalMs: this.config.decisionIntervalMs,
    }

    const runner = new MatchRunner({
      roomId: room.roomId,
      game,
      config: gameConfig,
      players: room.players,
      secretConfigs: room.secretConfigs,
      modelCaller: this.modelCaller,
      intentMode: room.intentMode,
      onLog: this.onLog,
      onFinish: (results, replay) => {
        // 对局结束立即清空所有内存 API Key！
        room.secretConfigs.clear()
        room.status = 'finished'
        room.finishedAt = Date.now()
        room.results = results
        room.replay = replay
        room.runner = null
        room.game = null
        this.pruneFinishedHistory()
        this.onLog?.('info', `[Room ${room.roomId}] Match finished and API keys purged`)
      },
    })

    room.game = game
    room.runner = runner
    room.status = 'playing'
    runner.start()

    // 把等待阶段已连接的观众无缝转入 MatchRunner
    for (const ws of room.waitingSpectators) {
      runner.addSpectator(ws)
    }
    room.waitingSpectators.clear()

    this.onLog?.(
      'info',
      `[Room ${room.roomId}] Match started (${room.players.length} players, map=${room.mapId})`,
    )
  }

  private broadcastWaitingStatus(room: RoomRecord): void {
    const payload = JSON.stringify({
      type: 'room_waiting',
      roomId: room.roomId,
      players: room.players,
      maxPlayers: room.maxPlayers,
    })
    for (const ws of room.waitingSpectators) {
      if (ws.readyState === 1) ws.send(payload)
    }
  }

  private pruneFinishedHistory(): void {
    const finished = [...this.rooms.values()]
      .filter((r) => r.status === 'finished')
      .sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0))
    while (finished.length > MAX_FINISHED_HISTORY) {
      const oldest = finished.shift()
      if (oldest) {
        oldest.secretConfigs.clear()
        this.rooms.delete(oldest.roomId)
      }
    }
  }

  private sweepStaleRooms(): void {
    const now = Date.now()
    for (const [id, room] of this.rooms.entries()) {
      if (room.status === 'waiting' && now - room.createdAt > 15 * 60_000) {
        room.secretConfigs.clear()
        this.rooms.delete(id)
        if (this.quickMatchRoomId === id) this.quickMatchRoomId = null
      }
    }
  }

  private toSummary(room: RoomRecord): RoomSummary {
    const spectatorCount =
      room.runner != null ? room.runner.getSpectatorCount() : room.waitingSpectators.size
    return {
      roomId: room.roomId,
      gameId: room.gameId,
      mapId: room.mapId,
      status: room.status,
      intentMode: room.intentMode,
      playerCount: room.players.length,
      maxPlayers: room.maxPlayers,
      spectatorCount,
      players: room.players,
      createdAt: room.createdAt,
      ...(room.results ? { results: room.results } : {}),
      hasReplay: Boolean(room.replay),
    }
  }
}
