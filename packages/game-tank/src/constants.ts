// Adapted from feichao93/battle-city (MIT License), Copyright (c) 2026 feichao93

import type { TankColor } from './types'

export const frame = (n: number): number => (1000 / 60) * n

export const BLOCK_SIZE = 16
export const TANK_SIZE = BLOCK_SIZE
export const BULLET_SIZE = 4
export const STEEL_POWER = 3

export const DEFAULT_WIDTH_BLOCKS = 32
export const DEFAULT_HEIGHT_BLOCKS = 24

export const ITEM_SIZE_MAP = {
  BRICK: 4,
  STEEL: 8,
  RIVER: BLOCK_SIZE,
  FOREST: BLOCK_SIZE,
} as const

export const TANK_COLORS: TankColor[] = [
  'yellow',
  'green',
  'red',
  'cyan',
  'purple',
  'orange',
  'silver',
  'pink',
]

export const TANK_COLOR_PALETTE: Record<TankColor, { light: string; main: string; dark: string }> = {
  yellow: { light: '#FFF2A6', main: '#F0A824', dark: '#7A5000' },
  green: { light: '#B5F7CE', main: '#1FA855', dark: '#0B5228' },
  red: { light: '#FFC2BD', main: '#E0463A', dark: '#6E1812' },
  cyan: { light: '#B8F6FF', main: '#24A8C8', dark: '#0E4E63' },
  purple: { light: '#E5C7FF', main: '#9B59E8', dark: '#461C78' },
  orange: { light: '#FFD8B0', main: '#F27427', dark: '#7A3006' },
  silver: { light: '#F5F7FA', main: '#9AA5B4', dark: '#3E4756' },
  pink: { light: '#FFD1EB', main: '#E8529C', dark: '#731946' },
}

// 经典街机爽快手感数值：一击必杀、机动敏捷、炮弹干脆且中远距可预判规避
export const ARENA_TANK_SPEED = 0.068 // 约 4.25 格/秒
export const ARENA_BULLET_SPEED = 0.145 // 约 9.0 格/秒（坦克速度的 2.1 倍）
export const ARENA_BULLET_POWER = 1
export const ARENA_BULLET_LIMIT = 2
export const ARENA_FIRE_COOLDOWN_MS = 550
export const ARENA_INITIAL_HP = 1 // 一击必杀（经典坦克大战手感）
export const ARENA_SPAWN_HELMET_MS = 600 // 出生 0.6 秒短暂防蹲点保护
export const ARENA_RESPAWN_DELAY_MS = 1600 // 1.6 秒快速复活
export const ARENA_KILL_SCORE = 100
export const ARENA_VISION_BLOCKS = 10
export const ARENA_FOREST_VISION_BLOCKS = 2
export const ARENA_MATCH_DURATION_SECONDS = 180

export const BLOCK_TIMEOUT = 220
export const BLOCK_DISTANCE_THRESHOLD = 0.01
