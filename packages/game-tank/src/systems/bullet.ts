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
  sparkOnly: boolean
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
    sparkOnly: false,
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

  // 预检哪些飞行中的子弹（ageTicks >= 1）本帧已经直接命中了敌方车体：
  // 防止挨打坦克在同一帧刚刷出 ageTicks=0 的炮口新子弹把必死一击“隐形抵消”！
  const lethalOnHullBulletIds = new Set<number>()
  for (const b of bullets) {
    if (b.ageTicks === 0) continue
    const mbr = bulletMBR(b)
    for (const tank of tanks) {
      if (!tank.alive || tank.ownerId === b.ownerId) continue
      if (b.teamId != null && b.teamId === tank.teamId) continue
      if (testCollide(tank.rect(), mbr, 0.4)) {
        lethalOnHullBulletIds.add(b.bulletId)
        break
      }
    }
  }

  // 2. 子弹空中对撞（产生可见小火花爆炸；但刚出膛 0 帧的子弹不能抵消已命中自身车体的敌弹）
  for (let i = 0; i < bullets.length; i += 1) {
    for (let j = i + 1; j < bullets.length; j += 1) {
      const bi = bullets[i]
      const bj = bullets[j]
      if (bi.ownerId === bj.ownerId) continue
      if (
        (bi.ageTicks === 0 && lethalOnHullBulletIds.has(bj.bulletId)) ||
        (bj.ageTicks === 0 && lethalOnHullBulletIds.has(bi.bulletId))
      ) {
        continue
      }
      const hit = getBulletCollision(bi, bj, delta)
      if (hit != null) {
        const [p1, p2] = hit
        const c1 = info(bi)
        const c2 = info(bj)
        c1.any = true
        c2.any = true
        c1.sparkOnly = true
        c1.rects.push({ x: p1.x, y: p1.y, width: 0, height: 0 })
        c2.rects.push({ x: p2.x, y: p2.y, width: 0, height: 0 })
        keepEarlier(bi, c1, p1)
        keepEarlier(bj, c2, p2)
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

  // 3. 子弹 vs 坦克（优先于末端墙体检测，且放宽 0.4px 边缘判定使视觉擦中必死！）
  const killedTankIdsThisStep = new Set<number>()
  for (const b of bullets) {
    const c = info(b)
    if (c.sparkOnly) continue // 已在空中与敌弹对撞抵消

    const mbr = bulletMBR(b)
    for (const tank of tanks) {
      if (!tank.alive || tank.ownerId === b.ownerId || killedTankIdsThisStep.has(tank.tankId)) {
        continue
      }
      if (b.teamId != null && b.teamId === tank.teamId) {
        continue
      }
      if (!testCollide(tank.rect(), mbr, 0.4)) {
        continue
      }
      c.any = true
      if (tank.helmetDuration > 0) {
        c.sparkOnly = true
        outcome.hits.push({ bullet: b, target: tank, blockedByHelmet: true })
        break
      }
      c.explode = true
      c.rects.push(tank.rect())
      outcome.hits.push({ bullet: b, target: tank, blockedByHelmet: false })
      if (tank.hp <= b.power) {
        killedTankIdsThisStep.add(tank.tankId)
      }
      break
    }
  }

  // 若某坦克在本帧已被击穿，其同帧刚刷出的 0 帧炮口子弹一并作废
  if (killedTankIdsThisStep.size > 0) {
    for (const b of bullets) {
      if (b.ageTicks === 0 && killedTankIdsThisStep.has(b.tankId)) {
        b.dead = true
      }
    }
  }

  // 4. 砖块 / 钢块 / 矩形边界检测
  const border = borderCollisionRect(fieldWidth, fieldHeight)
  for (const b of bullets) {
    if (b.dead) continue
    const mbr = bulletMBR(b)
    const c = info(b)
    if (c.any) continue // 已命中坦克或对撞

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

  // 5. 结算爆炸落点与地形破坏
  for (const b of bullets) {
    if (b.dead) continue
    const c = infoMap.get(b.bulletId)
    if (c == null || !c.any) {
      b.ageTicks += 1
      continue
    }
    b.dead = true

    if (c.sparkOnly && !c.explode) {
      explosions.push(new Explosion(allocateExplosionId(), { x: b.x + 2, y: b.y + 2 }, 'small'))
      continue
    }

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
