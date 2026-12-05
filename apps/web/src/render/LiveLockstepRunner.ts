import {
  DEFAULT_STEP_MS,
  FixedStepLoop,
  type GameConfig,
  type PlayerMeta,
  type ReplayActionRecord,
} from '@ai-arena/engine-core'
import {
  TankGame,
  type TankIntent,
  type TankSpectatorState,
  type TankWelcomeState,
} from '@ai-arena/game-tank'
import { createTerrainBuffer, type SnapshotBuffer } from './SnapshotBuffer'

export interface LockstepWelcomePayload extends TankWelcomeState {
  roomId: string
  config: GameConfig
  players: PlayerMeta[]
  currentTick: number
  actions: ReplayActionRecord[]
}

/**
 * 客户端同构确定性帧同步运行器（Client-Side Lockstep Simulation）：
 * 直接在浏览器内按显示器原生刷新率（60/120/144/240Hz）驱动与服务端完全同种子的 TankGame 引擎。
 * 即便跨境公网发生长达 1~3 秒的 TCP 丢包重传断流，本地坦克、子弹、砖墙破坏与爆炸依然 0 卡顿丝滑推进！
 */
export class LiveLockstepRunner {
  private config: GameConfig | null = null
  private players: PlayerMeta[] = []
  private game: TankGame | null = null
  private loop = new FixedStepLoop(DEFAULT_STEP_MS, 30)
  private prevSnap: TankSpectatorState | null = null
  private currSnap: TankSpectatorState | null = null

  private actions: ReplayActionRecord[] = []
  private actionCursor = 0
  private seenActionKeys = new Set<string>()

  private lastServerTick = 0
  private lastServerWallMs = 0
  private finished = false

  constructor(private readonly buffer: SnapshotBuffer) {}

  reset(): void {
    this.config = null
    this.players = []
    this.game = null
    this.prevSnap = null
    this.currSnap = null
    this.actions = []
    this.actionCursor = 0
    this.seenActionKeys.clear()
    this.lastServerTick = 0
    this.lastServerWallMs = 0
    this.finished = false
  }

  initFromWelcome(welcome: LockstepWelcomePayload): TankSpectatorState {
    this.reset()
    this.config = welcome.config
    this.players = welcome.players

    for (const a of welcome.actions ?? []) {
      const key = `${a.tick}_${a.playerId}`
      if (!this.seenActionKeys.has(key)) {
        this.seenActionKeys.add(key)
        this.actions.push(a)
      }
    }
    this.actions.sort((a, b) => a.tick - b.tick)

    const game = new TankGame()
    game.reset(this.config, this.players)
    this.loop.reset()

    // 若中途加入房间，本地毫秒级快进追平到服务端当前帧（留 6 帧 ~100ms 安全提前量接收预约动作）
    const startTargetTick = Math.max(0, (welcome.currentTick ?? 0) - 6)
    this.fastForwardGame(game, startTargetTick)

    this.game = game
    this.lastServerTick = welcome.currentTick ?? 0
    this.lastServerWallMs = performance.now()

    const fullWelcome = {
      ...game.spectatorWelcome(),
      players: this.players,
    }
    this.buffer.setWelcome(fullWelcome)

    const snap = game.spectatorState()
    this.prevSnap = snap
    this.currSnap = snap
    this.buffer.setExactPair(snap, snap, 0)
    return snap
  }

  private fastForwardGame(game: TankGame, targetTick: number): void {
    while (game.getTick() < targetTick && !game.isOver()) {
      game.step(DEFAULT_STEP_MS)
      const t = game.getTick()
      while (this.actionCursor < this.actions.length && this.actions[this.actionCursor].tick <= t) {
        const rec = this.actions[this.actionCursor++]
        if (rec.tick === t) {
          game.applyAction(rec.playerId, rec.action as TankIntent)
        }
      }
    }
  }

  /** 接收服务端广播的模型意图预约事件 */
  onRemoteAction(rec: ReplayActionRecord): void {
    if (!this.game || !this.config) return
    const key = `${rec.tick}_${rec.playerId}`
    if (this.seenActionKeys.has(key)) return
    this.seenActionKeys.add(key)

    this.actions.push(rec)
    this.actions.sort((a, b) => a.tick - b.tick)

    const currentLocalTick = this.game.getTick()
    if (rec.tick > currentLocalTick) {
      // 绝大多数情况：预约帧在未来，调整游标等待自然推进到该帧零开销执行
      this.actionCursor = this.actions.findIndex((a) => a.tick > currentLocalTick)
      if (this.actionCursor === -1) this.actionCursor = this.actions.length
      return
    }

    // 极端情况（公网断流 > 400ms 导致事件晚于预约帧到达）：本地毫秒级重演对齐，彻底保证与服务端 100% 一致
    const rebuilt = new TankGame()
    rebuilt.reset(this.config, this.players)
    this.actionCursor = 0
    this.fastForwardGame(rebuilt, currentLocalTick)

    this.game = rebuilt
    const syncedTerrain = createTerrainBuffer(rebuilt.spectatorWelcome())
    if (this.buffer.terrain) {
      syncedTerrain.version = this.buffer.terrain.version + 1
    }
    this.buffer.terrain = syncedTerrain

    const snap = rebuilt.spectatorState()
    this.prevSnap = snap
    this.currSnap = snap
    this.buffer.setExactPair(snap, snap, this.loop.getAlpha())
  }

  /** 接收服务端 2Hz 时钟同步参考点 */
  onServerSyncTick(serverTick: number): void {
    if (serverTick >= this.lastServerTick) {
      this.lastServerTick = serverTick
      this.lastServerWallMs = performance.now()
    }
  }

  markFinished(): TankSpectatorState | null {
    if (this.game && !this.game.isOver()) {
      // 推进完最后剩余的几帧使本地时间精准归零
      this.fastForwardGame(this.game, this.game.getTick() + 30)
      this.currSnap = this.game.spectatorState()
      if (this.prevSnap) {
        this.buffer.setExactPair(this.currSnap, this.currSnap, 1)
      }
    }
    this.finished = true
    return this.currSnap
  }

  /** 在每个显示器 VSync 刷新帧调用：连续推进本地物理引擎并输出精确子帧插值 */
  stepFrame(deltaRealMs: number): { stepped: boolean; currSnap: TankSpectatorState | null } {
    if (!this.game || !this.prevSnap || !this.currSnap || this.finished) {
      return { stepped: false, currSnap: this.currSnap }
    }

    // 计算与服务端估算时钟的温和速率微调（严格限制在 0.96x ~ 1.04x，断网期间保持 1.00x 原速绝不卡顿！）
    let rate = 1.0
    if (this.lastServerWallMs > 0) {
      const wallSinceSync = performance.now() - this.lastServerWallMs
      if (wallSinceSync < 2000) {
        const estimatedServerTick = this.lastServerTick + wallSinceSync / DEFAULT_STEP_MS
        const desiredLocalTick = Math.max(0, estimatedServerTick - 6)
        const diffTicks = desiredLocalTick - this.game.getTick()

        if (diffTicks > 180) {
          // 切后台数秒恢复后快速追平
          this.fastForwardGame(this.game, Math.floor(desiredLocalTick))
        } else {
          rate = Math.max(0.96, Math.min(1.04, 1 + diffTicks * 0.0018))
        }
      }
    }

    const steps = this.loop.advance(Math.min(deltaRealMs, 50) * rate, (dt) => {
      if (!this.game || this.game.isOver()) return
      this.prevSnap = this.currSnap
      this.game.step(dt)
      const t = this.game.getTick()
      while (this.actionCursor < this.actions.length && this.actions[this.actionCursor].tick <= t) {
        const rec = this.actions[this.actionCursor++]
        if (rec.tick === t) {
          this.game.applyAction(rec.playerId, rec.action as TankIntent)
        }
      }
      const nextSnap = this.game.spectatorState()
      if (this.buffer.terrain && nextSnap.terrainDelta) {
        for (const idx of nextSnap.terrainDelta.removedBricks) {
          this.buffer.terrain.bricks.delete(idx)
        }
        for (const idx of nextSnap.terrainDelta.removedSteels) {
          this.buffer.terrain.steels.delete(idx)
        }
        this.buffer.terrain.version = nextSnap.terrainDelta.version
        nextSnap.terrainDelta = undefined
      }
      this.currSnap = nextSnap
    })

    const isDone = this.game.isOver()
    this.buffer.setExactPair(this.prevSnap, this.currSnap, isDone ? 1 : this.loop.getAlpha())

    return { stepped: steps > 0, currSnap: this.currSnap }
  }
}
