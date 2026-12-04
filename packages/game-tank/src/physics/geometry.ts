// Adapted from feichao93/battle-city (MIT License), Copyright (c) 2026 feichao93

import type { Direction, Point } from '../types'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export function between(min: number, value: number, max: number, threshold = 0): boolean {
  return min - threshold <= value && value <= max + threshold
}

export function testCollide(a: Rect, b: Rect, threshold = 0): boolean {
  return (
    between(a.x - b.width, b.x, a.x + a.width, threshold) &&
    between(a.y - b.height, b.y, a.y + a.height, threshold)
  )
}

export function isInField(rect: Rect, fieldWidth: number, fieldHeight: number): boolean {
  return (
    between(0, rect.x, fieldWidth - rect.width) &&
    between(0, rect.y, fieldHeight - rect.height)
  )
}

export const round8 = (x: number): number => Math.round(x / 8) * 8
export const floor8 = (x: number): number => Math.floor(x / 8) * 8
export const ceil8 = (x: number): number => Math.ceil(x / 8) * 8

export function isPerpendicular(d1: Direction, d2: Direction): boolean {
  const v1 = d1 === 'up' || d1 === 'down'
  const v2 = d2 === 'up' || d2 === 'down'
  return v1 !== v2
}

export function getDirectionInfo(direction: Direction): { axis: 'x' | 'y'; delta: 1 | -1 } {
  switch (direction) {
    case 'up':
      return { axis: 'y', delta: -1 }
    case 'down':
      return { axis: 'y', delta: 1 }
    case 'left':
      return { axis: 'x', delta: -1 }
    case 'right':
      return { axis: 'x', delta: 1 }
  }
}

/** 计算从 from 指向 to 的主轴方向（用于寻路分段行进） */
export function primaryDirectionTo(from: Point, to: Point): Direction {
  const dx = to.x - from.x
  const dy = to.y - from.y
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? 'right' : 'left'
  }
  return dy >= 0 ? 'down' : 'up'
}
