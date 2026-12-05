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
const FAST_FRAME_EVERY_N_TICKS = 2 // 30Hz（~215B 极简单包运动帧，永不触发 TCP 分片）
const HUD_EVERY_N_TICKS = 15 // 4Hz（计分板、思考日志与剩余时间更新）

export class MatchRunner {
  private readonly loop = new FixedStepLoop(DEFAULT_STEP_MS)
  private readonly spectators = new Set<WebSocket>()
  private readonly pendingIntents = new Map<string, Record<string, unknown>>()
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

    // 开局第 0 帧立即发起首个决策窗口请求
    this.requestDecisionsForAll()

    // 使用 8ms 轮询间隔配合定步累加器，避开 Windows 默认 15.6ms 定时器量化导致的双帧跳变
    this.timer = setInterval(() => {
      const now = performance.now()
      const elapsed = now - this.lastWallTime
      this.lastWallTime = now

      this.loop.advance(elapsed, (dt) => {
        if (this.finished) return
        this.stepOnce(dt)
      })
    }, 8)

    // 每 15 秒发送 WS Ping 心跳帧，防止公网 NAT / Nginx / 代理掐断长观战连接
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
    const welcome = {
      ...this.opts.game.spectatorWelcome(),
      roomId: this.opts.roomId,
      players: this.opts.players,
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

  private stepOnce(dt: number): void {
    const { game } = this.opts
    const events = game.step(dt)
    const tick = game.getTick()

    // 固定决策窗口边界：统一结算上一窗口收集到的意图并发起新一轮请求
    if (tick % this.decisionTicks === 0 && !game.isOver()) {
      if (this.intentMode === 'window') {
        for (const [playerId, intent] of this.pendingIntents.entries()) {
          game.applyAction(playerId, intent)
          this.replayActions.push({ tick, playerId, action: intent })
        }
        this.pendingIntents.clear()
      }
      this.requestDecisionsForAll()
    }

    if (game.isOver()) {
      if (this.spectators.size > 0) {
        if (game.spectatorFastFrame) {
          this.broadcastRaw(JSON.stringify(game.spectatorFastFrame()))
        }
        this.broadcastRaw(JSON.stringify(game.spectatorState()))
      }
      this.finishMatch()
      return
    }

    if (this.spectators.size > 0) {
      if (tick % FAST_FRAME_EVERY_N_TICKS === 0) {
        const frameObj = game.spectatorFastFrame
          ? game.spectatorFastFrame()
          : game.spectatorState()
        this.broadcastRaw(JSON.stringify(frameObj))
      }

      const hasKillEvent = events.some((e) => e.type === 'kill')
      if (hasKillEvent || tick % HUD_EVERY_N_TICKS === 0) {
        this.broadcastRaw(JSON.stringify(game.spectatorState()))
      }
    }
  }

  private requestDecisionsForAll(): void {
    const rulesPrompt = this.opts.game.getRulesPrompt()
    const actionSchema = this.opts.game.actionSchema

    for (const player of this.opts.players) {
      if (player.isBot || this.offlinePlayers.has(player.id)) continue
      if (this.inFlightPlayers.has(player.id)) {
        // 真实云端模型推理耗时可能跨越 2s 窗口（例如 2.5s~6s），此时坦克继续平滑执行上一条意图，不计为错误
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
            const tick = this.opts.game.getTick()
            this.opts.game.applyAction(player.id, action)
            this.replayActions.push({ tick, playerId: player.id, action })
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
      this.opts.game.clearAction(playerId)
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
