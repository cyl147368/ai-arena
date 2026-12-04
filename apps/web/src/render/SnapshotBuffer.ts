import type { TankSpectatorState, TankWelcomeState } from '@ai-arena/game-tank'

export interface LiveTerrainBuffer {
  widthBlocks: number
  heightBlocks: number
  version: number
  bricks: Set<number>
  steels: Set<number>
  rivers: Set<number>
  forests: Set<number>
}

export function createTerrainBuffer(welcome: TankWelcomeState): LiveTerrainBuffer {
  return {
    widthBlocks: welcome.map.widthBlocks,
    heightBlocks: welcome.map.heightBlocks,
    version: welcome.map.terrainVersion,
    bricks: new Set(welcome.map.bricks),
    steels: new Set(welcome.map.steels),
    rivers: new Set(welcome.map.rivers),
    forests: new Set(welcome.map.forests),
  }
}

export function applyTerrainDelta(
  buf: LiveTerrainBuffer,
  delta?: TankSpectatorState['terrainDelta'],
): boolean {
  if (!delta) return false
  let mutated = false
  for (const idx of delta.removedBricks) {
    if (buf.bricks.delete(idx)) mutated = true
  }
  for (const idx of delta.removedSteels) {
    if (buf.steels.delete(idx)) mutated = true
  }
  if (mutated || buf.version !== delta.version) {
    buf.version = delta.version
    return true
  }
  return false
}

export interface SampledPair {
  prev: TankSpectatorState
  curr: TankSpectatorState
  alpha: number
  /** 当公网突发粘包导致缓冲短暂见底时的平滑航位推算毫秒数（0 ~ 110ms） */
  extrapolateMs: number
}

/**
 * 公网级自适应抗抖动插值缓冲器（Adaptive Jitter Buffer + Bounded Dead Reckoning）：
 * 1. 自动测量 WebSocket 帧到达间隔与公网 TCP 抖动（jitterMs），动态伸缩缓冲深度（75ms ~ 240ms）；
 * 2. 若遇跨境链路瞬时尖峰（>150ms）导致缓冲短暂见底，返回 extrapolateMs 驱动坦克/子弹按当前速度矢量平滑延续，绝不半空顿挫；
 * 3. 对局结束调用 markGameOver() 时自动排空至最终帧（timeLeft = 0.0s）。
 */
export class SnapshotBuffer {
  terrain: LiveTerrainBuffer | null = null
  private frames: TankSpectatorState[] = []
  private renderGameTimeMs = -1
  private directPair: SampledPair | null = null

  private lastArrivalWallMs = 0
  private avgIntervalMs = 33.3
  private jitterMs = 8
  private matchEnded = false
  private readonly baseDelayMs: number

  constructor(baseDelayMs = 80) {
    this.baseDelayMs = baseDelayMs
  }

  reset(): void {
    this.terrain = null
    this.frames = []
    this.renderGameTimeMs = -1
    this.directPair = null
    this.lastArrivalWallMs = 0
    this.avgIntervalMs = 33.3
    this.jitterMs = 8
    this.matchEnded = false
  }

  setWelcome(welcome: TankWelcomeState): void {
    this.terrain = createTerrainBuffer(welcome)
    this.frames = []
    this.renderGameTimeMs = -1
    this.directPair = null
    this.lastArrivalWallMs = 0
    this.matchEnded = false
  }

  markGameOver(): void {
    this.matchEnded = true
    if (this.frames.length > 0) {
      this.renderGameTimeMs = this.frames[this.frames.length - 1].gameTimeMs
    }
  }

  pushSnapshot(snap: TankSpectatorState): void {
    this.directPair = null
    if (this.terrain && snap.terrainDelta) {
      applyTerrainDelta(this.terrain, snap.terrainDelta)
    }

    const now = performance.now()
    if (this.lastArrivalWallMs > 0) {
      const interval = now - this.lastArrivalWallMs
      if (interval > 2 && interval < 600) {
        const deviation = Math.abs(interval - this.avgIntervalMs)
        this.avgIntervalMs += (interval - this.avgIntervalMs) * 0.1
        this.jitterMs += (deviation - this.jitterMs) * 0.15
      }
    }
    this.lastArrivalWallMs = now

    this.frames.push(snap)
    if (this.frames.length > 30) {
      this.frames.shift()
    }
  }

  /** 回放专用：注入相邻两物理帧及累加器子帧插值比例 alpha ∈ [0, 1) */
  setExactPair(prev: TankSpectatorState, curr: TankSpectatorState, alpha: number): void {
    if (this.terrain && curr.terrainDelta) {
      applyTerrainDelta(this.terrain, curr.terrainDelta)
      curr.terrainDelta = undefined
    }
    this.directPair = { prev, curr, alpha, extrapolateMs: 0 }
  }

  sample(deltaRealMs: number): SampledPair | null {
    if (this.directPair != null) {
      return this.directPair
    }

    const len = this.frames.length
    if (len === 0) return null
    if (len === 1) {
      const only = this.frames[0]
      this.renderGameTimeMs = only.gameTimeMs
      return { prev: only, curr: only, alpha: 1, extrapolateMs: 0 }
    }

    const latest = this.frames[len - 1]

    if (this.matchEnded) {
      this.renderGameTimeMs = latest.gameTimeMs
      return { prev: latest, curr: latest, alpha: 1, extrapolateMs: 0 }
    }

    // 自适应缓冲延迟：本地低抖动保持 ~80ms，公网突发粘包时平滑扩展至 130~230ms
    const dynamicDelay = Math.max(
      this.baseDelayMs,
      Math.min(240, this.avgIntervalMs * 1.9 + this.jitterMs * 2.6),
    )
    const targetTime = Math.max(0, latest.gameTimeMs - dynamicDelay)

    if (this.renderGameTimeMs < 0) {
      this.renderGameTimeMs = targetTime
    } else {
      const drift = targetTime - this.renderGameTimeMs
      if (Math.abs(drift) > 320) {
        this.renderGameTimeMs = targetTime
      } else {
        const rateAdjust = Math.max(0.92, Math.min(1.08, 1 + drift * 0.0022))
        this.renderGameTimeMs += Math.min(deltaRealMs, 50) * rateAdjust
      }
    }

    // 若遭遇公网大抖动尖峰使播放头短暂越过 latest，启用短时航位推算（最多 110ms）避免急停
    if (this.renderGameTimeMs > latest.gameTimeMs) {
      const overrun = Math.min(110, this.renderGameTimeMs - latest.gameTimeMs)
      return {
        prev: latest,
        curr: latest,
        alpha: 1,
        extrapolateMs: overrun,
      }
    }

    const oldest = this.frames[0]
    const clampedTime = Math.max(oldest.gameTimeMs, this.renderGameTimeMs)

    let prev = oldest
    let curr = latest
    for (let i = 0; i < len - 1; i += 1) {
      const a = this.frames[i]
      const b = this.frames[i + 1]
      if (clampedTime >= a.gameTimeMs && clampedTime <= b.gameTimeMs) {
        prev = a
        curr = b
        break
      }
    }

    const span = curr.gameTimeMs - prev.gameTimeMs
    const alpha =
      span > 0.001 ? Math.max(0, Math.min(1, (clampedTime - prev.gameTimeMs) / span)) : 1
    return { prev, curr, alpha, extrapolateMs: 0 }
  }
}
