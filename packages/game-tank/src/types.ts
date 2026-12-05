export type Direction = 'up' | 'down' | 'left' | 'right'

export interface Point {
  x: number
  y: number
}

export type TankColor =
  | 'yellow'
  | 'green'
  | 'silver'
  | 'red'
  | 'cyan'
  | 'purple'
  | 'orange'
  | 'pink'

export type Input =
  | { type: 'turn'; direction: Direction }
  | { type: 'forward'; maxDistance?: number }
  | { type: 'move'; direction: Direction; maxDistance?: number }

export type ExplosionShape = 's0' | 's1' | 's2' | 'b0' | 'b1'

export interface MapDimensions {
  readonly widthBlocks: number
  readonly heightBlocks: number
  readonly fieldWidth: number
  readonly fieldHeight: number
  readonly brickCols: number
  readonly brickRows: number
  readonly steelCols: number
  readonly steelRows: number
  readonly spotCols: number
  readonly spotRows: number
}

export function createMapDimensions(widthBlocks = 32, heightBlocks = 24): MapDimensions {
  return {
    widthBlocks,
    heightBlocks,
    fieldWidth: widthBlocks * 16,
    fieldHeight: heightBlocks * 16,
    brickCols: widthBlocks * 4,
    brickRows: heightBlocks * 4,
    steelCols: widthBlocks * 2,
    steelRows: heightBlocks * 2,
    spotCols: widthBlocks * 2,
    spotRows: heightBlocks * 2,
  }
}

export interface TankIntent {
  /** 目标格点坐标 [col, row]（单位 16px block） */
  moveTo?: [number, number]
  /** 到达目标或停止后希望面朝的方向 */
  face?: Direction
  /** 是否持续开火（冷却结束即自动发射） */
  fire?: boolean
  /** 思考过程（仅推送给观战端，对手不可见） */
  thought?: string
  /** 跨决策窗口保留的短期记忆摘要 */
  memory?: string
}

export interface TankObservation {
  tick: number
  timeLeft: number
  mapSize: [number, number]
  me: {
    id: string
    pos: [number, number]
    pixelPos: [number, number]
    face: Direction
    hp: number
    alive: boolean
    respawnIn: number
    cooldown: number
    invincible: boolean
  }
  enemies: Array<{
    id: string
    name: string
    pos: [number, number]
    face: Direction
    distanceBlocks: number
    lineOfFire: string
    invincible: boolean
  }>
  stealthedEnemyCount: number
  bullets: Array<{
    pos: [number, number]
    gridPos: [number, number]
    dir: Direction
    owner: string
    willHitMe: boolean
    etaSeconds?: number
  }>
  tacticalAlerts: string[]
  /** 以自身为中心的局部字符视野图（每行格式 "y08:..B.@..E."），大幅降低 Token 并提升模型空间直觉 */
  localView: {
    colRange: [number, number]
    rowRange: [number, number]
    rows: string[]
  }
  events: string[]
  lastMemory?: string
}

export interface TankWelcomeState {
  type: 'welcome'
  gameId: 'tank'
  mapId: string
  map: {
    widthBlocks: number
    heightBlocks: number
    terrainVersion: number
    bricks: number[]
    steels: number[]
    rivers: number[]
    forests: number[]
  }
}

export interface TankFastFrame {
  type: 'frame'
  tick: number
  gameTimeMs: number
  /** [id, x, y, face, alive(0|1), moving(0|1), helmetMs] */
  tanks: Array<[string, number, number, Direction, 0 | 1, 0 | 1, number]>
  /** [id, x, y, dir] */
  bullets: Array<[number, number, number, Direction]>
  /** [id, x, y, kind, shape] */
  explosions: Array<[number, number, number, 'small' | 'big', ExplosionShape]>
  terrainDelta?: {
    version: number
    removedBricks: number[]
    removedSteels: number[]
  }
}

export interface TankSpectatorState {
  type: 'snapshot'
  tick: number
  gameTimeMs: number
  timeLeft: number
  tanks: Array<{
    id: string
    name: string
    model?: string
    isBot?: boolean
    color: TankColor
    pos: [number, number]
    face: Direction
    hp: number
    maxHp: number
    alive: boolean
    moving: boolean
    helmetMs: number
    respawnMs: number
    targetPos: [number, number] | null
    firing: boolean
    thought: string | null
    plan: string | null
  }>
  bullets: Array<{
    id: number
    pos: [number, number]
    dir: Direction
    owner: string
  }>
  explosions: Array<{
    id: number
    pos: [number, number]
    kind: 'small' | 'big'
    shape: ExplosionShape
  }>
  terrainDelta?: {
    version: number
    removedBricks: number[]
    removedSteels: number[]
  }
  scoreboard: Array<{
    id: string
    name: string
    model?: string
    color: TankColor
    hp: number
    maxHp: number
    alive: boolean
    kills: number
    deaths: number
    score: number
  }>
}
