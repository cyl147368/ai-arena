import { describe, expect, it } from 'vitest'
import {
  BLOCK_SIZE,
  BUILTIN_MAPS,
  Bullet,
  Explosion,
  PathFollower,
  SpotGraph,
  Tank,
  TerrainMap,
  applyTankInput,
  findPath,
  updateBullets,
} from '../src'

describe('Rectangular 32x24 TerrainMap & Built-in Maps', () => {
  it('validates all built-in maps are 32x24 and spawn points are passable', () => {
    for (const [id, def] of Object.entries(BUILTIN_MAPS)) {
      expect(def.lines.length, `map ${id} height`).toBe(24)
      for (const line of def.lines) {
        expect(line.length, `map ${id} row width`).toBe(32)
      }
      const map = TerrainMap.fromDefinition(def)
      expect(map.dims.widthBlocks).toBe(32)
      expect(map.dims.heightBlocks).toBe(24)
      expect(map.dims.fieldWidth).toBe(512)
      expect(map.dims.fieldHeight).toBe(384)

      for (const [col, row] of map.spawnBlocks) {
        const rect = { x: col * BLOCK_SIZE, y: row * BLOCK_SIZE, width: 16, height: 16 }
        expect(map.collideBrick(rect, -0.01), `${id} spawn (${col},${row}) brick`).toBe(false)
        expect(map.collideSteel(rect, -0.01), `${id} spawn (${col},${row}) steel`).toBe(false)
        expect(map.collideRiver(rect, -0.01), `${id} spawn (${col},${row}) river`).toBe(false)
      }
    }
  })

  it('handles brick collision and destruction in bottom-right rectangular region (col > 24)', () => {
    const lines = Array.from({ length: 24 }, (_, r) => {
      if (r === 0 || r === 23) return 'T'.repeat(32)
      const chars: string[] = Array.from({ length: 32 }, (__, c) =>
        c === 0 || c === 31 ? 'T' : '.',
      )
      if (r === 20) chars[28] = 'B'
      return chars.join('')
    })

    const map = TerrainMap.fromLines(lines)
    expect(map.hasBrickInBlock(28, 20)).toBe(true)

    const bullet = new Bullet({
      bulletId: 1,
      ownerId: 'p1',
      tankId: 1,
      direction: 'right',
      speed: 0.5,
      power: 1,
      x: 27 * 16 + 10,
      y: 20 * 16 + 6,
    })
    const explosions: Explosion[] = []
    let expId = 1

    // Advance until hitting brick at block (28, 20)
    let totalRemoved = 0
    for (let i = 0; i < 10; i += 1) {
      const res = updateBullets([bullet], map, explosions, 16.67, [], () => expId++)
      totalRemoved += res.removedBricks.length
      if (bullet.dead) break
    }
    expect(bullet.dead).toBe(true)
    expect(totalRemoved).toBeGreaterThan(0)
    expect(map.version).toBeGreaterThan(0)
  })
})

describe('Bullet continuous collision & Tank 8px turn alignment', () => {
  it('cancels head-on colliding bullets before hitting brick behind them', () => {
    const lines = [
      'TTTTTTTTTT',
      'T........T',
      'T......B.T',
      'T........T',
      'TTTTTTTTTT',
    ]
    const map = TerrainMap.fromLines(lines, [[1, 1]])
    const b1 = new Bullet({
      bulletId: 1,
      ownerId: 'p1',
      tankId: 1,
      direction: 'right',
      speed: 0.4,
      power: 1,
      x: 40,
      y: 2 * 16 + 6,
    })
    const b2 = new Bullet({
      bulletId: 2,
      ownerId: 'p2',
      tankId: 2,
      direction: 'left',
      speed: 0.4,
      power: 1,
      x: 48,
      y: 2 * 16 + 6,
    })

    const bullets = [b1, b2]
    const explosions: Explosion[] = []
    const outcome = updateBullets(bullets, map, explosions, 20, [], () => 1)

    expect(bullets.length).toBe(0)
    expect(explosions.length).toBe(1) // 空中对撞产生火花反馈，且不破坏后方砖块
    expect(outcome.removedBricks.length).toBe(0)
    expect(map.hasBrickInBlock(7, 2)).toBe(true)
  })

  it('does NOT allow a 0-tick newly spawned muzzle bullet to parry an incoming lethal hull hit', () => {
    const lines = [
      'TTTTTTTTTT',
      'T........T',
      'T........T',
      'TTTTTTTTTT',
    ]
    const map = TerrainMap.fromLines(lines, [[1, 1]])
    const targetTank = new Tank({
      tankId: 2,
      ownerId: 'p2',
      name: 'Victim',
      color: 'red',
      direction: 'left',
      x: 80,
      y: 32,
      hp: 1,
    })

    // Incoming bullet from p1 (already flying for 5 ticks, entering targetTank hull at x=80)
    const incoming = new Bullet({
      bulletId: 10,
      ownerId: 'p1',
      tankId: 1,
      direction: 'right',
      speed: 0.15,
      power: 1,
      x: 78.5,
      y: 38,
    })
    incoming.ageTicks = 5

    // Newly spawned bullet from p2 on this exact tick (ageTicks = 0) right at muzzle x=80
    const muzzleNew = new Bullet({
      bulletId: 11,
      ownerId: 'p2',
      tankId: 2,
      direction: 'left',
      speed: 0.15,
      power: 1,
      x: 80,
      y: 38,
    })
    expect(muzzleNew.ageTicks).toBe(0)

    const bullets = [incoming, muzzleNew]
    const explosions: Explosion[] = []
    const outcome = updateBullets(bullets, map, explosions, 16.67, [targetTank], () => 1)

    expect(outcome.hits.length).toBe(1)
    expect(outcome.hits[0].target.ownerId).toBe('p2')
    expect(outcome.hits[0].blockedByHelmet).toBe(false)
    expect(bullets.length).toBe(0) // Both incoming and invalid 0-tick bullet cleaned up
  })

  it('snaps tank position to 8px grid when turning perpendicularly', () => {
    const lines = [
      'TTTTTTTT',
      'T......T',
      'T......T',
      'T......T',
      'TTTTTTTT',
    ]
    const map = TerrainMap.fromLines(lines, [[1, 1]])
    const tank = new Tank({
      tankId: 1,
      ownerId: 'p1',
      name: 'T1',
      color: 'yellow',
      direction: 'right',
      x: 16,
      y: 16,
    })
    const world = { map, tanks: [tank] }

    // Move slightly so x is ~18.25 (near 16)
    applyTankInput(world, tank, { type: 'forward', maxDistance: 2.25 }, 100)
    expect(tank.x).toBeCloseTo(18.25, 2)

    // Perpendicular turn to 'down' snaps x back to 16 (multiple of 8)
    applyTankInput(world, tank, { type: 'turn', direction: 'down' }, 16.67)
    expect(tank.x % 8).toBe(0)
    expect(tank.direction).toBe('down')
  })

  it('finds BFS path around brick wall and falls back when target block is blocked', () => {
    const lines = [
      'TTTTTTTTTT',
      'T........T',
      'T...B....T',
      'T...B....T',
      'T........T',
      'TTTTTTTTTT',
    ]
    const map = TerrainMap.fromLines(lines, [[1, 2]])
    const graph = new SpotGraph(map)

    const start = graph.blockToSpot(1, 2)
    const goal = graph.blockToSpot(6, 2)
    const path = findPath(graph, start, goal)
    expect(path).not.toBeNull()
    expect(path!.length).toBeGreaterThan(4)

    // Target inside brick wall (4, 2) still finds path to adjacent reachable spot
    const blockedTarget = graph.blockToSpot(4, 2)
    const fallbackPath = findPath(graph, start, blockedTarget, true)
    expect(fallbackPath).not.toBeNull()
    expect(fallbackPath!.length).toBeGreaterThan(1)

    // Drive tank along path to goal
    const tank = new Tank({
      tankId: 1,
      ownerId: 'p1',
      name: 'Navigator',
      color: 'green',
      direction: 'right',
      x: 1 * 16,
      y: 2 * 16,
    })
    const follower = new PathFollower()
    expect(follower.begin(graph, tank, path)).toBe(true)

    const world = { map, tanks: [tank] }
    for (let i = 0; i < 600; i += 1) {
      const step = follower.step(tank, 16.67)
      applyTankInput(world, tank, step.move, 16.67)
      if (step.status === 'arrived') break
    }
    expect(follower.done).toBe(true)
    expect(tank.x).toBeCloseTo(6 * 16, 0)
    expect(tank.y).toBeCloseTo(2 * 16, 0)
  })
})
