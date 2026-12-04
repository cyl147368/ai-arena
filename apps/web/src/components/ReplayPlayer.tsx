import { useEffect, useMemo, useRef, useState } from 'react'
import { DEFAULT_STEP_MS, FixedStepLoop, type ReplayData } from '@ai-arena/engine-core'
import { TankGame, type TankIntent, type TankSpectatorState } from '@ai-arena/game-tank'
import { SnapshotBuffer } from '../render/SnapshotBuffer'
import { BattleView } from './BattleView'
import { MatchSummaryModal } from './MatchSummaryModal'
import { Scoreboard } from './Scoreboard'
import { ThoughtFeed, collectNewThoughts, type ThoughtEntry } from './ThoughtFeed'

export interface ReplayModalViewProps {
  replay: ReplayData
  onBack: () => void
}

export function ReplayPlayer({ replay, onBack }: ReplayModalViewProps) {
  const [paused, setPaused] = useState(false)
  const [speed, setSpeed] = useState<1 | 2 | 4>(1)
  const [hud, setHud] = useState<{
    tick: number
    timeLeft: number
    scoreboard: TankSpectatorState['scoreboard']
  }>({ tick: 0, timeLeft: 0, scoreboard: [] })
  const [thoughts, setThoughts] = useState<ThoughtEntry[]>([])
  const [showSummary, setShowSummary] = useState(false)
  const [restartToken, setRestartToken] = useState(0)

  const buffer = useMemo(() => new SnapshotBuffer(0), [])
  const controlRef = useRef({ paused, speed })
  controlRef.current = { paused, speed }

  const simRef = useRef<{
    game: TankGame
    loop: FixedStepLoop
    prevSnap: TankSpectatorState
    currSnap: TankSpectatorState
    actions: ReplayData['actions']
    cursor: number
    lastHudSyncMs: number
    lastThoughtMap: Map<string, string>
    endedTriggered: boolean
  } | null>(null)

  useEffect(() => {
    const game = new TankGame()
    game.reset(replay.config, replay.players)
    buffer.setWelcome(game.spectatorWelcome())
    const initSnap = game.spectatorState()
    buffer.setExactPair(initSnap, initSnap, 0)

    setHud({
      tick: initSnap.tick,
      timeLeft: initSnap.timeLeft,
      scoreboard: initSnap.scoreboard,
    })
    setThoughts([])
    setShowSummary(false)

    simRef.current = {
      game,
      loop: new FixedStepLoop(DEFAULT_STEP_MS, 24),
      prevSnap: initSnap,
      currSnap: initSnap,
      actions: [...replay.actions].sort((a, b) => a.tick - b.tick),
      cursor: 0,
      lastHudSyncMs: 0,
      lastThoughtMap: new Map(),
      endedTriggered: false,
    }
  }, [replay, restartToken, buffer])

  const handleFrameTick = (deltaMs: number) => {
    const sim = simRef.current
    if (!sim || controlRef.current.paused) return

    if (sim.game.isOver()) {
      if (!sim.endedTriggered) {
        sim.endedTriggered = true
        setHud({
          tick: sim.currSnap.tick,
          timeLeft: 0,
          scoreboard: sim.currSnap.scoreboard,
        })
        setShowSummary(true)
      }
      return
    }

    const steps = sim.loop.advance(deltaMs * controlRef.current.speed, (dt) => {
      if (sim.game.isOver()) return
      sim.prevSnap = sim.currSnap
      sim.game.step(dt)
      const tick = sim.game.getTick()
      while (sim.cursor < sim.actions.length && sim.actions[sim.cursor].tick <= tick) {
        const rec = sim.actions[sim.cursor++]
        sim.game.applyAction(rec.playerId, rec.action as TankIntent)
      }
      sim.currSnap = sim.game.spectatorState()
      if (buffer.terrain && sim.currSnap.terrainDelta) {
        for (const idx of sim.currSnap.terrainDelta.removedBricks) {
          buffer.terrain.bricks.delete(idx)
        }
        for (const idx of sim.currSnap.terrainDelta.removedSteels) {
          buffer.terrain.steels.delete(idx)
        }
        buffer.terrain.version = sim.currSnap.terrainDelta.version
        sim.currSnap.terrainDelta = undefined
      }
      setThoughts((prev) => collectNewThoughts(sim.currSnap, sim.lastThoughtMap, prev))
    })

    const isDone = sim.game.isOver()
    buffer.setExactPair(sim.prevSnap, sim.currSnap, isDone ? 1 : sim.loop.getAlpha())

    if (steps > 0) {
      const now = performance.now()
      if (isDone || now - sim.lastHudSyncMs >= 180) {
        sim.lastHudSyncMs = now
        setHud({
          tick: sim.currSnap.tick,
          timeLeft: isDone ? 0 : sim.currSnap.timeLeft,
          scoreboard: sim.currSnap.scoreboard,
        })
        if (isDone && !sim.endedTriggered) {
          sim.endedTriggered = true
          setShowSummary(true)
        }
      }
    }
  }

  const handleDownload = () => {
    const blob = new Blob([JSON.stringify(replay, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `ai-arena-replay-${replay.createdAt.slice(0, 19).replace(/[:T]/g, '-')}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="arena-layout">
      <div className="stage-wrapper" style={{ position: 'relative' }}>
        <div className="stage-hud-top">
          <div>
            <span className="status-pill status-playing">确定性回放模式</span>
            <strong>地图: {replay.config.mapId ?? 'mixed'}</strong> · 剩余{' '}
            <strong>{hud.timeLeft.toFixed(1)}s</strong> · Tick #{hud.tick}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn" onClick={() => setPaused((p) => !p)}>
              {paused ? '继续播放' : '暂停'}
            </button>
            {([1, 2, 4] as const).map((sp) => (
              <button
                key={sp}
                className={`btn ${speed === sp ? 'btn-primary' : ''}`}
                onClick={() => setSpeed(sp)}
              >
                {sp}x
              </button>
            ))}
            <button className="btn" onClick={() => setRestartToken((n) => n + 1)}>
              重头播放
            </button>
            <button className="btn btn-cyan" onClick={handleDownload}>
              导出 JSON
            </button>
            {hud.timeLeft === 0 && !showSummary && (
              <button className="btn btn-primary" onClick={() => setShowSummary(true)}>
                战报总结
              </button>
            )}
            <button className="btn" onClick={onBack}>
              返回大厅
            </button>
          </div>
        </div>

        <BattleView buffer={buffer} onFrameTick={handleFrameTick} />

        {showSummary && (
          <MatchSummaryModal
            roomId="回放复盘"
            results={replay.results}
            players={replay.players}
            thoughts={thoughts}
            canRematch={false}
            onCloseOverlay={() => setShowSummary(false)}
            onBackToLobby={onBack}
          />
        )}

        <div className="legend-bar">
          <span>一击必杀：炮弹命中即刻引爆</span>
          <span>橙砖：可击毁掩体</span>
          <span>银钢：不可摧毁装甲墙</span>
          <span>蓝河：阻挡坦克 / 子弹可飞越</span>
          <span>绿林：潜伏隐蔽（2 格内才暴露）</span>
          <span>青圈：1 秒短暂出生护盾</span>
        </div>
      </div>

      <div className="sidebar-stack">
        <Scoreboard scoreboard={hud.scoreboard} gameOverResults={replay.results} />
        <ThoughtFeed entries={thoughts} />
      </div>
    </div>
  )
}
