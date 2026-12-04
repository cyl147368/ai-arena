import PathFollower from '../ai/path-follower'
import { findPath } from '../ai/pathfinding'
import { BLOCK_SIZE, TANK_SIZE } from '../constants'
import type Bullet from '../entities/Bullet'
import type Tank from '../entities/Tank'
import { canTankMove } from '../physics/collision'
import { getDirectionInfo, primaryDirectionTo } from '../physics/geometry'
import type { Direction, Input } from '../types'
import type { AIContext, TankController } from './Controller'

/**
 * 确定性内置战术 Bot（无帧间方向抖动）：
 * 使用状态持续计时器锁定规避方向与瞄准方向，行动果断丝滑。
 */
export class RandomBot implements TankController {
  private readonly follower = new PathFollower()
  private decisionCooldownMs = 0
  private dodgeDir: Direction | null = null
  private dodgeRemainMs = 0
  private engageDir: Direction | null = null
  private engageRemainMs = 0
  private wantFire = false
  private thought: string | null = '初始化巡逻模块'

  constructor(readonly playerId: string) {}

  getThought(): string | null {
    return this.thought
  }

  getMemory(): string | undefined {
    return undefined
  }

  private findThreateningBullet(tank: Tank, bullets: Bullet[]): Bullet | null {
    const cx = tank.x + TANK_SIZE / 2
    const cy = tank.y + TANK_SIZE / 2
    for (const b of bullets) {
      if (b.ownerId === tank.ownerId) continue
      const dx = b.x - cx
      const dy = b.y - cy
      if (Math.hypot(dx, dy) > 9 * BLOCK_SIZE) continue
      if (b.direction === 'right' && dx < 0 && Math.abs(dy) < 13) return b
      if (b.direction === 'left' && dx > 0 && Math.abs(dy) < 13) return b
      if (b.direction === 'down' && dy < 0 && Math.abs(dx) < 13) return b
      if (b.direction === 'up' && dy > 0 && Math.abs(dx) < 13) return b
    }
    return null
  }

  private pickPassableDodgeDir(tank: Tank, perpDirs: [Direction, Direction], ctx: AIContext): Direction {
    for (const candidate of perpDirs) {
      const { axis, delta } = getDirectionInfo(candidate)
      const origX = tank.x
      const origY = tank.y
      tank.x = axis === 'x' ? origX + delta * 8 : tank.rx
      tank.y = axis === 'y' ? origY + delta * 8 : tank.ry
      const ok = canTankMove(ctx.world, tank)
      tank.x = origX
      tank.y = origY
      if (ok) return candidate
    }
    return perpDirs[0]
  }

  move(tank: Tank, ctx: AIContext, delta: number): Input | null {
    this.decisionCooldownMs -= delta
    if (this.dodgeRemainMs > 0) this.dodgeRemainMs -= delta
    if (this.engageRemainMs > 0) this.engageRemainMs -= delta

    // 1. 持续执行已锁定的侧向躲弹动作（杜绝逐帧来回抽搐）
    if (this.dodgeRemainMs > 0 && this.dodgeDir != null) {
      this.wantFire = true
      return { type: 'move', direction: this.dodgeDir }
    }

    const threat = this.findThreateningBullet(tank, ctx.bullets)
    if (threat != null) {
      const perpDirs: [Direction, Direction] =
        threat.direction === 'left' || threat.direction === 'right'
          ? ctx.random() < 0.5
            ? ['up', 'down']
            : ['down', 'up']
          : ctx.random() < 0.5
            ? ['left', 'right']
            : ['right', 'left']
      this.dodgeDir = this.pickPassableDodgeDir(tank, perpDirs, ctx)
      this.dodgeRemainMs = 340
      this.engageRemainMs = 0
      this.follower.reset()
      this.wantFire = true
      this.thought = '发现来袭炮弹，侧向紧急规避！'
      return { type: 'move', direction: this.dodgeDir }
    }

    // 2. 持续执行同轴对射锁定（不与巡逻路径来回抢方向）
    if (this.engageRemainMs > 0 && this.engageDir != null) {
      this.wantFire = true
      if (tank.direction !== this.engageDir) {
        return { type: 'turn', direction: this.engageDir }
      }
      return null
    }

    const enemies = ctx.tanks.filter((t) => t.alive && t.ownerId !== tank.ownerId)
    for (const enemy of enemies) {
      const dx = enemy.x - tank.x
      const dy = enemy.y - tank.y
      const dist = Math.hypot(dx, dy)
      if (dist <= 9 * BLOCK_SIZE && (Math.abs(dx) < 10 || Math.abs(dy) < 10)) {
        this.engageDir = primaryDirectionTo(tank, enemy)
        this.engageRemainMs = 420
        this.wantFire = true
        this.thought = `锁定同轴目标 ${enemy.name}，精准射击！`
        if (tank.direction !== this.engageDir) {
          return { type: 'turn', direction: this.engageDir }
        }
        return null
      }
    }

    // 3. 寻路巡逻或包抄追击
    if (this.follower.done || this.decisionCooldownMs <= 0) {
      this.decisionCooldownMs = 1500 + Math.floor(ctx.random() * 1000)
      const startSpot = ctx.spotGraph.tankPosToSpot(tank)

      let targetSpot: number
      if (enemies.length > 0 && ctx.random() < 0.7) {
        const targetEnemy = enemies[Math.floor(ctx.random() * enemies.length)]
        targetSpot = ctx.spotGraph.tankPosToSpot(targetEnemy)
        this.thought = `包抄追击 ${targetEnemy.name}`
      } else {
        const randCol = 1 + Math.floor(ctx.random() * (ctx.map.dims.widthBlocks - 2))
        const randRow = 1 + Math.floor(ctx.random() * (ctx.map.dims.heightBlocks - 2))
        targetSpot = ctx.spotGraph.blockToSpot(randCol, randRow)
        this.thought = `机动前往战区 (${randCol}, ${randRow})`
      }

      const path = findPath(ctx.spotGraph, startSpot, targetSpot, true)
      this.follower.begin(ctx.spotGraph, tank, path)
      this.wantFire = ctx.random() < 0.8
    }

    const res = this.follower.step(tank, delta)
    if (res.status === 'blocked') {
      this.follower.reset()
      this.decisionCooldownMs = 0
      this.wantFire = true
      return null
    }
    return res.move
  }

  fire(_tank: Tank, _ctx: AIContext, _delta: number): boolean {
    return this.wantFire
  }
}
