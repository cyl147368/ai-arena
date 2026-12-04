import PathFollower from '../ai/path-follower'
import { findPath } from '../ai/pathfinding'
import { BLOCK_SIZE, TANK_SIZE } from '../constants'
import type Bullet from '../entities/Bullet'
import type Tank from '../entities/Tank'
import { canTankMove } from '../physics/collision'
import { getDirectionInfo } from '../physics/geometry'
import type { Direction, Input, TankIntent } from '../types'
import type { AIContext, TankController } from './Controller'

/**
 * 高层模型意图 + 底层实时战术执行器：
 * 1. 模型下达 moveTo / face / fire 高层决策；
 * 2. 在等待云端模型（2~4 秒）下一轮响应的空档期：
 *    - 遇到同轴来袭炮弹时自动触发本能紧急侧移闪避（reflexDodge）；
 *    - 抵达目标点后若启用了巡弋（enableIdleStrafe），在掩体点附近小幅机动警戒，避免原地木桩罚站。
 */
export class LlmController implements TankController {
  private currentIntent: TankIntent | null = null
  private readonly follower = new PathFollower()
  private needsReplan = false
  private lastPlannedMapVersion = -1
  private replanCooldownMs = 0
  private lastThought: string | null = '正在连接模型获取首轮战术决策...'
  private lastMemory: string | undefined = undefined

  // 底层本能反射状态
  private reflexDodgeDir: Direction | null = null
  private reflexDodgeMs = 0
  private activeTargetBlock: [number, number] | null = null
  private idlePatrolWaitMs = 0

  constructor(
    readonly playerId: string,
    private readonly enableReflexes = true,
  ) {}

  updateIntent(intent: TankIntent): void {
    this.currentIntent = intent
    if (intent.thought !== undefined) {
      this.lastThought = intent.thought.slice(0, 500)
    }
    if (intent.memory !== undefined) {
      this.lastMemory = intent.memory.slice(0, 300)
    }
    this.idlePatrolWaitMs = 250
    if (intent.moveTo != null) {
      this.activeTargetBlock = [Math.round(intent.moveTo[0]), Math.round(intent.moveTo[1])]
      this.needsReplan = true
      this.replanCooldownMs = 0
    } else {
      this.activeTargetBlock = null
      this.follower.reset()
      this.needsReplan = false
    }
  }

  clearIntent(): void {
    this.currentIntent = null
    this.activeTargetBlock = null
    this.follower.reset()
    this.needsReplan = false
    this.reflexDodgeMs = 0
  }

  onRespawn(): void {
    this.reflexDodgeMs = 0
    if (this.currentIntent?.moveTo != null) {
      this.needsReplan = true
      this.replanCooldownMs = 0
    }
  }

  getThought(): string | null {
    return this.lastThought
  }

  getMemory(): string | undefined {
    return this.lastMemory
  }

  getTargetBlock(): [number, number] | null {
    return this.activeTargetBlock ?? (this.currentIntent?.moveTo ? [this.currentIntent.moveTo[0], this.currentIntent.moveTo[1]] : null)
  }

  private detectIncomingBullet(tank: Tank, bullets: Bullet[]): Bullet | null {
    const cx = tank.x + TANK_SIZE / 2
    const cy = tank.y + TANK_SIZE / 2
    for (const b of bullets) {
      if (b.ownerId === tank.ownerId) continue
      const dx = b.x - cx
      const dy = b.y - cy
      if (Math.hypot(dx, dy) > 6.5 * BLOCK_SIZE) continue
      if (b.direction === 'right' && dx < 0 && Math.abs(dy) < 12) return b
      if (b.direction === 'left' && dx > 0 && Math.abs(dy) < 12) return b
      if (b.direction === 'down' && dy < 0 && Math.abs(dx) < 12) return b
      if (b.direction === 'up' && dy > 0 && Math.abs(dx) < 12) return b
    }
    return null
  }

  private chooseDodgeDir(tank: Tank, perp: [Direction, Direction], ctx: AIContext): Direction {
    for (const dir of perp) {
      const { axis, delta } = getDirectionInfo(dir)
      const ox = tank.x
      const oy = tank.y
      tank.x = axis === 'x' ? ox + delta * 8 : tank.rx
      tank.y = axis === 'y' ? oy + delta * 8 : tank.ry
      const passable = canTankMove(ctx.world, tank)
      tank.x = ox
      tank.y = oy
      if (passable) return dir
    }
    return perp[0]
  }

  move(tank: Tank, ctx: AIContext, delta: number): Input | null {
    if (this.replanCooldownMs > 0) {
      this.replanCooldownMs = Math.max(0, this.replanCooldownMs - delta)
    }

    // 1. 底层本能躲子弹反射（仅在模型已有交战意图且开启反射时生效，不影响确定性静态坐标测试）
    if (this.enableReflexes && this.currentIntent?.fire != null) {
      if (this.reflexDodgeMs > 0 && this.reflexDodgeDir != null) {
        this.reflexDodgeMs = Math.max(0, this.reflexDodgeMs - delta)
        return { type: 'move', direction: this.reflexDodgeDir }
      }
      const incoming = this.detectIncomingBullet(tank, ctx.bullets)
      if (incoming != null) {
        const perp: [Direction, Direction] =
          incoming.direction === 'left' || incoming.direction === 'right'
            ? ['up', 'down']
            : ['left', 'right']
        this.reflexDodgeDir = this.chooseDodgeDir(tank, perp, ctx)
        this.reflexDodgeMs = 260
        this.needsReplan = this.currentIntent?.moveTo != null
        return { type: 'move', direction: this.reflexDodgeDir }
      }
    }

    if (!this.currentIntent) {
      return null
    }

    // 2. 执行高层 moveTo 寻路行驶（抵达后若仍在等待云端响应且处于交战态，自动切换周边锚点巡弋）
    if (this.activeTargetBlock != null) {
      const maxCol = ctx.map.dims.widthBlocks - 2
      const maxRow = ctx.map.dims.heightBlocks - 2
      const targetCol = Math.max(1, Math.min(maxCol, this.activeTargetBlock[0]))
      const targetRow = Math.max(1, Math.min(maxRow, this.activeTargetBlock[1]))

      const targetPxX = targetCol * BLOCK_SIZE
      const targetPxY = targetRow * BLOCK_SIZE
      const dist = Math.abs(tank.x - targetPxX) + Math.abs(tank.y - targetPxY)

      if (dist <= 1) {
        this.follower.reset()
        if (this.enableReflexes && this.currentIntent.fire && this.currentIntent.moveTo != null) {
          this.idlePatrolWaitMs -= delta
          if (this.idlePatrolWaitMs <= 0) {
            this.idlePatrolWaitMs = 450
            const baseCol = Math.max(1, Math.min(maxCol, Math.round(this.currentIntent.moveTo[0])))
            const baseRow = Math.max(1, Math.min(maxRow, Math.round(this.currentIntent.moveTo[1])))
            const nextCol = Math.max(
              1,
              Math.min(maxCol, baseCol + (Math.floor(ctx.random() * 7) - 3)),
            )
            const nextRow = Math.max(
              1,
              Math.min(maxRow, baseRow + (Math.floor(ctx.random() * 7) - 3)),
            )
            if (nextCol !== targetCol || nextRow !== targetRow) {
              this.activeTargetBlock = [nextCol, nextRow]
              this.needsReplan = true
            }
          }
        }
      } else {
        if (
          (this.needsReplan || this.lastPlannedMapVersion !== ctx.map.version) &&
          this.replanCooldownMs <= 0
        ) {
          const startSpot = ctx.spotGraph.tankPosToSpot(tank)
          const targetSpot = ctx.spotGraph.blockToSpot(targetCol, targetRow)
          const path = findPath(ctx.spotGraph, startSpot, targetSpot, true)
          this.follower.begin(ctx.spotGraph, tank, path)
          this.needsReplan = false
          this.lastPlannedMapVersion = ctx.map.version
        }

        if (!this.follower.done) {
          const stepRes = this.follower.step(tank, delta)
          if (stepRes.status === 'blocked') {
            this.needsReplan = true
            this.replanCooldownMs = 250
            return null
          }
          if (stepRes.status === 'moving') {
            return stepRes.move
          }
        }
      }
    }

    if (this.currentIntent.face && tank.direction !== this.currentIntent.face) {
      return { type: 'turn', direction: this.currentIntent.face }
    }

    return null
  }

  fire(_tank: Tank, _ctx: AIContext, _delta: number): boolean {
    return Boolean(this.currentIntent?.fire)
  }
}
