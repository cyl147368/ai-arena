import {
  TANK_COLORS,
  type Direction,
  type ExplosionShape,
  type TankColor,
  type TankFastFrame,
  type TankSpectatorState,
  type TankWelcomeState,
} from '@ai-arena/game-tank'
import type { PlayerMeta } from '@ai-arena/engine-core'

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

export interface RenderTankState {
  id: string
  name: string
  color: TankColor
  x: number
  y: number
  face: Direction
  alive: boolean
  moving: boolean
  helmetMs: number
}

export interface RenderBulletState {
  id: number
  x: number
  y: number
  dir: Direction
}

export interface RenderExplosionState {
  id: number
  x: number
  y: number
  kind: 'small' | 'big'
  shape: ExplosionShape
}

export interface RenderFrame {
  tick: number
  gameTimeMs: number
  tanks: RenderTankState[]
  bullets: RenderBulletState[]
  explosions: RenderExplosionState[]
}

export interface SampledPair {
  prev: RenderFrame
  curr: RenderFrame
  alpha: number
}

/**
 * 严格单调无回弹插值缓冲器（Zero-Snap Monotonic Jitter Buffer）：
 * 1. 杜绝任何猜测性穿墙推算与时间倒流（播放头 renderGameTimeMs 严格单调递增，0 橡皮筋跳帧）；
 * 2. 默认维持 ~120ms（约 3.6 个 30Hz 单包帧）权威余量；
 * 3. 当公网偶发抖动使余量低于 60ms 时柔和线性减速缓冲，余量高于 200ms 时 1.22x 平滑追帧，永不硬切跳变。
 */
export class SnapshotBuffer {
  terrain: LiveTerrainBuffer | null = null
  private frames: RenderFrame[] = []
  private tankMeta = new Map<string, { name: string; color: TankColor }>()
  private renderGameTimeMs = -1
  private directPair: SampledPair | null = null
  private matchEnded = false
  private readonly targetReserveMs: number

  constructor(targetReserveMs = 120) {
    this.targetReserveMs = targetReserveMs
  }

  reset(): void {
    this.terrain = null
    this.frames = []
    this.tankMeta.clear()
    this.renderGameTimeMs = -1
    this.directPair = null
    this.matchEnded = false
  }

  setWelcome(welcome: TankWelcomeState & { players?: PlayerMeta[] }): void {
    this.terrain = createTerrainBuffer(welcome)
    this.frames = []
    this.renderGameTimeMs = -1
    this.directPair = null
    this.matchEnded = false
    if (Array.isArray(welcome.players)) {
      welcome.players.forEach((p, idx) => {
        this.tankMeta.set(p.id, {
          name: p.name,
          color: TANK_COLORS[idx % TANK_COLORS.length],
        })
      })
    }
  }

  markGameOver(): void {
    this.matchEnded = true
    if (this.frames.length > 0) {
      this.renderGameTimeMs = this.frames[this.frames.length - 1].gameTimeMs
    }
  }

  private toRenderFrameFromFull(snap: TankSpectatorState): RenderFrame {
    for (const t of snap.tanks) {
      this.tankMeta.set(t.id, { name: t.name, color: t.color })
    }
    return {
      tick: snap.tick,
      gameTimeMs: snap.gameTimeMs,
      tanks: snap.tanks.map((t) => ({
        id: t.id,
        name: t.name,
        color: t.color,
        x: t.pos[0],
        y: t.pos[1],
        face: t.face,
        alive: t.alive,
        moving: t.moving,
        helmetMs: t.helmetMs,
      })),
      bullets: snap.bullets.map((b) => ({
        id: b.id,
        x: b.pos[0],
        y: b.pos[1],
        dir: b.dir,
      })),
      explosions: snap.explosions.map((e) => ({
        id: e.id,
        x: e.pos[0],
        y: e.pos[1],
        kind: e.kind,
        shape: e.shape,
      })),
    }
  }

  private appendOrderedFrame(rf: RenderFrame): void {
    const len = this.frames.length
    if (len > 0) {
      const last = this.frames[len - 1]
      if (rf.tick < last.tick) return
      if (rf.tick === last.tick) {
        this.frames[len - 1] = rf
        return
      }
    }
    this.frames.push(rf)
    if (this.frames.length > 45) {
      this.frames.shift()
    }
  }

  /** 接收 30Hz 215B 极简运动帧 */
  pushFastFrame(fast: TankFastFrame): void {
    this.directPair = null
    if (this.terrain && fast.terrainDelta) {
      applyTerrainDelta(this.terrain, fast.terrainDelta)
    }
    const tanks: RenderTankState[] = fast.tanks.map((tuple, idx) => {
      const [id, x, y, face, aliveNum, movingNum, helmetMs] = tuple
      const meta = this.tankMeta.get(id)
      return {
        id,
        name: meta?.name ?? id,
        color: meta?.color ?? TANK_COLORS[idx % TANK_COLORS.length],
        x,
        y,
        face,
        alive: aliveNum === 1,
        moving: movingNum === 1,
        helmetMs,
      }
    })
    const bullets: RenderBulletState[] = fast.bullets.map(([id, x, y, dir]) => ({
      id,
      x,
      y,
      dir,
    }))
    const explosions: RenderExplosionState[] = fast.explosions.map(
      ([id, x, y, kind, shape]) => ({
        id,
        x,
        y,
        kind,
        shape,
      }),
    )
    this.appendOrderedFrame({
      tick: fast.tick,
      gameTimeMs: fast.gameTimeMs,
      tanks,
      bullets,
      explosions,
    })
  }

  /** 接收 4Hz HUD 全量帧（同步更新名字配色，若携带更新 tick 也并入帧队列） */
  pushSnapshot(snap: TankSpectatorState): void {
    this.directPair = null
    if (this.terrain && snap.terrainDelta) {
      applyTerrainDelta(this.terrain, snap.terrainDelta)
    }
    this.appendOrderedFrame(this.toRenderFrameFromFull(snap))
  }

  /** 回放专用：直接注入相邻两物理帧与精确子帧余数 alpha */
  setExactPair(prev: TankSpectatorState, curr: TankSpectatorState, alpha: number): void {
    if (this.terrain && curr.terrainDelta) {
      applyTerrainDelta(this.terrain, curr.terrainDelta)
      curr.terrainDelta = undefined
    }
    this.directPair = {
      prev: this.toRenderFrameFromFull(prev),
      curr: this.toRenderFrameFromFull(curr),
      alpha,
    }
  }

  sample(deltaRealMs: number): SampledPair | null {
    if (this.directPair != null) {
      return this.directPair
    }

    const len = this.frames.length
    if (len === 0) return null
    if (len === 1) {
      const only = this.frames[0]
      return { prev: only, curr: only, alpha: 1 }
    }

    const oldest = this.frames[0]
    const latest = this.frames[len - 1]

    if (this.matchEnded) {
      this.renderGameTimeMs = latest.gameTimeMs
      return { prev: latest, curr: latest, alpha: 1 }
    }

    if (this.renderGameTimeMs < 0) {
      // 等攒够至少约 2 帧再起播，避免开局第一帧就触底
      if (latest.gameTimeMs - oldest.gameTimeMs < 30) {
        return { prev: oldest, curr: oldest, alpha: 0 }
      }
      this.renderGameTimeMs = Math.max(oldest.gameTimeMs, latest.gameTimeMs - this.targetReserveMs)
    } else {
      const reserveMs = latest.gameTimeMs - this.renderGameTimeMs
      const dt = Math.min(deltaRealMs, 50)

      if (reserveMs > 1500) {
        // 仅在切后台超过 1.5 秒积压过多帧时才对齐到最新窗口
        this.renderGameTimeMs = latest.gameTimeMs - this.targetReserveMs
      } else {
        let rate = 1.0
        if (reserveMs < 60) {
          // 缓冲余量偏低时柔和降速等待后续包到达，绝不硬撞停或猜位置回拉
          rate = Math.max(0.2, (Math.max(0, reserveMs) / 60) * 0.92)
        } else if (reserveMs > 200) {
          // 粘包突发到达后以 1.22x 顺滑消化积压，绝不瞬移跳帧
          rate = 1.22
        } else {
          // 正常区间微幅调速锁定 120ms 黄金水位
          rate = 1 + (reserveMs - this.targetReserveMs) * 0.0015
        }
        this.renderGameTimeMs = Math.min(latest.gameTimeMs, this.renderGameTimeMs + dt * rate)
      }
    }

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
    const alpha =
      span > 0.001 ? Math.max(0, Math.min(1, (clampedTime - prev.gameTimeMs) / span)) : 1
    return { prev, curr, alpha }
  }
}
