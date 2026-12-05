// Adapted from feichao93/battle-city (MIT License), Copyright (c) 2026 feichao93

import { BULLET_SIZE } from '../constants'
import type { Rect } from '../physics/geometry'
import type { Direction } from '../types'

export interface BulletInit {
  bulletId: number
  ownerId: string
  teamId?: string
  tankId: number
  direction: Direction
  speed: number
  power: number
  x: number
  y: number
}

export default class Bullet {
  readonly bulletId: number
  readonly ownerId: string
  readonly teamId?: string
  readonly tankId: number
  readonly direction: Direction
  readonly speed: number
  readonly power: number
  x: number
  y: number
  lastX: number
  lastY: number
  /** 子弹已存活的物理帧数（0 表示本帧刚出膛，不可无伤抵消已贴脸的敌方炮弹） */
  ageTicks = 0
  dead = false

  constructor(init: BulletInit) {
    this.bulletId = init.bulletId
    this.ownerId = init.ownerId
    this.teamId = init.teamId
    this.tankId = init.tankId
    this.direction = init.direction
    this.speed = init.speed
    this.power = init.power
    this.x = init.x
    this.y = init.y
    this.lastX = init.x
    this.lastY = init.y
  }

  rect(): Rect {
    return { x: this.x, y: this.y, width: BULLET_SIZE, height: BULLET_SIZE }
  }

  lastRect(): Rect {
    return { x: this.lastX, y: this.lastY, width: BULLET_SIZE, height: BULLET_SIZE }
  }
}
