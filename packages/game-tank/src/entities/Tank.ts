// Adapted from feichao93/battle-city (MIT License), Copyright (c) 2026 feichao93

import {
  ARENA_BULLET_LIMIT,
  ARENA_BULLET_POWER,
  ARENA_BULLET_SPEED,
  ARENA_FIRE_COOLDOWN_MS,
  ARENA_INITIAL_HP,
  ARENA_TANK_SPEED,
  TANK_SIZE,
} from '../constants'
import type { Rect } from '../physics/geometry'
import type { Direction, TankColor } from '../types'

export interface TankInit {
  tankId: number
  ownerId: string
  name: string
  teamId?: string
  color: TankColor
  direction?: Direction
  x: number
  y: number
  hp?: number
  helmetDuration?: number
  moveSpeed?: number
  bulletSpeed?: number
  bulletPower?: number
  bulletLimit?: number
  fireCooldownMs?: number
}

export default class Tank {
  readonly tankId: number
  readonly ownerId: string
  readonly name: string
  readonly teamId?: string
  readonly color: TankColor

  x: number
  y: number
  direction: Direction
  moving = false
  hp: number
  alive = true

  /** 转向预留坐标（8px 栅格对齐） */
  rx: number
  ry: number

  frozenTimeout = 0
  cooldown = 0
  helmetDuration = 0
  respawnTimer = 0

  readonly moveSpeed: number
  readonly bulletSpeed: number
  readonly bulletPower: number
  readonly bulletLimit: number
  readonly fireCooldownMs: number

  constructor(init: TankInit) {
    this.tankId = init.tankId
    this.ownerId = init.ownerId
    this.name = init.name
    this.teamId = init.teamId
    this.color = init.color
    this.direction = init.direction ?? 'up'
    this.x = init.x
    this.y = init.y
    this.rx = init.x
    this.ry = init.y
    this.hp = init.hp ?? ARENA_INITIAL_HP
    this.helmetDuration = init.helmetDuration ?? 0
    this.moveSpeed = init.moveSpeed ?? ARENA_TANK_SPEED
    this.bulletSpeed = init.bulletSpeed ?? ARENA_BULLET_SPEED
    this.bulletPower = init.bulletPower ?? ARENA_BULLET_POWER
    this.bulletLimit = init.bulletLimit ?? ARENA_BULLET_LIMIT
    this.fireCooldownMs = init.fireCooldownMs ?? ARENA_FIRE_COOLDOWN_MS
  }

  rect(): Rect {
    return { x: this.x, y: this.y, width: TANK_SIZE, height: TANK_SIZE }
  }
}
