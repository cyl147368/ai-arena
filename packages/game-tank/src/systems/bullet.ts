// Adapted from feichao93/battle-city (MIT License), Copyright (c) 2026 feichao93

import { BULLET_SIZE, STEEL_POWER } from '../constants'
import type Bullet from '../entities/Bullet'
import Explosion from '../entities/Explosion'
import type Tank from '../entities/Tank'
import type TerrainMap from '../map/TerrainMap'
import {
  borderCollisionRect,
  bulletMBR,
  explosionPosFromRects,
  getBulletCollision,
  spreadBullet,
} from '../physics/bullet-collision'
import { getDirectionInfo, testCollide, type Rect } from '../physics/geometry'
import type { Point } from '../types'

interface BulletCollisions {
  rects: Rect[]
  explode: boolean
  any: boolean
  hitBrick: boolean
  hitSteel: boolean
  hitBorder: boolean
  stop: Point | null
}

function emptyCollisions(): BulletCollisions {
  return {
    rects: [],
    explode: false,
    any: false,
    hitBrick: false,
    hitSteel: false,
    hitBorder: false,
    stop: null,
  }
}

function keepEarlier(b: Bullet, c: BulletCollisions, p: Point): void {
  const travelled = (q: Point) => Math.abs(q.x - b.lastX) + Math.abs(q.y - b.lastY)
  if (c.stop == null || travelled(p) < travelled(c.stop)) {
    c.stop = p
  }
}

export interface BulletTankHit {
  bullet: Bullet
  target: Tank
  blockedByHelmet: boolean
}

export interface BulletStepOutcome {
  hits: BulletTankHit[]
  removedBricks: number[]
  removedSteels: number[]
}

export function updateBullets(
  bullets: Bullet[],
  map: TerrainMap,
  explosions: Explosion[],
  delta: number,
  tanks: Tank[],
  allocateExplosionId: () => number,
): BulletStepOutcome {
  const outcome: BulletStepOutcome = {
    hits: [],
    removedBricks: [],
    removedSteels: [],
  }

  if (bullets.length === 0) {
    return outcome
  }

  const { fieldWidth, fieldHeight } = map.dims

  // 1. 移动子弹并记录上一帧位置
  for (const b of bullets) {
    b.lastX = b.x
    b.lastY = b.y
    const { axis, delta: sign } = getDirectionInfo(b.direction)
    if (axis === 'x') {
      b.x += sign * b.speed * delta
    } else {
      b.y += sign * b.speed * delta
    }
  }

  const infoMap = new Map<number, BulletCollisions>()
  const info = (b: Bullet): BulletCollisions => {
    let c = infoMap.get(b.bulletId)
    if (c == null) {
      c = emptyCollisions()
      infoMap.set(b.bulletId, c)
    }
    return c
  }

  // 2. 子弹对撞（双方抵消，截断轨迹，不产生爆炸）
  for (let i = 0; i < bullets.length; i += 1) {
    for (let j = i + 1; j < bullets.length; j += 1) {
      if (bullets[i].ownerId === bullets[j].ownerId) continue
      const hit = getBulletCollision(bullets[i], bullets[j], delta)
      if (hit != null) {
        const [p1, p2] = hit
        const c1 = info(bullets[i])
        const c2 = info(bullets[j])
        c1.any = true
        c2.any = true
        c1.rects.push({ x: p1.x, y: p1.y, width: 0, height: 0 })
        c2.rects.push({ x: p2.x, y: p2.y, width: 0, height: 0 })
        keepEarlier(bullets[i], c1, p1)
        keepEarlier(bullets[j], c2, p2)
      }
    }
  }

  for (const b of bullets) {
    const stop = infoMap.get(b.bulletId)?.stop
    if (stop != null) {
      b.x = stop.x
      b.y = stop.y
    }
  }

  // 3. 砖块 / 钢块 / 矩形边界检测
  const border = borderCollisionRect(fieldWidth, fieldHeight)
  for (const b of bullets) {
    const mbr = bulletMBR(b)
    const c = info(b)

    for (const idx of map.brickIndicesIn(mbr)) {
      c.any = true
      c.explode = true
      c.hitBrick = true
      c.rects.push(map.brickRectAt(idx))
    }
    for (const idx of map.steelIndicesIn(mbr)) {
      c.any = true
      c.explode = true
      c.hitSteel = true
      c.rects.push(map.steelRectAt(idx))
    }
    if (
      b.x <= 0 ||
      b.x + BULLET_SIZE >= fieldWidth ||
      b.y <= 0 ||
      b.y + BULLET_SIZE >= fieldHeight
    ) {
      c.any = true
      c.explode = true
      c.hitBorder = true
      c.rects.push(border)
    }
  }

  // 4. 子弹 vs 坦克（FFA 混战：除自己与同队外均可命中）
  for (const b of bullets) {
    const mbr = bulletMBR(b)
    const c = info(b)
    for (const tank of tanks) {
      if (!tank.alive || tank.ownerId === b.ownerId) {
        continue
      }
      if (b.teamId != null && b.teamId === tank.teamId) {
        continue
      }
      if (!testCollide(tank.rect(), mbr, -0.02)) {
        continue
      }
      c.any = true
      if (tank.helmetDuration > 0) {
        // 护盾格挡时仍生成小火花反馈，让观众清晰看到子弹撞在无敌护盾上
        explosions.push(
          new Explosion(allocateExplosionId(), { x: b.x + 2, y: b.y + 2 }, 'small'),
        )
        outcome.hits.push({ bullet: b, target: tank, blockedByHelmet: true })
        break
      }
      c.explode = true
      c.rects.push(tank.rect())
      outcome.hits.push({ bullet: b, target: tank, blockedByHelmet: false })
      break
    }
  }

  // 5. 结算爆炸落点与地形破坏
  for (const b of bullets) {
    const c = infoMap.get(b.bulletId)
    if (c == null || !c.any) {
      continue
    }
    b.dead = true

    if (!c.explode) {
      continue
    }

    const pos = explosionPosFromRects(b, c.rects)
    b.x = pos.x
    b.y = pos.y

    explosions.push(new Explosion(allocateExplosionId(), { x: b.x + 2, y: b.y + 2 }, 'small'))

    const spread = spreadBullet(b)
    const removedB = map.removeBricks(map.brickIndicesIn(spread))
    if (removedB.length > 0) {
      outcome.removedBricks.push(...removedB)
    }
    if (b.power >= STEEL_POWER) {
      const removedS = map.removeSteels(map.steelIndicesIn(spread))
      if (removedS.length > 0) {
        outcome.removedSteels.push(...removedS)
      }
    }
  }

  // 6. 原地清理已消亡子弹
  let w = 0
  for (let r = 0; r < bullets.length; r += 1) {
    if (!bullets[r].dead) {
      bullets[w++] = bullets[r]
    }
  }
  bullets.length = w

  return outcome
}
