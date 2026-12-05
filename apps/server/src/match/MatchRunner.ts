import type { WebSocket } from 'ws'
import {
  DEFAULT_STEP_MS,
  FixedStepLoop,
  type Game,
  type GameConfig,
  type GameResult,
  type PlayerMeta,
  type ReplayActionRecord,
  type ReplayData,
} from '@ai-arena/engine-core'
import type { ModelCaller, SecretModelConfig } from './ModelCaller'

export type IntentMode = 'window' | 'immediate'

export interface MatchRunnerOptions {
  roomId: string
  game: Game<any, any, any, any>
  config: GameConfig
  players: PlayerMeta[]
  secretConfigs: Map<string, SecretModelConfig>
  modelCaller: ModelCaller
  intentMode?: IntentMode
  onLog?: (level: 'info' | 'warn' | 'error', msg: string) => void
  onFinish: (results: GameResult[], replay: ReplayData) => void
}

const MAX_CONSECUTIVE_FAILURES = 5
const IMMEDIATE_LEAD_TICKS = 18 // 预约 +300ms 后生效，确保公网客户端提前收到动作零回滚对齐
const SYNC_HUD_EVERY_N_TICKS = 30 // 2Hz（每 500ms）下发一次轻量时钟校验与计分板备份

export class MatchRunner {
  private readonly loop = new FixedStepLoop(DEFAULT_STEP_MS)
  private readonly spectators = new Set<WebSocket>()
  private readonly pendingIntents = new Map<string, Record<string, unknown>>()
  private readonly scheduledByTick = new Map<
    number,
    Array<{ playerId: string; action: Record<string, unknown> }>
  >()
  private readonly consecutiveFailures = new Map<string, number>()
  private readonly offlinePlayers = new Set<string>()
  private readonly inFlightPlayers = new Set<string>()
  private readonly replayActions: ReplayActionRecord[] = []

  private timer: NodeJS.Timeout | null = null
  private pingTimer: NodeJS.Timeout | null = null
  private lastWallTime = 0
  private finished = false
  private readonly decisionTicks: number
  private readonly intentMode: IntentMode

  constructor(private readonly opts: MatchRunnerOptions) {
    const decisionMs = opts.config.decisionIntervalMs ?? 2000
    this.decisionTicks = Math.max(15, Math.round(decisionMs / DEFAULT_STEP_MS))
    this.intentMode = opts.intentMode ?? 'window'
  }

  start(): void {
    this.opts.game.reset(this.opts.config, this.opts.players)
    this.lastWallTime = performance.now()

    this.requestDecisionsForAll()

    this.timer = setInterval(() => {
      const now = performance.now()
      const elapsed = now - this.lastWallTime
      this.lastWallTime = now

      this.loop.advance(elapsed, (dt) => {
        if (this.finished) return
        this.stepOnce(dt)
      })
    }, 8)

    this.pingTimer = setInterval(() => {
      for (const ws of this.spectators) {
        if (ws.readyState === 1 && typeof ws.ping === 'function') {
          try {
            ws.ping()
          } catch {
            // ignore
          }
        }
      }
    }, 15_000)
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
    this.finished = true
  }

  addSpectator(ws: WebSocket): void {
    this.spectators.add(ws)
    // 下发确定性帧同步所需的完整种子配置 + 当前权威帧号 + 全部历史/预约动作日志
    const welcome = {
      ...this.opts.game.spectatorWelcome(),
      roomId: this.opts.roomId,
      config: this.opts.config,
      players: this.opts.players,
      currentTick: this.opts.game.getTick(),
      actions: this.replayActions,
    }
    this.safeSend(ws, JSON.stringify(welcome))
    this.safeSend(ws, JSON.stringify(this.opts.game.spectatorState()))

    ws.on('close', () => {
      this.spectators.delete(ws)
    })
    ws.on('error', () => {
      this.spectators.delete(ws)
    })
  }

  getSpectatorCount(): number {
    return this.spectators.size
  }

  getPlayerOnlineStates(): Record<string, { offline: boolean; failures: number }> {
    const out: Record<string, { offline: boolean; failures: number }> = {}
    for (const p of this.opts.players) {
      out[p.id] = {
        offline: this.offlinePlayers.has(p.id),
        failures: this.consecutiveFailures.get(p.id) ?? 0,
      }
    }
    return out
  }

  private scheduleActionAt(
    execTick: number,
    playerId: string,
    action: Record<string, unknown>,
  ): void {
    let list = this.scheduledByTick.get(execTick)
    if (!list) {
      list = []
      this.scheduledByTick.set(execTick, list)
    }
    list.push({ playerId, action })
    this.replayActions.push({ tick: execTick, playerId, action })

    // 立即将高层意图事件广播给所有客户端帧同步引擎（仅 ~120 字节！）
    if (this.spectators.size > 0) {
      this.broadcastRaw(
        JSON.stringify({
          type: 'action',
          tick: execTick,
          playerId,
          action,
        }),
      )
    }
  }

  private stepOnce(dt: number): void {
    const { game } = this.opts
    game.step(dt)
    const tick = game.getTick()

    // 1. 执行预约在本帧生效的所有模型意图（服务端与前端帧同步引擎在完全相同的 tick 注入！）
    const dueActions = this.scheduledByTick.get(tick)
    if (dueActions) {
      for (const item of dueActions) {
        game.applyAction(item.playerId, item.action)
      }
      this.scheduledByTick.delete(tick)
    }

    // 2. 决策窗口边界调度
    if (tick % this.decisionTicks === 0 && !game.isOver()) {
      if (this.intentMode === 'window') {
        const execTick = tick + IMMEDIATE_LEAD_TICKS
        for (const [playerId, intent] of this.pendingIntents.entries()) {
          this.scheduleActionAt(execTick, playerId, intent)
        }
        this.pendingIntents.clear()
      }
      this.requestDecisionsForAll()
    }

    if (game.isOver()) {
      if (this.spectators.size > 0) {
        this.broadcastRaw(JSON.stringify(game.spectatorState()))
      }
      this.finishMatch()
      return
    }

    // 3. 低频（2Hz）发送一次时钟与计分板同步快照（公网每秒仅 2 个包，零拥塞！）
    if (tick % SYNC_HUD_EVERY_N_TICKS === 0 && this.spectators.size > 0) {
      this.broadcastRaw(JSON.stringify(game.spectatorState()))
    }
  }

  private requestDecisionsForAll(): void {
    const rulesPrompt = this.opts.game.getRulesPrompt()
    const actionSchema = this.opts.game.actionSchema

    for (const player of this.opts.players) {
      if (player.isBot || this.offlinePlayers.has(player.id)) continue
      if (this.inFlightPlayers.has(player.id)) {
        continue
      }

      const secret = this.opts.secretConfigs.get(player.id)
      if (!secret) continue

      const observation = this.opts.game.observe(player.id)
      this.inFlightPlayers.add(player.id)

      void this.opts.modelCaller
        .decide<Record<string, unknown>>({
          gameId: this.opts.game.gameId,
          rulesPrompt,
          actionSchema,
          observation,
          modelConfig: secret,
        })
        .then((action) => {
          this.inFlightPlayers.delete(player.id)
          if (this.finished) return

          this.consecutiveFailures.set(player.id, 0)
          this.offlinePlayers.delete(player.id)

          if (this.intentMode === 'immediate') {
            const execTick = this.opts.game.getTick() + IMMEDIATE_LEAD_TICKS
            this.scheduleActionAt(execTick, player.id, action)
          } else {
            this.pendingIntents.set(player.id, action)
          }
        })
        .catch((err) => {
          this.inFlightPlayers.delete(player.id)
          if (this.finished) return
          const msg = err instanceof Error ? err.message : String(err)
          this.recordFailure(player.id, msg)
        })
    }
  }

  private recordFailure(playerId: string, reason: string): void {
    const count = (this.consecutiveFailures.get(playerId) ?? 0) + 1
    this.consecutiveFailures.set(playerId, count)
    this.opts.onLog?.(
      'warn',
      `[Room ${this.opts.roomId}] Player ${playerId} decision failed (#${count}): ${reason}`,
    )

    if (count >= MAX_CONSECUTIVE_FAILURES && !this.offlinePlayers.has(playerId)) {
      this.offlinePlayers.add(playerId)
      const execTick = this.opts.game.getTick() + IMMEDIATE_LEAD_TICKS
      this.scheduleActionAt(execTick, playerId, {})
      this.opts.onLog?.(
        'warn',
        `[Room ${this.opts.roomId}] Player ${playerId} marked offline after ${count} consecutive failures`,
      )
    }
  }

  private finishMatch(): void {
    if (this.finished) return
    this.stop()

    const finalState = this.opts.game.spectatorState()
    const results = this.opts.game.results()
    const replay: ReplayData = {
      version: 1,
      gameId: this.opts.game.gameId,
      createdAt: new Date().toISOString(),
      config: this.opts.config,
      players: this.opts.players,
      actions: this.replayActions,
      results,
    }

    const overPayload = JSON.stringify({
      type: 'game_over',
      roomId: this.opts.roomId,
      results,
      players: this.opts.players,
      durationSeconds: this.opts.config.durationSeconds ?? 180,
      mapId: this.opts.config.mapId ?? 'mixed',
      finalThoughts: Array.isArray(finalState?.tanks)
        ? finalState.tanks.map((t: any) => ({
            id: t.id,
            name: t.name,
            model: t.model,
            color: t.color,
            thought: t.thought,
          }))
        : [],
    })
    this.broadcastRaw(overPayload)
    this.opts.onFinish(results, replay)
  }

  private broadcastRaw(payload: string): void {
    for (const ws of this.spectators) {
      this.safeSend(ws, payload)
    }
  }

  private safeSend(ws: WebSocket, payload: string): void {
    if (ws.readyState === 1 && ws.bufferedAmount < 256 * 1024) {
      ws.send(payload)
    }
  }
}
