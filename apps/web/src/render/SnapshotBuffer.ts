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
}

/**
 * 双模平滑插值缓冲器：
 * 1. 直播模式（Live 60Hz WS）：保留最近 24 帧，将播放头维持在最新帧后方约 62ms（~3.7 个物理帧余量），
 *    完全吸收 Windows 定时器与网络微抖动，永不触顶停顿；
 * 2. 本地回放模式（Direct Pair）：直接注入相邻两个物理步 (prev, curr) 与精确累加器余数 alpha，
 *    在 60Hz / 120Hz / 144Hz / 240Hz 任意高刷显示器上实现零拍频抖动的数学级平滑移动。
 */
export class SnapshotBuffer {
  terrain: LiveTerrainBuffer | null = null
  private frames: TankSpectatorState[] = []
  private renderGameTimeMs = -1
  private directPair: SampledPair | null = null
  private readonly interpDelayMs: number

  constructor(interpDelayMs = 62) {
    this.interpDelayMs = interpDelayMs
  }

  reset(): void {
    this.terrain = null
    this.frames = []
    this.renderGameTimeMs = -1
    this.directPair = null
  }

  setWelcome(welcome: TankWelcomeState): void {
    this.terrain = createTerrainBuffer(welcome)
    this.frames = []
    this.renderGameTimeMs = -1
    this.directPair = null
  }

  pushSnapshot(snap: TankSpectatorState): void {
    this.directPair = null
    if (this.terrain && snap.terrainDelta) {
      applyTerrainDelta(this.terrain, snap.terrainDelta)
    }
    this.frames.push(snap)
    if (this.frames.length > 24) {
      this.frames.shift()
    }
  }

  /** 回放专用：注入相邻两物理帧及累加器子帧插值比例 alpha ∈ [0, 1) */
  setExactPair(prev: TankSpectatorState, curr: TankSpectatorState, alpha: number): void {
    if (this.terrain && curr.terrainDelta) {
      applyTerrainDelta(this.terrain, curr.terrainDelta)
      // 防止同一帧在多个高刷子帧上重复消费 delta（Set 删除幂等，但清空引用更快）
      curr.terrainDelta = undefined
    }
    this.directPair = { prev, curr, alpha }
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
      return { prev: only, curr: only, alpha: 1 }
    }

    const latest = this.frames[len - 1]
    const targetTime = Math.max(0, latest.gameTimeMs - this.interpDelayMs)

    if (this.renderGameTimeMs < 0) {
      this.renderGameTimeMs = targetTime
    } else {
      const drift = targetTime - this.renderGameTimeMs
      if (Math.abs(drift) > 250) {
        this.renderGameTimeMs = targetTime
      } else {
        const rateAdjust = Math.max(0.92, Math.min(1.08, 1 + drift * 0.0025))
        this.renderGameTimeMs += Math.min(deltaRealMs, 50) * rateAdjust
      }
    }

    const oldest = this.frames[0]
    const clampedTime = Math.max(
      oldest.gameTimeMs,
      Math.min(latest.gameTimeMs, this.renderGameTimeMs),
    )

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
    const alpha = span > 0.001 ? Math.max(0, Math.min(1, (clampedTime - prev.gameTimeMs) / span)) : 1
    return { prev, curr, alpha }
  }
}
