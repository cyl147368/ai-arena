import { useEffect, useRef } from 'react'
import { Application, Container, Graphics, Text } from 'pixi.js'
import {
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
  lastRawX: number
  lastRawY: number
  cornerOffsetX: number
  cornerOffsetY: number
  visAngle: number
  initialized: boolean
}

const DIR_ANGLE: Record<Direction, number> = {
  up: 0,
  right: Math.PI / 2,
  down: Math.PI,
  left: -Math.PI / 2,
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
          const speed = (big ? 0.1 : 0.05) + Math.random() * (big ? 0.18 : 0.09)
          const maxLifeMs = (big ? 300 : 150) + Math.random() * 160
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
        shield.circle(0, 0, TANK_SIZE * SCALE * 0.66).stroke({ width: 2.5, color: '#38e8ff' })
        shield.circle(0, 0, TANK_SIZE * SCALE * 0.54).stroke({ width: 1.5, color: '#ffd166' })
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
          lastRawX: 0,
          lastRawY: 0,
          cornerOffsetX: 0,
          cornerOffsetY: 0,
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
          const mag = (shakeRemainMs / 180) * 4.2
          worldRoot.position.set((Math.random() - 0.5) * 2 * mag, (Math.random() - 0.5) * 2 * mag)
        } else if (worldRoot.x !== 0 || worldRoot.y !== 0) {
          worldRoot.position.set(0, 0)
        }

        fxGraphics.clear()

        const sampled = activeBuf.sample(dtMs)
        if (!sampled) return
        const { prev, curr, alpha } = sampled

        const activeIds = new Set<string>()
        const treadAlt = Math.floor(animClockMs / 65) % 2 === 1
        const sz = TANK_SIZE * SCALE
        const half = sz / 2
        const cornerDecay = Math.exp(-dtMs / 32)
        const rotLerp = 1 - Math.exp(-dtMs / 20)

        // 1. 精确线性插值渲染坦克（无滞后漂移，仅拐角垂直吸附做平滑衰减）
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
          const rawX = (prevTank ? lerpCoord(prevTank.x, tank.x, alpha) : tank.x) * SCALE
          const rawY = (prevTank ? lerpCoord(prevTank.y, tank.y, alpha) : tank.y) * SCALE
          const targetAngle = DIR_ANGLE[tank.face]

          if (!node.initialized) {
            node.lastRawX = rawX
            node.lastRawY = rawY
            node.cornerOffsetX = 0
            node.cornerOffsetY = 0
            node.visAngle = targetAngle
            node.initialized = true
          } else {
            const dx = rawX - node.lastRawX
            const dy = rawY - node.lastRawY
            // 仅捕获垂直于当前行驶方向的 8px 通道对齐小幅跳变（避免直线行驶有任何滞后）
            if (
              (tank.face === 'up' || tank.face === 'down') &&
              Math.abs(dx) > 1.5 &&
              Math.abs(dx) <= 10
            ) {
              node.cornerOffsetX -= dx
            }
            if (
              (tank.face === 'left' || tank.face === 'right') &&
              Math.abs(dy) > 1.5 &&
              Math.abs(dy) <= 10
            ) {
              node.cornerOffsetY -= dy
            }
            node.cornerOffsetX *= cornerDecay
            node.cornerOffsetY *= cornerDecay
            node.lastRawX = rawX
            node.lastRawY = rawY
            node.visAngle += shortestAngleDiff(node.visAngle, targetAngle) * rotLerp
          }

          const cx = rawX + node.cornerOffsetX + half
          const cy = rawY + node.cornerOffsetY + half

          node.root.visible = true
          node.root.position.set(cx, cy)
          node.body.rotation = node.visAngle

          const showAlt = tank.moving && treadAlt
          node.frameA.visible = !showAlt
          node.frameB.visible = showAlt

          if (tank.helmetMs > 0) {
            node.shield.visible = true
            node.shield.rotation += dtMs * 0.005
            node.shield.alpha = 0.65 + 0.3 * Math.sin(animClockMs * 0.025)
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

        // 2. 精确线性插值渲染炮弹（零滞后、出膛贴合炮口、命中点分毫不差！）
        for (const b of curr.bullets) {
          const prevB = prev.bullets.find((pb) => pb.id === b.id)
          const bx = (prevB ? lerpCoord(prevB.x, b.x, alpha) : b.x) * SCALE
          const by = (prevB ? lerpCoord(prevB.y, b.y, alpha) : b.y) * SCALE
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
            .fill({ color: '#ff9f1c', alpha: 0.85 })
          fxGraphics.roundRect(bx, by, bSz, bSz, 2).fill('#ffffff')
        }

        // 3. 爆炸冲击波与碎片粒子
        for (const exp of curr.explosions) {
          const ex = exp.x * SCALE
          const ey = exp.y * SCALE

          if (!seenExplosionIds.has(exp.id)) {
            seenExplosionIds.add(exp.id)
            if (seenExplosionIds.size > 300) {
              const first = seenExplosionIds.values().next().value
              if (first !== undefined) seenExplosionIds.delete(first)
            }
            if (exp.kind === 'big') {
              shakeRemainMs = 180
              spawnParticles(ex, ey, 18, true)
            } else {
              spawnParticles(ex, ey, 6, false)
            }
          }

          const radiusMap: Record<string, number> = {
            s0: 9,
            s1: 15,
            s2: 21,
            b0: 36,
            b1: 46,
          }
          const r = radiusMap[exp.shape] ?? 14
          if (exp.kind === 'big') {
            fxGraphics.circle(ex, ey, r * 1.18).stroke({ width: 3, color: '#ff9f1c', alpha: 0.9 })
          }
          fxGraphics.circle(ex, ey, r).fill({ color: '#ff4d29', alpha: 0.85 })
          fxGraphics.circle(ex, ey, r * 0.62).fill({ color: '#ffd54f', alpha: 0.94 })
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
