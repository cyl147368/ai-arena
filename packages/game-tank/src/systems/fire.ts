// Adapted from feichao93/battle-city (MIT License), Copyright (c) 2026 feichao93

import Bullet from '../entities/Bullet'
import type Tank from '../entities/Tank'
import type { Point } from '../types'

export function bulletStartPosition(tank: Tank): Point {
  switch (tank.direction) {
    case 'up':
      return { x: tank.x + 6, y: tank.y }
    case 'down':
      return { x: tank.x + 6, y: tank.y + 12 }
    case 'left':
      return { x: tank.x, y: tank.y + 6 }
    case 'right':
      return { x: tank.x + 12, y: tank.y + 6 }
  }
}

export function fireTank(
  tank: Tank,
  shouldFire: boolean,
  delta: number,
  bullets: Bullet[],
  allocateBulletId: () => number,
): Bullet | null {
  if (!tank.alive) {
    return null
  }

  let nextCooldown = tank.cooldown <= 0 ? 0 : Math.max(0, tank.cooldown - delta)
  let spawned: Bullet | null = null

  if (tank.cooldown <= 0 && shouldFire) {
    const active = bullets.filter((b) => b.tankId === tank.tankId && !b.dead).length
    if (active < tank.bulletLimit) {
      const { x, y } = bulletStartPosition(tank)
      spawned = new Bullet({
        bulletId: allocateBulletId(),
        ownerId: tank.ownerId,
        teamId: tank.teamId,
        tankId: tank.tankId,
        direction: tank.direction,
        speed: tank.bulletSpeed,
        power: tank.bulletPower,
        x,
        y,
      })
      bullets.push(spawned)
      nextCooldown = tank.fireCooldownMs
    }
  }

  tank.cooldown = nextCooldown
  return spawned
}
