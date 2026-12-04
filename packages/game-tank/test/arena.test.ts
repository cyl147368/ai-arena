import { describe, expect, it } from 'vitest'
import { DEFAULT_STEP_MS, type PlayerMeta } from '@ai-arena/engine-core'
import { TankGame } from '../src'

describe('TankGame Arena FFA Determinism, Fog of War & LlmController', () => {
  it('runs a full 180-second (10,800 ticks) 4-bot FFA match deterministically', () => {
    const players: PlayerMeta[] = [
      { id: 'b1', name: 'AlphaBot', isBot: true },
      { id: 'b2', name: 'BravoBot', isBot: true },
      { id: 'b3', name: 'CharlieBot', isBot: true },
      { id: 'b4', name: 'DeltaBot', isBot: true },
    ]

    const runMatch = (seed: number) => {
      const game = new TankGame()
      game.reset({ seed, mapId: 'mixed', durationSeconds: 180 }, players)
      while (!game.isOver()) {
        game.step(DEFAULT_STEP_MS)
      }
      return {
        results: game.results(),
        finalState: game.spectatorState(),
        ascii: game.renderAscii(),
      }
    }

    const r1 = runMatch(20261204)
    const r2 = runMatch(20261204)

    expect(r1.results).toEqual(r2.results)
    expect(r1.finalState.tanks).toEqual(r2.finalState.tanks)
    expect(r1.ascii).toBe(r2.ascii)
    expect(r1.finalState.tick).toBeGreaterThanOrEqual(10800)
  })

  it('enforces 8-block fog of war, 2-block forest stealth, and hides enemy thoughts', () => {
    // Construct controlled custom match via open map
    const game = new TankGame()
    const players: PlayerMeta[] = [
      { id: 'p1', name: 'PlayerOne', model: 'gpt-test' },
      { id: 'p2', name: 'PlayerTwo', model: 'deepseek-test' },
    ]
    game.reset({ seed: 42, mapId: 'open', durationSeconds: 60 }, players)

    game.applyAction('p2', {
      face: 'left',
      fire: false,
      thought: '秘密计划：绕后偷袭 p1',
      memory: 'p1 可能在左上角',
    })

    // Open-ground enemies are detected on battlefield radar, but their secret thoughts stay hidden!
    const obs1 = game.observe('p1')
    expect(obs1.localView.rows.length).toBeGreaterThan(0)
    expect(obs1.enemies.length).toBe(1)
    expect(obs1.enemies[0].lineOfFire).toBeDefined()
    expect(JSON.stringify(obs1)).not.toContain('秘密计划')

    // Spectator sees both thought and active plan (memory) of all tanks
    const spec = game.spectatorState()
    const p2Spec = spec.tanks.find((t) => t.id === 'p2')
    expect(p2Spec?.thought).toBe('秘密计划：绕后偷袭 p1')
    expect(p2Spec?.plan).toBe('p1 可能在左上角')

    // p2 receives its own lastMemory in next observation
    const obs2 = game.observe('p2')
    expect(obs2.lastMemory).toBe('p1 可能在左上角')

    // Move both tanks next to a forest tile on OPEN_MAP: (9, 6) is 'F'
    game.applyAction('p2', { moveTo: [9, 6], face: 'down' })
    game.applyAction('p1', { moveTo: [6, 6], face: 'right' })

    for (let i = 0; i < 900; i += 1) {
      game.step(DEFAULT_STEP_MS)
    }

    // Now p2 is at (9, 6) inside forest, p1 is at (6, 6) — 3 blocks away (> 2 blocks forest stealth!)
    // Radar hides p2's coordinates and reports stealthedEnemyCount = 1!
    const obsForestFar = game.observe('p1')
    expect(obsForestFar.me.pos).toEqual([6, 6])
    expect(obsForestFar.enemies.find((e) => e.id === 'p2')).toBeUndefined()
    expect(obsForestFar.stealthedEnemyCount).toBe(1)

    // Move p1 to (8, 6) — 1 block away (<= 2 blocks), p2 inside forest becomes visible!
    game.applyAction('p1', { moveTo: [8, 6], face: 'right', fire: false })
    for (let i = 0; i < 240; i += 1) {
      game.step(DEFAULT_STEP_MS)
    }
    const obsForestClose = game.observe('p1')
    expect(obsForestClose.enemies.find((e) => e.id === 'p2')).toBeDefined()

    // Verify one-shot lethal kill: p1 fires one shell into p2 -> instant kill + big explosion!
    game.applyAction('p1', { face: 'right', fire: true })
    let sawKillEvent = false
    for (let i = 0; i < 60; i += 1) {
      const evs = game.step(DEFAULT_STEP_MS)
      if (evs.some((e) => e.type === 'kill' && e.actorId === 'p1' && e.targetId === 'p2')) {
        sawKillEvent = true
        break
      }
    }
    expect(sawKillEvent).toBe(true)
    const afterKillSnap = game.spectatorState()
    expect(afterKillSnap.tanks.find((t) => t.id === 'p2')?.alive).toBe(false)
    expect(afterKillSnap.explosions.some((e) => e.kind === 'big')).toBe(true)
  })
})
