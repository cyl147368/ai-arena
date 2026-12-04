import type Bullet from '../entities/Bullet'
import type Tank from '../entities/Tank'
import type TerrainMap from '../map/TerrainMap'
import type { CollisionWorld } from '../physics/collision'
import type { SpotGraph } from '../ai/SpotGraph'
import type { Input } from '../types'

export interface AIContext {
  world: CollisionWorld
  map: TerrainMap
  spotGraph: SpotGraph
  tanks: Tank[]
  bullets: Bullet[]
  timeMs: number
  random: () => number
}

export interface TankController {
  move(tank: Tank, ctx: AIContext, delta: number): Input | null
  fire(tank: Tank, ctx: AIContext, delta: number): boolean
  getThought(): string | null
  getMemory(): string | undefined
  getTargetBlock(): [number, number] | null
}
