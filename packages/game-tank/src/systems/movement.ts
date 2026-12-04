// Adapted from feichao93/battle-city (MIT License), Copyright (c) 2026 feichao93

import type Tank from '../entities/Tank'
import { canTankMove, type CollisionWorld } from '../physics/collision'
import { ceil8, floor8, getDirectionInfo, isPerpendicular, round8 } from '../physics/geometry'
import type { Direction, Input } from '../types'

/**
 * 转向后更新预留坐标：把沿当前移动轴的坐标吸附到 8px 栅格，
 * 使下次垂直转弯时能顺滑拐入 16px 通道而不卡墙角。
 */
function updateReserved(world: CollisionWorld, tank: Tank): void {
  const { axis } = getDirectionInfo(tank.direction)
  const coord = tank[axis]
  const floor = floor8(coord)
  const ceil = ceil8(coord)

  tank[axis] = floor
  const canFloor = canTankMove(world, tank)
  tank[axis] = ceil
  const canCeil = canTankMove(world, tank)
  tank[axis] = coord

  let aligned: number
  if (!canFloor) {
    aligned = ceil
  } else if (!canCeil) {
    aligned = floor
  } else {
    aligned = round8(coord)
  }

  if (axis === 'x') {
    tank.rx = aligned
    tank.ry = tank.y
  } else {
    tank.rx = tank.x
    tank.ry = aligned
  }
}

function alignAndTurn(tank: Tank, targetDir: Direction): void {
  if (tank.direction === targetDir) return
  if (isPerpendicular(targetDir, tank.direction)) {
    tank.x = tank.rx
    tank.y = tank.ry
  }
  tank.direction = targetDir
}

function moveForward(world: CollisionWorld, tank: Tank, distance: number): boolean {
  const { axis, delta: sign } = getDirectionInfo(tank.direction)
  const prev = tank[axis]
  tank[axis] = prev + sign * distance
  if (canTankMove(world, tank)) {
    updateReserved(world, tank)
    return true
  }
  tank[axis] = prev
  return false
}

export function applyTankInput(
  world: CollisionWorld,
  tank: Tank,
  input: Input | null,
  delta: number,
): void {
  if (!tank.alive) {
    tank.moving = false
    return
  }

  if (input == null) {
    tank.moving = false
    return
  }

  if (input.type === 'turn') {
    alignAndTurn(tank, input.direction)
    tank.moving = false
    return
  }

  if (input.type === 'move') {
    alignAndTurn(tank, input.direction)
  }

  if (tank.frozenTimeout > 0) {
    tank.moving = false
    return
  }

  const distance = Math.min(delta * tank.moveSpeed, input.maxDistance ?? Infinity)
  if (distance <= 0) {
    tank.moving = false
    return
  }

  if (moveForward(world, tank, distance)) {
    tank.moving = true
  } else {
    tank.moving = false
  }
}
