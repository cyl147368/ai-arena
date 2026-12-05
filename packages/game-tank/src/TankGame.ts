import type { Game, GameConfig, GameEvent, GameResult, PlayerMeta } from '@ai-arena/engine-core'
import { SpotGraph } from './ai/SpotGraph'
import {
  ARENA_FOREST_VISION_BLOCKS,
  ARENA_INITIAL_HP,
  ARENA_KILL_SCORE,
  ARENA_MATCH_DURATION_SECONDS,
  ARENA_RESPAWN_DELAY_MS,
  ARENA_SPAWN_HELMET_MS,
  ARENA_VISION_BLOCKS,
  BLOCK_SIZE,
  TANK_COLORS,
  TANK_SIZE,
} from './constants'
import type { AIContext, TankController } from './controllers/Controller'
import { LlmController } from './controllers/LlmController'
import { RandomBot } from './controllers/RandomBot'
import type Bullet from './entities/Bullet'
import Explosion from './entities/Explosion'
import Tank from './entities/Tank'
import TerrainMap from './map/TerrainMap'
import { getMapDefinition } from './maps'
import { TANK_ACTION_SCHEMA, buildTankRulesPrompt } from './prompt'
import { seededRandom } from './random'
import { updateBullets } from './systems/bullet'
import { fireTank } from './systems/fire'
import { applyTankInput } from './systems/movement'
import type {
  Direction,
  TankFastFrame,
  TankIntent,
  TankObservation,
  TankSpectatorState,
  TankWelcomeState,
} from './types'

interface PlayerSlot {
  meta: PlayerMeta
  joinIndex: number
  tank: Tank
  controller: TankController
  kills: number
  deaths: number
  survivalMs: number
  hasObservedOnce: boolean
  recentEvents: string[]
}

export class TankGame
  implements Game<TankIntent, TankObservation, TankSpectatorState, TankWelcomeState>
{
  readonly gameId = 'tank'
  readonly name = 'AI 坦克大战'
  readonly actionSchema = TANK_ACTION_SCHEMA

  private config: GameConfig = { seed: 1 }
  private mapId = 'mixed'
  private map!: TerrainMap
  private spotGraph!: SpotGraph
  private cachedGraphVersion = -1
  private random: () => number = seededRandom(1)

  private tick = 0
  private elapsedMs = 0
  private durationMs = ARENA_MATCH_DURATION_SECONDS * 1000
  private initialHp = ARENA_INITIAL_HP
  private nextEntityId = 1

  private slots = new Map<string, PlayerSlot>()
  private bullets: Bullet[] = []
  private explosions: Explosion[] = []

  private deltaRemovedBricks: number[] = []
  private deltaRemovedSteels: number[] = []

  private allocateId = (): number => this.nextEntityId++

  getRulesPrompt(): string {
    const dims = this.map?.dims
    return buildTankRulesPrompt(
      dims?.widthBlocks ?? 32,
      dims?.heightBlocks ?? 24,
      Math.round(this.durationMs / 1000),
      this.config.decisionIntervalMs ?? 2000,
    )
  }

  reset(config: GameConfig, players: PlayerMeta[]): void {
    this.config = config
    this.random = seededRandom(config.seed)
    const mapDef = getMapDefinition(config.mapId)
    this.mapId = mapDef.id
    this.map = TerrainMap.fromDefinition(mapDef)
    this.spotGraph = new SpotGraph(this.map)
    this.cachedGraphVersion = this.map.version

    this.tick = 0
    this.elapsedMs = 0
    this.durationMs = (config.durationSeconds ?? ARENA_MATCH_DURATION_SECONDS) * 1000
    const customHp = Number(config.extra?.tankHp)
    this.initialHp = Number.isFinite(customHp) && customHp >= 1 ? Math.round(customHp) : ARENA_INITIAL_HP
    this.nextEntityId = 1

    this.slots.clear()
    this.bullets = []
    this.explosions = []
    this.deltaRemovedBricks = []
    this.deltaRemovedSteels = []

    // 使用确定性洗牌分配出生点
    const spawns = [...this.map.spawnBlocks]
    for (let i = spawns.length - 1; i > 0; i -= 1) {
      const j = Math.floor(this.random() * (i + 1))
      const tmp = spawns[i]
      spawns[i] = spawns[j]
      spawns[j] = tmp
    }

    players.forEach((meta, idx) => {
      const spawn = spawns[idx % spawns.length]
      const x = spawn[0] * BLOCK_SIZE
      const y = spawn[1] * BLOCK_SIZE
      const color = TANK_COLORS[idx % TANK_COLORS.length]
      const initialFace: Direction = y < this.map.dims.fieldHeight / 2 ? 'down' : 'up'

      const tank = new Tank({
        tankId: this.allocateId(),
        ownerId: meta.id,
        name: meta.name,
        color,
        direction: initialFace,
        x,
        y,
        hp: this.initialHp,
        helmetDuration: ARENA_SPAWN_HELMET_MS,
      })

      const controller: TankController = meta.isBot
        ? new RandomBot(meta.id)
        : new LlmController(meta.id)

      this.slots.set(meta.id, {
        meta,
        joinIndex: idx,
        tank,
        controller,
        kills: 0,
        deaths: 0,
        survivalMs: 0,
        hasObservedOnce: false,
        recentEvents: ['对局开始！出生拥有 2 秒无敌护盾'],
      })
    })
  }

  private ensureSpotGraph(): SpotGraph {
    if (this.cachedGraphVersion !== this.map.version) {
      this.spotGraph = new SpotGraph(this.map)
      this.cachedGraphVersion = this.map.version
    }
    return this.spotGraph
  }

  applyAction(playerId: string, action: TankIntent): void {
    const slot = this.slots.get(playerId)
    if (!slot) return
    if (slot.controller instanceof LlmController) {
      slot.controller.updateIntent(action)
    }
  }

  clearAction(playerId: string): void {
    const slot = this.slots.get(playerId)
    if (!slot) return
    if (slot.controller instanceof LlmController) {
      slot.controller.clearIntent()
    }
  }

  private pickRespawnBlock(excludePlayerId: string): [number, number] {
    const enemies = [...this.slots.values()]
      .filter((s) => s.meta.id !== excludePlayerId && s.tank.alive)
      .map((s) => s.tank)

    let bestSpawn = this.map.spawnBlocks[0]
    let bestMinDist = -1

    for (const candidate of this.map.spawnBlocks) {
      const px = candidate[0] * BLOCK_SIZE
      const py = candidate[1] * BLOCK_SIZE
      // 避免叠在其他存活坦克正上方
      const occupied = enemies.some(
        (e) => Math.abs(e.x - px) < TANK_SIZE && Math.abs(e.y - py) < TANK_SIZE,
      )
      if (occupied) continue

      const minDist =
        enemies.length === 0
          ? 9999
          : Math.min(...enemies.map((e) => Math.hypot(e.x - px, e.y - py)))
      // 加上微小随机扰动打破平局
      const score = minDist + this.random() * 8
      if (score > bestMinDist) {
        bestMinDist = score
        bestSpawn = candidate
      }
    }

    return bestSpawn
  }

  step(dt: number): GameEvent[] {
    if (this.isOver()) {
      return []
    }

    this.tick += 1
    this.elapsedMs += dt
    const events: GameEvent[] = []

    const allTanks = [...this.slots.values()].map((s) => s.tank)
    const graph = this.ensureSpotGraph()
    const ctx: AIContext = {
      world: { map: this.map, tanks: allTanks },
      map: this.map,
      spotGraph: graph,
      tanks: allTanks,
      bullets: this.bullets,
      timeMs: this.elapsedMs,
      random: this.random,
    }

    // 1. 更新状态计时器、复活、控制器移动与开火
    for (const slot of this.slots.values()) {
      const { tank, controller } = slot

      if (!tank.alive) {
        tank.respawnTimer -= dt
        if (tank.respawnTimer <= 0) {
          const [col, row] = this.pickRespawnBlock(slot.meta.id)
          tank.x = col * BLOCK_SIZE
          tank.y = row * BLOCK_SIZE
          tank.rx = tank.x
          tank.ry = tank.y
          tank.hp = this.initialHp
          tank.alive = true
          tank.moving = false
          tank.cooldown = 0
          tank.helmetDuration = ARENA_SPAWN_HELMET_MS
          tank.respawnTimer = 0
          if (controller instanceof LlmController) {
            controller.onRespawn()
          }
          slot.recentEvents.push(`你已在 [${col}, ${row}] 复活（2 秒无敌）`)
          events.push({
            tick: this.tick,
            type: 'respawn',
            actorId: slot.meta.id,
            data: { pos: [col, row] },
          })
        }
        continue
      }

      slot.survivalMs += dt
      if (tank.helmetDuration > 0) {
        tank.helmetDuration = Math.max(0, tank.helmetDuration - dt)
      }
      if (tank.frozenTimeout > 0) {
        tank.frozenTimeout = Math.max(0, tank.frozenTimeout - dt)
      }

      const moveInput = controller.move(tank, ctx, dt)
      applyTankInput(ctx.world, tank, moveInput, dt)

      const wantFire = controller.fire(tank, ctx, dt)
      fireTank(tank, wantFire, dt, this.bullets, this.allocateId)
    }

    // 2. 更新子弹飞行、对撞、地形破坏与命中判定
    const bulletOutcome = updateBullets(
      this.bullets,
      this.map,
      this.explosions,
      dt,
      allTanks,
      this.allocateId,
    )

    if (bulletOutcome.removedBricks.length > 0) {
      this.deltaRemovedBricks.push(...bulletOutcome.removedBricks)
    }
    if (bulletOutcome.removedSteels.length > 0) {
      this.deltaRemovedSteels.push(...bulletOutcome.removedSteels)
    }

    // 3. 结算坦克受击与击杀
    for (const hit of bulletOutcome.hits) {
      const attackerSlot = this.slots.get(hit.bullet.ownerId)
      const targetSlot = this.slots.get(hit.target.ownerId)
      if (!targetSlot || !targetSlot.tank.alive) continue

      if (hit.blockedByHelmet) {
        targetSlot.recentEvents.push(
          `无敌护盾挡住了来自 ${attackerSlot?.meta.name ?? hit.bullet.ownerId} 的子弹`,
        )
        continue
      }

      targetSlot.tank.hp = Math.max(0, targetSlot.tank.hp - hit.bullet.power)
      const fromSide =
        hit.bullet.direction === 'left'
          ? '右方'
          : hit.bullet.direction === 'right'
            ? '左方'
            : hit.bullet.direction === 'up'
              ? '下方'
              : '上方'

      if (targetSlot.tank.hp <= 0) {
        targetSlot.tank.alive = false
        targetSlot.tank.moving = false
        targetSlot.tank.respawnTimer = ARENA_RESPAWN_DELAY_MS
        targetSlot.deaths += 1
        this.explosions.push(
          new Explosion(
            this.allocateId(),
            {
              x: targetSlot.tank.x + TANK_SIZE / 2,
              y: targetSlot.tank.y + TANK_SIZE / 2,
            },
            'big',
          ),
        )

        if (attackerSlot) {
          attackerSlot.kills += 1
          attackerSlot.recentEvents.push(
            `你击毁了 ${targetSlot.meta.name} (+${ARENA_KILL_SCORE}分)`,
          )
        }
        targetSlot.recentEvents.push(
          `你被 ${attackerSlot?.meta.name ?? hit.bullet.ownerId} 从${fromSide}击毁，3 秒后复活`,
        )

        events.push({
          tick: this.tick,
          type: 'kill',
          actorId: hit.bullet.ownerId,
          targetId: targetSlot.meta.id,
        })
      } else {
        if (attackerSlot) {
          attackerSlot.recentEvents.push(
            `你击中了 ${targetSlot.meta.name}（对方剩余 HP ${targetSlot.tank.hp}）`,
          )
        }
        targetSlot.recentEvents.push(
          `你被 ${attackerSlot?.meta.name ?? hit.bullet.ownerId} 从${fromSide}击中，剩余 HP ${targetSlot.tank.hp}`,
        )
        events.push({
          tick: this.tick,
          type: 'hit',
          actorId: hit.bullet.ownerId,
          targetId: targetSlot.meta.id,
          data: { remainingHp: targetSlot.tank.hp },
        })
      }
    }

    // 4. 推进爆炸动画并回收完成的爆炸
    let w = 0
    for (let r = 0; r < this.explosions.length; r += 1) {
      const exp = this.explosions[r]
      exp.advance(dt)
      if (!exp.done) {
        this.explosions[w++] = exp
      }
    }
    this.explosions.length = w

    return events
  }

  /** 检查同一行或同一列两点之间的射界情况 */
  private analyzeLineOfFire(c1: number, r1: number, c2: number, r2: number): string {
    if (c1 !== c2 && r1 !== r2) {
      return 'not_aligned'
    }
    let hasBrick = false
    if (r1 === r2) {
      const dir = c2 > c1 ? 'right' : 'left'
      const lo = Math.min(c1, c2) + 1
      const hi = Math.max(c1, c2) - 1
      for (let c = lo; c <= hi; c += 1) {
        if (this.map.hasSteelInBlock(c, r1)) return `blocked_by_steel_${dir}`
        if (this.map.hasBrickInBlock(c, r1)) hasBrick = true
      }
      return hasBrick ? `brick_cover_${dir}_destructible` : `clear_shot_${dir}`
    } else {
      const dir = r2 > r1 ? 'down' : 'up'
      const lo = Math.min(r1, r2) + 1
      const hi = Math.max(r1, r2) - 1
      for (let r = lo; r <= hi; r += 1) {
        if (this.map.hasSteelInBlock(c1, r)) return `blocked_by_steel_${dir}`
        if (this.map.hasBrickInBlock(c1, r)) hasBrick = true
      }
      return hasBrick ? `brick_cover_${dir}_destructible` : `clear_shot_${dir}`
    }
  }

  observe(playerId: string): TankObservation {
    const slot = this.slots.get(playerId)
    if (!slot) {
      throw new Error(`Player "${playerId}" not found in TankGame`)
    }

    const { tank } = slot
    const myCenterX = tank.x + TANK_SIZE / 2
    const myCenterY = tank.y + TANK_SIZE / 2
    const bulletRadarPx = 15 * BLOCK_SIZE
    const forestVisionPx = ARENA_FOREST_VISION_BLOCKS * BLOCK_SIZE

    const myBlockCol = Math.round(tank.x / BLOCK_SIZE)
    const myBlockRow = Math.round(tank.y / BLOCK_SIZE)

    const enemies: TankObservation['enemies'] = []
    const tacticalAlerts: string[] = []
    let stealthedEnemyCount = 0

    // 1. 全图态势雷达扫描敌坦（仅森林盲区内 >2 格的目标隐身）
    for (const other of this.slots.values()) {
      if (other.meta.id === playerId || !other.tank.alive) continue
      const ecx = other.tank.x + TANK_SIZE / 2
      const ecy = other.tank.y + TANK_SIZE / 2
      const distPx = Math.hypot(ecx - myCenterX, ecy - myCenterY)

      const inForest = this.map.isForestAtPixel(ecx, ecy)
      if (inForest && distPx > forestVisionPx) {
        stealthedEnemyCount += 1
        continue
      }

      const eCol = Math.round(other.tank.x / BLOCK_SIZE)
      const eRow = Math.round(other.tank.y / BLOCK_SIZE)
      const lof = this.analyzeLineOfFire(myBlockCol, myBlockRow, eCol, eRow)

      if (lof.startsWith('clear_shot_')) {
        const aimDir = lof.replace('clear_shot_', '')
        tacticalAlerts.push(
          `🎯 绝佳射界：敌坦 ${other.meta.name} 在 [${eCol},${eRow}] 与你无遮挡同轴！朝 ${aimDir} 开火即可命中（同时警惕对方对射）`,
        )
      }

      enemies.push({
        id: other.meta.id,
        name: other.meta.name,
        pos: [eCol, eRow],
        face: other.tank.direction,
        distanceBlocks: Number((distPx / BLOCK_SIZE).toFixed(1)),
        lineOfFire: lof,
        invincible: other.tank.helmetDuration > 0,
      })
    }

    if (stealthedEnemyCount > 0) {
      tacticalAlerts.push(
        `🌲 隐蔽警告：雷达发现场上另有 ${stealthedEnemyCount} 辆敌坦潜伏在森林盲区，经过森林旁请提前扫射或绕行`,
      )
    }

    // 2. 感知周边飞行子弹并计算精确命中预警（ETA）
    const visibleBullets: TankObservation['bullets'] = []
    for (const b of this.bullets) {
      const dist = Math.hypot(b.x - myCenterX, b.y - myCenterY)
      if (dist > bulletRadarPx) continue

      let willHitMe = false
      let etaSeconds: number | undefined
      if (b.ownerId !== playerId && tank.alive) {
        const dx = myCenterX - b.x
        const dy = myCenterY - b.y
        if (b.direction === 'right' && dx > 0 && Math.abs(dy) < 12) {
          willHitMe = true
          etaSeconds = Number((dx / (b.speed * 1000)).toFixed(2))
        } else if (b.direction === 'left' && dx < 0 && Math.abs(dy) < 12) {
          willHitMe = true
          etaSeconds = Number((-dx / (b.speed * 1000)).toFixed(2))
        } else if (b.direction === 'down' && dy > 0 && Math.abs(dx) < 12) {
          willHitMe = true
          etaSeconds = Number((dy / (b.speed * 1000)).toFixed(2))
        } else if (b.direction === 'up' && dy < 0 && Math.abs(dx) < 12) {
          willHitMe = true
          etaSeconds = Number((-dy / (b.speed * 1000)).toFixed(2))
        }
      }

      const gCol = Math.floor(b.x / BLOCK_SIZE)
      const gRow = Math.floor(b.y / BLOCK_SIZE)
      if (willHitMe) {
        const dodgeHint =
          b.direction === 'left' || b.direction === 'right'
            ? '立即修改 moveTo 向上或向下移动躲避'
            : '立即修改 moveTo 向左或向右移动躲避'
        tacticalAlerts.push(
          `⚠️ 致命弹道预警：来自 ${b.ownerId} 的炮弹位于 [${gCol},${gRow}] 正朝 ${b.direction} 飞向你（预计 ${etaSeconds}s 命中），${dodgeHint}！`,
        )
      }

      visibleBullets.push({
        pos: [Math.round(b.x), Math.round(b.y)],
        gridPos: [gCol, gRow],
        dir: b.direction,
        owner: b.ownerId,
        willHitMe,
        ...(etaSeconds !== undefined ? { etaSeconds } : {}),
      })
    }

    // 构建紧凑局部字符视野图（大幅压缩 Token 开销，让模型一眼看清同行/同列掩体与弹道）
    const viewRadius = 7
    const minCol = Math.max(0, myBlockCol - viewRadius)
    const maxCol = Math.min(this.map.dims.widthBlocks - 1, myBlockCol + viewRadius)
    const minRow = Math.max(0, myBlockRow - viewRadius)
    const maxRow = Math.min(this.map.dims.heightBlocks - 1, myBlockRow + viewRadius)

    const enemyAt = new Set(enemies.map((e) => `${e.pos[0]},${e.pos[1]}`))
    const bulletAt = new Set(visibleBullets.map((b) => `${b.gridPos[0]},${b.gridPos[1]}`))

    const viewRows: string[] = []
    for (let r = minRow; r <= maxRow; r += 1) {
      let line = ''
      for (let c = minCol; c <= maxCol; c += 1) {
        const key = `${c},${r}`
        if (c === myBlockCol && r === myBlockRow) line += '@'
        else if (enemyAt.has(key)) line += 'E'
        else if (bulletAt.has(key)) line += '*'
        else if (this.map.hasSteelInBlock(c, r)) line += 'T'
        else if (this.map.hasBrickInBlock(c, r)) line += 'B'
        else if (this.map.rivers[r * this.map.dims.widthBlocks + c]) line += 'R'
        else if (this.map.forests[r * this.map.dims.widthBlocks + c]) line += 'F'
        else line += '.'
      }
      viewRows.push(`y${String(r).padStart(2, '0')}:${line}`)
    }

    const events = [...slot.recentEvents]
    slot.recentEvents.length = 0
    slot.hasObservedOnce = true

    return {
      tick: this.tick,
      timeLeft: Math.max(0, Number(((this.durationMs - this.elapsedMs) / 1000).toFixed(1))),
      mapSize: [this.map.dims.widthBlocks, this.map.dims.heightBlocks],
      me: {
        id: playerId,
        pos: [myBlockCol, myBlockRow],
        pixelPos: [Math.round(tank.x), Math.round(tank.y)],
        face: tank.direction,
        hp: tank.hp,
        alive: tank.alive,
        respawnIn: tank.alive ? 0 : Number((tank.respawnTimer / 1000).toFixed(1)),
        cooldown: Number((tank.cooldown / 1000).toFixed(2)),
        invincible: tank.helmetDuration > 0,
      },
      enemies,
      stealthedEnemyCount,
      bullets: visibleBullets,
      tacticalAlerts,
      localView: {
        colRange: [minCol, maxCol],
        rowRange: [minRow, maxRow],
        rows: viewRows,
      },
      events,
      ...(slot.controller.getMemory() ? { lastMemory: slot.controller.getMemory() } : {}),
    }
  }

  spectatorWelcome(): TankWelcomeState {
    return {
      type: 'welcome',
      gameId: 'tank',
      mapId: this.mapId,
      map: {
        widthBlocks: this.map.dims.widthBlocks,
        heightBlocks: this.map.dims.heightBlocks,
        terrainVersion: this.map.version,
        bricks: this.map.activeIndices(this.map.bricks),
        steels: this.map.activeIndices(this.map.steels),
        rivers: this.map.activeIndices(this.map.rivers),
        forests: this.map.activeIndices(this.map.forests),
      },
    }
  }

  private consumeTerrainDelta(): TankSpectatorState['terrainDelta'] {
    if (this.deltaRemovedBricks.length === 0 && this.deltaRemovedSteels.length === 0) {
      return undefined
    }
    const delta = {
      version: this.map.version,
      removedBricks: [...this.deltaRemovedBricks],
      removedSteels: [...this.deltaRemovedSteels],
    }
    this.deltaRemovedBricks.length = 0
    this.deltaRemovedSteels.length = 0
    return delta
  }

  spectatorFastFrame(): TankFastFrame {
    const tanks: TankFastFrame['tanks'] = []
    for (const slot of this.slots.values()) {
      tanks.push([
        slot.meta.id,
        Number(slot.tank.x.toFixed(1)),
        Number(slot.tank.y.toFixed(1)),
        slot.tank.direction,
        slot.tank.alive ? 1 : 0,
        slot.tank.moving ? 1 : 0,
        Math.round(slot.tank.helmetDuration),
      ])
    }

    const bullets: TankFastFrame['bullets'] = this.bullets.map((b) => [
      b.bulletId,
      Number(b.x.toFixed(1)),
      Number(b.y.toFixed(1)),
      b.direction,
    ])

    const explosions: TankFastFrame['explosions'] = this.explosions.map((e) => [
      e.id,
      Math.round(e.cx),
      Math.round(e.cy),
      e.kind,
      e.shape(),
    ])

    const terrainDelta = this.consumeTerrainDelta()

    return {
      type: 'frame',
      tick: this.tick,
      gameTimeMs: Number(this.elapsedMs.toFixed(1)),
      tanks,
      bullets,
      explosions,
      ...(terrainDelta ? { terrainDelta } : {}),
    }
  }

  spectatorState(): TankSpectatorState {
    const tanks = [...this.slots.values()].map((slot) => ({
      id: slot.meta.id,
      name: slot.meta.name,
      model: slot.meta.model,
      isBot: slot.meta.isBot,
      color: slot.tank.color,
      pos: [Number(slot.tank.x.toFixed(2)), Number(slot.tank.y.toFixed(2))] as [number, number],
      face: slot.tank.direction,
      hp: slot.tank.hp,
      maxHp: this.initialHp,
      alive: slot.tank.alive,
      moving: slot.tank.moving,
      helmetMs: Math.round(slot.tank.helmetDuration),
      respawnMs: Math.round(slot.tank.respawnTimer),
      targetPos: slot.controller.getTargetBlock(),
      firing: slot.controller.fire(slot.tank, {
        world: { map: this.map, tanks: [] },
        map: this.map,
        spotGraph: this.spotGraph,
        tanks: [],
        bullets: this.bullets,
        timeMs: this.elapsedMs,
        random: this.random,
      }, 0),
      thought: slot.controller.getThought(),
      plan: slot.controller.getMemory() ?? null,
    }))

    const bullets = this.bullets.map((b) => ({
      id: b.bulletId,
      pos: [Number(b.x.toFixed(2)), Number(b.y.toFixed(2))] as [number, number],
      dir: b.direction,
      owner: b.ownerId,
    }))

    const explosions = this.explosions.map((e) => ({
      id: e.id,
      pos: [Math.round(e.cx), Math.round(e.cy)] as [number, number],
      kind: e.kind,
      shape: e.shape(),
    }))

    const sortedSlots = this.getSortedSlots()
    const scoreboard = sortedSlots.map((slot) => ({
      id: slot.meta.id,
      name: slot.meta.name,
      model: slot.meta.model,
      color: slot.tank.color,
      hp: slot.tank.hp,
      maxHp: this.initialHp,
      alive: slot.tank.alive,
      kills: slot.kills,
      deaths: slot.deaths,
      score: slot.kills * ARENA_KILL_SCORE,
    }))

    const terrainDelta = this.consumeTerrainDelta()

    return {
      type: 'snapshot',
      tick: this.tick,
      gameTimeMs: Number(this.elapsedMs.toFixed(2)),
      timeLeft: Math.max(0, Number(((this.durationMs - this.elapsedMs) / 1000).toFixed(1))),
      tanks,
      bullets,
      explosions,
      ...(terrainDelta ? { terrainDelta } : {}),
      scoreboard,
    }
  }

  getTick(): number {
    return this.tick
  }

  isOver(): boolean {
    return this.elapsedMs >= this.durationMs
  }

  private getSortedSlots(): PlayerSlot[] {
    return [...this.slots.values()].sort((a, b) => {
      if (b.kills !== a.kills) return b.kills - a.kills
      if (b.survivalMs !== a.survivalMs) return b.survivalMs - a.survivalMs
      return a.joinIndex - b.joinIndex
    })
  }

  results(): GameResult[] {
    return this.getSortedSlots().map((slot, idx) => ({
      playerId: slot.meta.id,
      name: slot.meta.name,
      rank: idx + 1,
      kills: slot.kills,
      deaths: slot.deaths,
      survivalMs: Math.round(slot.survivalMs),
      score: slot.kills * ARENA_KILL_SCORE,
    }))
  }

  /** 渲染终端 ASCII 战场视图（用于无头调试和日志观察） */
  renderAscii(): string {
    const w = this.map.dims.widthBlocks
    const h = this.map.dims.heightBlocks
    const grid: string[][] = Array.from({ length: h }, (_, r) =>
      Array.from({ length: w }, (__, c) => {
        if (this.map.hasSteelInBlock(c, r)) return '#'
        if (this.map.hasBrickInBlock(c, r)) return 'B'
        const idx = r * w + c
        if (this.map.rivers[idx]) return '~'
        if (this.map.forests[idx]) return '%'
        return '.'
      }),
    )

    for (const b of this.bullets) {
      const c = Math.floor(b.x / BLOCK_SIZE)
      const r = Math.floor(b.y / BLOCK_SIZE)
      if (r >= 0 && r < h && c >= 0 && c < w) {
        grid[r][c] = '*'
      }
    }

    let idx = 1
    for (const slot of this.slots.values()) {
      if (slot.tank.alive) {
        const c = Math.round(slot.tank.x / BLOCK_SIZE)
        const r = Math.round(slot.tank.y / BLOCK_SIZE)
        if (r >= 0 && r < h && c >= 0 && c < w) {
          grid[r][c] = String(idx)
        }
      }
      idx += 1
    }

    return grid.map((row) => row.join('')).join('\n')
  }
}
