// Adapted from feichao93/battle-city (MIT License), Copyright (c) 2026 feichao93

import { BLOCK_SIZE } from '../constants'
import type Tank from '../entities/Tank'
import type TerrainMap from '../map/TerrainMap'
import { isInField, testCollide, type Rect } from './geometry'

export interface CollisionWorld {
  map: TerrainMap
  tanks: Tank[]
  restrictedAreas?: Rect[]
}

function isInFront(other: Rect, tank: Tank): boolean {
  switch (tank.direction) {
    case 'left':
      return other.x < tank.x
    case 'right':
      return other.x > tank.x
    case 'up':
      return other.y < tank.y
    case 'down':
      return other.y > tank.y
  }
}

/**
 * 判断坦克在当前 x/y 是否合法可通行：
 * 检查矩形战场边界、砖块、钢块、河流、受限区域以及前方其他存活坦克。
 * 森林（forest）不阻挡移动。
 */
export function canTankMove(world: CollisionWorld, tank: Tank, threshold = -0.01): boolean {
  const rect = tank.rect()
  const { map } = world

  if (!isInField(rect, map.dims.fieldWidth, map.dims.fieldHeight)) {
    return false
  }
  if (map.collideBrick(rect, threshold)) {
    return false
  }
  if (map.collideSteel(rect, threshold)) {
    return false
  }
  if (map.collideRiver(rect, threshold)) {
    return false
  }
  if (world.restrictedAreas?.some((area) => testCollide(area, rect, threshold))) {
    return false
  }

  for (const other of world.tanks) {
    if (other === tank || !other.alive) {
      continue
    }
    const otherRect: Rect = { x: other.rx, y: other.ry, width: BLOCK_SIZE, height: BLOCK_SIZE }
    if (isInFront(otherRect, tank) && testCollide(otherRect, rect, threshold)) {
      return false
    }
  }

  return true
}
