// Adapted from feichao93/battle-city (MIT License), Copyright (c) 2026 feichao93

import { frame } from '../constants'
import type { ExplosionShape, Point } from '../types'

const SMALL_TIMELINE: ReadonlyArray<{ shape: ExplosionShape; duration: number }> = [
  { shape: 's0', duration: frame(4) },
  { shape: 's1', duration: frame(3) },
  { shape: 's2', duration: frame(2) },
]

const BIG_TIMELINE: ReadonlyArray<{ shape: ExplosionShape; duration: number }> = [
  { shape: 's0', duration: frame(7) },
  { shape: 's1', duration: frame(5) },
  { shape: 's2', duration: frame(7) },
  { shape: 'b0', duration: frame(5) },
  { shape: 'b1', duration: frame(7) },
  { shape: 's2', duration: frame(5) },
]

export type ExplosionKind = 'small' | 'big'

export default class Explosion {
  readonly id: number
  readonly cx: number
  readonly cy: number
  readonly kind: ExplosionKind
  private elapsed = 0
  done = false

  constructor(id: number, center: Point, kind: ExplosionKind) {
    this.id = id
    this.cx = center.x
    this.cy = center.y
    this.kind = kind
  }

  private get timeline(): ReadonlyArray<{ shape: ExplosionShape; duration: number }> {
    return this.kind === 'big' ? BIG_TIMELINE : SMALL_TIMELINE
  }

  shape(): ExplosionShape {
    let acc = 0
    for (const item of this.timeline) {
      acc += item.duration
      if (this.elapsed < acc) {
        return item.shape
      }
    }
    return this.timeline[this.timeline.length - 1].shape
  }

  advance(delta: number): void {
    this.elapsed += delta
    const total = this.timeline.reduce((sum, item) => sum + item.duration, 0)
    if (this.elapsed >= total) {
      this.done = true
    }
  }
}
