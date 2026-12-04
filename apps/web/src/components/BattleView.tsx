import { useEffect, useRef } from 'react'
import { Application, Container, Graphics, Text } from 'pixi.js'
import {
  ARENA_BULLET_SPEED,
  ARENA_TANK_SPEED,
  BLOCK_SIZE,
  BULLET_SIZE,
  ITEM_SIZE_MAP,
  TANK_COLOR_PALETTE,
  TANK_SIZE,
  type Direction,
  type TankColor,
} from '@ai-arena/game-tank'
import type { LiveTerrainBuffer, SnapshotBuffer } from '../render/SnapshotBuffer'

const SCALE = 2

export interface BattleViewProps {
  buffer: SnapshotBuffer
  onFrameTick?: (deltaMs: number) => void
}

interface Particle {
  x: number
  y: number
  vx: number
  vy: number
  lifeMs: number
  maxLifeMs: number
  size: number
  color: string
}

interface TankVisualNode {
  root: Container
  body: Container
  frameA: Graphics
  frameB: Graphics
  shield: Graphics
  label: Text
  color: TankColor
  visX: number
  visY: number
  visAngle: number
  initialized: boolean
}

const DIR_ANGLE: Record<Direction, number> = {
  up: 0,
  right: Math.PI / 2,
  down: Math.PI,
  left: -Math.PI / 2,
}

function projectByDir(
  x: number,
  y: number,
  dir: Direction,
  distPx: number,
  maxX: number,
  maxY: number,
): [number, number] {
  if (distPx <= 0) return [x, y]
  let nx = x
  let ny = y
  if (dir === 'up') ny -= distPx
  else if (dir === 'down') ny += distPx
  else if (dir === 'left') nx -= distPx
  else nx += distPx
  return [Math.max(0, Math.min(maxX, nx)), Math.max(0, Math.min(maxY, ny))]
}

function shortestAngleDiff(from: number, to: number): number {
  let diff = ((to - from + Math.PI) % (Math.PI * 2)) - Math.PI
  if (diff < -Math.PI) diff += Math.PI * 2
  return diff
}

function lerpCoord(a: number, b: number, t: number): number {
  if (Math.abs(b - a) > 36) return b
  return a + (b - a) * t
}

function buildTankChassisFrame(color: TankColor, treadShift: number): Graphics {
  const g = new Graphics()
  const sz = TANK_SIZE * SCALE
  const half = sz / 2
  const palette = TANK_COLOR_PALETTE[color] ?? TANK_COLOR_PALETTE.yellow

  g.roundRect(-half + 1, -half + 1, 7, sz - 2, 2).fill(palette.dark)
  g.roundRect(half - 8, -half + 1, 7, sz - 2, 2).fill(palette.dark)

  for (let ty = -half + 3 + treadShift; ty < half - 3; ty += 6) {
    g.rect(-half + 2, ty, 5, 2).fill(palette.light)
    g.rect(half - 7, ty, 5, 2).fill(palette.light)
  }

  g.roundRect(-half + 7, -half + 4, sz - 14, sz - 8, 3).fill(palette.main)
  g.roundRect(-half + 10, -half + 10, sz - 20, sz - 20, 2).fill(palette.light)
  g.rect(-2.5, -half - 3, 5, half + 2).fill(palette.light)

  return g
}

export function BattleView({ buffer, onFrameTick }: BattleViewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const callbacksRef = useRef({ buffer, onFrameTick })
  callbacksRef.current = { buffer, onFrameTick }

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    let disposed = false
    const app = new Application()

    const widthPx = 32 * BLOCK_SIZE * SCALE
    const heightPx = 24 * BLOCK_SIZE * SCALE
    const dpr = Math.min(window.devicePixelRatio || 1, 2)

    const initPromise = app.init({
      width: widthPx,
      height: heightPx,
      resolution: dpr,
      autoDensity: true,
      background: '#090d14',
      antialias: true,
      powerPreference: 'high-performance',
    })

    const tankNodes = new Map<string, TankVisualNode>()
    const bulletSmoothPos = new Map<number, { x: number; y: number }>()

    void initPromise.then(() => {
      if (disposed) {
        app.destroy(true)
        return
      }
      host.innerHTML = ''
      host.appendChild(app.canvas)

      const worldRoot = new Container()
      const gridGraphics = new Graphics()
      const riverGraphics = new Graphics()
      const wallGraphics = new Graphics()
      const tankLayer = new Container()
      const fxGraphics = new Graphics()
      const forestGraphics = new Graphics()
      const labelLayer = new Container()

      worldRoot.addChild(gridGraphics)
      worldRoot.addChild(riverGraphics)
      worldRoot.addChild(wallGraphics)
      worldRoot.addChild(tankLayer)
      worldRoot.addChild(fxGraphics)
      worldRoot.addChild(forestGraphics)
      worldRoot.addChild(labelLayer)
      app.stage.addChild(worldRoot)

      for (let c = 0; c <= 32; c += 1) {
        const x = c * BLOCK_SIZE * SCALE
        gridGraphics.moveTo(x, 0).lineTo(x, heightPx)
      }
      for (let r = 0; r <= 24; r += 1) {
        const y = r * BLOCK_SIZE * SCALE
        gridGraphics.moveTo(0, y).lineTo(widthPx, y)
      }
      gridGraphics.stroke({ width: 1, color: '#111927' })

      let renderedTerrainVersion = -999
      let renderedStaticTerrainRef: LiveTerrainBuffer | null = null
      let lastRiverPhase = -1
      let animClockMs = 0
      let shakeRemainMs = 0

      const seenExplosionIds = new Set<number>()
      const particles: Particle[] = []

      const spawnParticles = (cx: number, cy: number, count: number, big: boolean) => {
        const colors = big
          ? ['#ff4d29', '#ff9f1c', '#ffe66d', '#ffffff']
          : ['#38e8ff', '#ffd166', '#ffffff']
        for (let i = 0; i < count; i += 1) {
          const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5
          const speed = (big ? 0.09 : 0.05) + Math.random() * (big ? 0.18 : 0.09)
          const maxLifeMs = (big ? 280 : 160) + Math.random() * 180
          particles.push({
            x: cx,
            y: cy,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            lifeMs: maxLifeMs,
            maxLifeMs,
            size: big ? 4 + Math.floor(Math.random() * 4) : 3,
            color: colors[i % colors.length],
          })
        }
      }

      const getOrCreateTankNode = (id: string, name: string, color: TankColor): TankVisualNode => {
        let node = tankNodes.get(id)
        if (node) return node

        const root = new Container()
        const body = new Container()
        const frameA = buildTankChassisFrame(color, 0)
        const frameB = buildTankChassisFrame(color, 3)
        frameB.visible = false
        body.addChild(frameA)
        body.addChild(frameB)

        const shield = new Graphics()
        shield.circle(0, 0, TANK_SIZE * SCALE * 0.64).stroke({ width: 2, color: '#38e8ff' })
        shield.visible = false

        root.addChild(body)
        root.addChild(shield)
        tankLayer.addChild(root)

        const label = new Text({
          text: name,
          style: {
            fontSize: 11,
            fontWeight: 'bold',
            fill: '#f0f4fa',
            fontFamily: 'Segoe UI, PingFang SC, sans-serif',
          },
        })
        label.anchor.set(0.5, 1)
        labelLayer.addChild(label)

        node = {
          root,
          body,
          frameA,
          frameB,
          shield,
          label,
          color,
          visX: 0,
          visY: 0,
          visAngle: 0,
          initialized: false,
        }
        tankNodes.set(id, node)
        return node
      }

      const rebuildWallsAndForest = (tBuf: LiveTerrainBuffer) => {
        wallGraphics.clear()
        const brickCols = tBuf.widthBlocks * 4
        const bSize = ITEM_SIZE_MAP.BRICK * SCALE
        for (const idx of tBuf.bricks) {
          const col = idx % brickCols
          const row = Math.floor(idx / brickCols)
          const x = col * bSize
          const y = row * bSize
          wallGraphics.rect(x, y, bSize, bSize).fill('#b8522e')
          wallGraphics.rect(x + 1, y + 1, bSize - 2, bSize - 2).fill('#df7048')
        }

        const steelCols = tBuf.widthBlocks * 2
        const sSize = ITEM_SIZE_MAP.STEEL * SCALE
        for (const idx of tBuf.steels) {
          const col = idx % steelCols
          const row = Math.floor(idx / steelCols)
          const x = col * sSize
          const y = row * sSize
          wallGraphics.rect(x, y, sSize, sSize).fill('#57657a')
          wallGraphics.rect(x + 2, y + 2, sSize - 4, sSize - 4).fill('#c8d4e6')
          wallGraphics.rect(x + 4, y + 4, sSize - 8, sSize - 8).fill('#8f9fb5')
        }

        if (renderedStaticTerrainRef !== tBuf) {
          forestGraphics.clear()
          const fSize = ITEM_SIZE_MAP.FOREST * SCALE
          for (const idx of tBuf.forests) {
            const col = idx % tBuf.widthBlocks
            const row = Math.floor(idx / tBuf.widthBlocks)
            const bx = col * fSize
            const by = row * fSize
            forestGraphics.rect(bx, by, fSize, fSize).fill({ color: '#155c31', alpha: 0.72 })
            for (let py = 2; py < fSize - 2; py += 8) {
              for (let px = 2; px < fSize - 2; px += 8) {
                forestGraphics
                  .rect(bx + px, by + py, 5, 5)
                  .fill({ color: '#2ecc71', alpha: 0.78 })
              }
            }
          }
          renderedStaticTerrainRef = tBuf
          lastRiverPhase = -1
          seenExplosionIds.clear()
          bulletSmoothPos.clear()
          for (const node of tankNodes.values()) {
            node.initialized = false
          }
        }
      }

      const rebuildRivers = (tBuf: LiveTerrainBuffer, waveOffset: number) => {
        riverGraphics.clear()
        const rSize = ITEM_SIZE_MAP.RIVER * SCALE
        for (const idx of tBuf.rivers) {
          const col = idx % tBuf.widthBlocks
          const row = Math.floor(idx / tBuf.widthBlocks)
          const rx = col * rSize
          const ry = row * rSize
          riverGraphics.rect(rx, ry, rSize, rSize).fill('#124e78')
          riverGraphics.rect(rx + 4, ry + 6 + waveOffset, rSize - 8, 3).fill('#3794d1')
          riverGraphics.rect(rx + 6, ry + 18 - waveOffset, rSize - 12, 3).fill('#6ec6ff')
        }
      }

      app.ticker.add((ticker) => {
        const dtMs = Math.min(ticker.deltaMS, 50)
        animClockMs += dtMs

        const { buffer: activeBuf, onFrameTick: tickHook } = callbacksRef.current
        tickHook?.(dtMs)

        const tBuf = activeBuf.terrain
        if (tBuf) {
          if (tBuf !== renderedStaticTerrainRef || tBuf.version !== renderedTerrainVersion) {
            rebuildWallsAndForest(tBuf)
            renderedTerrainVersion = tBuf.version
          }

          const riverPhase = Math.floor(animClockMs / 360) % 2
          if (riverPhase !== lastRiverPhase) {
            rebuildRivers(tBuf, riverPhase === 0 ? 0 : 4)
            lastRiverPhase = riverPhase
          }
        }

        if (shakeRemainMs > 0) {
          shakeRemainMs = Math.max(0, shakeRemainMs - dtMs)
          const mag = (shakeRemainMs / 180) * 4.0
          worldRoot.position.set((Math.random() - 0.5) * 2 * mag, (Math.random() - 0.5) * 2 * mag)
        } else if (worldRoot.x !== 0 || worldRoot.y !== 0) {
          worldRoot.position.set(0, 0)
        }

        fxGraphics.clear()

        const sampled = activeBuf.sample(dtMs)
        if (!sampled) return
        const { prev, curr, alpha, extrapolateMs } = sampled

        const activeIds = new Set<string>()
        const treadAlt = Math.floor(animClockMs / 65) % 2 === 1
        const sz = TANK_SIZE * SCALE
        const half = sz / 2
        // 连续二阶平滑追踪系数：既消除拐角 8px 栅格吸附硬跳，也无缝吸收航位推算回归误差
        const posBlend = 1 - Math.exp(-dtMs / 20)
        const rotLerp = 1 - Math.exp(-dtMs / 22)

        const logicalFieldW = 32 * BLOCK_SIZE - TANK_SIZE
        const logicalFieldH = 24 * BLOCK_SIZE - TANK_SIZE

        // 1. 坦克平滑追踪与渲染
        for (const tank of curr.tanks) {
          activeIds.add(tank.id)
          const node = getOrCreateTankNode(tank.id, tank.name, tank.color)

          if (!tank.alive) {
            node.root.visible = false
            node.label.visible = false
            node.initialized = false
            continue
          }

          const prevTank = prev.tanks.find((p) => p.id === tank.id && p.alive)
          let lx = prevTank ? lerpCoord(prevTank.pos[0], tank.pos[0], alpha) : tank.pos[0]
          let ly = prevTank ? lerpCoord(prevTank.pos[1], tank.pos[1], alpha) : tank.pos[1]

          if (extrapolateMs > 0 && tank.moving) {
            ;[lx, ly] = projectByDir(
              lx,
              ly,
              tank.face,
              extrapolateMs * ARENA_TANK_SPEED,
              logicalFieldW,
              logicalFieldH,
            )
          }

          const targetX = lx * SCALE
          const targetY = ly * SCALE
          const targetAngle = DIR_ANGLE[tank.face]

          if (!node.initialized || Math.hypot(targetX - node.visX, targetY - node.visY) > 64) {
            node.visX = targetX
            node.visY = targetY
            node.visAngle = targetAngle
            node.initialized = true
          } else {
            node.visX += (targetX - node.visX) * posBlend
            node.visY += (targetY - node.visY) * posBlend
            node.visAngle += shortestAngleDiff(node.visAngle, targetAngle) * rotLerp
          }

          const cx = node.visX + half
          const cy = node.visY + half

          node.root.visible = true
          node.root.position.set(cx, cy)
          node.body.rotation = node.visAngle

          const showAlt = tank.moving && treadAlt
          node.frameA.visible = !showAlt
          node.frameB.visible = showAlt

          if (tank.helmetMs > 0) {
            node.shield.visible = true
            node.shield.alpha = 0.5 + 0.35 * Math.sin(animClockMs * 0.02)
          } else {
            node.shield.visible = false
          }

          node.label.visible = true
          node.label.text = tank.name
          node.label.position.set(cx, cy - half - 4)
        }

        for (const [id, node] of tankNodes.entries()) {
          if (!activeIds.has(id)) {
            node.root.destroy({ children: true })
            node.label.destroy()
            tankNodes.delete(id)
          }
        }

        // 2. 高速炮弹插值 + 航位推算 + 平滑过滤
        const activeBulletIds = new Set<number>()
        const bulletBlend = 1 - Math.exp(-dtMs / 12)
        for (const b of curr.bullets) {
          activeBulletIds.add(b.id)
          const prevB = prev.bullets.find((pb) => pb.id === b.id)
          let lbx = prevB ? lerpCoord(prevB.pos[0], b.pos[0], alpha) : b.pos[0]
          let lby = prevB ? lerpCoord(prevB.pos[1], b.pos[1], alpha) : b.pos[1]

          if (extrapolateMs > 0) {
            ;[lbx, lby] = projectByDir(
              lbx,
              lby,
              b.dir,
              extrapolateMs * ARENA_BULLET_SPEED,
              32 * BLOCK_SIZE - BULLET_SIZE,
              24 * BLOCK_SIZE - BULLET_SIZE,
            )
          }

          const targetBx = lbx * SCALE
          const targetBy = lby * SCALE
          let bSmooth = bulletSmoothPos.get(b.id)
          if (!bSmooth || Math.hypot(targetBx - bSmooth.x, targetBy - bSmooth.y) > 80) {
            bSmooth = { x: targetBx, y: targetBy }
            bulletSmoothPos.set(b.id, bSmooth)
          } else {
            bSmooth.x += (targetBx - bSmooth.x) * bulletBlend
            bSmooth.y += (targetBy - bSmooth.y) * bulletBlend
          }

          const bx = bSmooth.x
          const by = bSmooth.y
          const bSz = BULLET_SIZE * SCALE

          let trailX = bx
          let trailY = by
          if (b.dir === 'right') trailX -= 7
          else if (b.dir === 'left') trailX += 7
          else if (b.dir === 'down') trailY -= 7
          else trailY += 7

          fxGraphics.roundRect(trailX, trailY, bSz, bSz, 2).fill({ color: '#ff6b35', alpha: 0.45 })
          fxGraphics
            .roundRect(bx - 1, by - 1, bSz + 2, bSz + 2, 3)
            .fill({ color: '#ff9f1c', alpha: 0.8 })
          fxGraphics.roundRect(bx, by, bSz, bSz, 2).fill('#ffffff')
        }

        for (const bid of bulletSmoothPos.keys()) {
          if (!activeBulletIds.has(bid)) {
            bulletSmoothPos.delete(bid)
          }
        }

        // 3. 爆炸与粒子
        for (const exp of curr.explosions) {
          const ex = exp.pos[0] * SCALE
          const ey = exp.pos[1] * SCALE

          if (!seenExplosionIds.has(exp.id)) {
            seenExplosionIds.add(exp.id)
            if (seenExplosionIds.size > 300) {
              const first = seenExplosionIds.values().next().value
              if (first !== undefined) seenExplosionIds.delete(first)
            }
            if (exp.kind === 'big') {
              shakeRemainMs = 170
              spawnParticles(ex, ey, 16, true)
            } else {
              spawnParticles(ex, ey, 6, false)
            }
          }

          const radiusMap: Record<string, number> = {
            s0: 9,
            s1: 15,
            s2: 20,
            b0: 34,
            b1: 44,
          }
          const r = radiusMap[exp.shape] ?? 14
          if (exp.kind === 'big') {
            fxGraphics.circle(ex, ey, r * 1.15).stroke({ width: 3, color: '#ff9f1c', alpha: 0.85 })
          }
          fxGraphics.circle(ex, ey, r).fill({ color: '#ff4d29', alpha: 0.82 })
          fxGraphics.circle(ex, ey, r * 0.62).fill({ color: '#ffd54f', alpha: 0.92 })
          fxGraphics.circle(ex, ey, r * 0.3).fill('#ffffff')
        }

        let pw = 0
        for (let i = 0; i < particles.length; i += 1) {
          const p = particles[i]
          p.lifeMs -= dtMs
          if (p.lifeMs <= 0) continue
          p.x += p.vx * dtMs
          p.y += p.vy * dtMs
          p.vx *= 0.96
          p.vy *= 0.96
          const a = Math.max(0, p.lifeMs / p.maxLifeMs)
          fxGraphics.rect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size).fill({
            color: p.color,
            alpha: a,
          })
          particles[pw++] = p
        }
        particles.length = pw
      })
    })

    return () => {
      disposed = true
      void initPromise.then(() => {
        for (const node of tankNodes.values()) {
          node.root.destroy({ children: true })
          node.label.destroy()
        }
        tankNodes.clear()
        bulletSmoothPos.clear()
        try {
          app.destroy(true)
        } catch {
          // ignore cleanup errors
        }
      })
    }
  }, [])

  return <div className="canvas-host" ref={hostRef} />
}
