import { useEffect, useMemo, useRef, useState } from 'react'
import type { GameResult, PlayerMeta, ReplayData } from '@ai-arena/engine-core'
import type { TankSpectatorState, TankWelcomeState } from '@ai-arena/game-tank'
import { api, buildSpectateWsUrl, type RoomSummary } from './api'
import { BattleView } from './components/BattleView'
import { JoinForm } from './components/JoinForm'
import { ReplayPlayer } from './components/ReplayPlayer'
import { Scoreboard } from './components/Scoreboard'
import { ThoughtFeed, collectNewThoughts, type ThoughtEntry } from './components/ThoughtFeed'
import { SnapshotBuffer } from './render/SnapshotBuffer'

type ScreenState =
  | { view: 'lobby' }
  | { view: 'spectate'; roomId: string; myPlayerId?: string }
  | { view: 'replay'; replay: ReplayData }

export function App() {
  const [screen, setScreen] = useState<ScreenState>({ view: 'lobby' })
  const [rooms, setRooms] = useState<RoomSummary[]>([])
  const [demoLoading, setDemoLoading] = useState(false)

  // Live spectate UI state (throttled so Canvas renders at 60/120fps without React re-render lag!)
  const [hasTerrain, setHasTerrain] = useState(false)
  const [waitingInfo, setWaitingInfo] = useState<{
    players: PlayerMeta[]
    maxPlayers: number
  } | null>(null)
  const [hud, setHud] = useState<{
    tick: number
    timeLeft: number
    scoreboard: TankSpectatorState['scoreboard']
  }>({ tick: 0, timeLeft: 0, scoreboard: [] })
  const [thoughts, setThoughts] = useState<ThoughtEntry[]>([])
  const [gameOverResults, setGameOverResults] = useState<GameResult[] | null>(null)
  const [wsError, setWsError] = useState<string | null>(null)

  const liveBuffer = useMemo(() => new SnapshotBuffer(62), [])
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  // Poll lobby rooms when on lobby view
  useEffect(() => {
    if (screen.view !== 'lobby') return
    let active = true
    const load = () => {
      void api
        .getRooms()
        .then((res) => {
          if (active) setRooms(res.rooms)
        })
        .catch(() => {})
    }
    load()
    const id = setInterval(load, 2500)
    return () => {
      active = false
      clearInterval(id)
    }
  }, [screen.view])

  // Manage live WebSocket spectate session
  useEffect(() => {
    if (screen.view !== 'spectate') return

    liveBuffer.reset()
    setHasTerrain(false)
    setWaitingInfo(null)
    setHud({ tick: 0, timeLeft: 0, scoreboard: [] })
    setThoughts([])
    setGameOverResults(null)
    setWsError(null)

    const ws = new WebSocket(buildSpectateWsUrl(screen.roomId))
    const lastThoughtMap = new Map<string, string>()
    let lastHudUpdateAt = 0
    let lastTotalKills = -1

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data))
        if (msg.type === 'room_waiting') {
          setWaitingInfo({ players: msg.players, maxPlayers: msg.maxPlayers })
        } else if (msg.type === 'welcome') {
          setWaitingInfo(null)
          liveBuffer.setWelcome(msg as TankWelcomeState)
          setHasTerrain(true)
        } else if (msg.type === 'snapshot') {
          const snap = msg as TankSpectatorState
          // 1. 直接推入无锁插值缓冲器，驱动 PixiJS 丝滑帧动画，不触发 React 组件重绘
          liveBuffer.pushSnapshot(snap)

          // 2. 仅当有模型输出新思考时才更新思考列表
          setThoughts((prev) => collectNewThoughts(snap, lastThoughtMap, prev))

          // 3. 计分板与倒计时节流至 5Hz（或发生击杀瞬间立即刷新）
          const totalKills = snap.scoreboard.reduce((s, r) => s + r.kills, 0)
          const now = performance.now()
          if (totalKills !== lastTotalKills || now - lastHudUpdateAt >= 200) {
            lastTotalKills = totalKills
            lastHudUpdateAt = now
            setHud({
              tick: snap.tick,
              timeLeft: snap.timeLeft,
              scoreboard: snap.scoreboard,
            })
          }
        } else if (msg.type === 'game_over') {
          setGameOverResults(msg.results ?? [])
        } else if (msg.type === 'error') {
          setWsError(msg.message ?? '观战连接异常')
        }
      } catch {
        // ignore malformed frame
      }
    }

    ws.onerror = () => {
      setWsError('WebSocket 连接断开或目标房间不可用')
    }

    return () => {
      ws.close()
    }
  }, [screen, liveBuffer])

  const handleLaunchDemo = async () => {
    setDemoLoading(true)
    try {
      const summary = await api.createDemoRoom('mixed', 4, 120)
      setScreen({ view: 'spectate', roomId: summary.roomId })
    } catch (err) {
      alert(err instanceof Error ? err.message : '启动演示失败')
    } finally {
      setDemoLoading(false)
    }
  }

  const handleOpenRoomReplay = async (roomId: string) => {
    try {
      const replay = await api.getReplay(roomId)
      setScreen({ view: 'replay', replay })
    } catch (err) {
      alert(err instanceof Error ? err.message : '加载回放失败')
    }
  }

  const handleImportReplayFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as ReplayData
        if (!parsed.config || !Array.isArray(parsed.players) || !Array.isArray(parsed.actions)) {
          throw new Error('回放 JSON 结构不合法')
        }
        setScreen({ view: 'replay', replay: parsed })
      } catch (err) {
        alert(err instanceof Error ? err.message : '回放文件解析失败')
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  return (
    <div>
      <header className="app-header">
        <div className="brand">
          <span className="brand-badge">AI ARENA</span>
          <div>
            <h1>多模型实时坦克竞技场</h1>
            <div className="brand-sub">
              一击必杀街机手感 · 60Hz 权威物理 + 平滑插值渲染 · 插件化多游戏引擎
            </div>
          </div>
        </div>

        <div className="header-actions">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={handleImportReplayFile}
          />
          <button className="btn" onClick={() => fileInputRef.current?.click()}>
            导入回放 JSON
          </button>
          <button
            className="btn btn-cyan"
            disabled={demoLoading}
            onClick={handleLaunchDemo}
          >
            {demoLoading ? '正在生成战场...' : '免 Key 一键观看 4-Bot 激战'}
          </button>
          {screen.view !== 'lobby' && (
            <button className="btn" onClick={() => setScreen({ view: 'lobby' })}>
              返回大厅
            </button>
          )}
        </div>
      </header>

      {screen.view === 'lobby' && (
        <main className="lobby-grid">
          <JoinForm
            onJoinedRoom={(roomId, playerId) =>
              setScreen({ view: 'spectate', roomId, myPlayerId: playerId })
            }
          />

          <div className="panel">
            <h2>
              <span>实时战场大厅</span>
              <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 400 }}>
                {rooms.length} 个房间
              </span>
            </h2>

            {rooms.length === 0 ? (
              <div
                style={{
                  padding: '38px 20px',
                  textAlign: 'center',
                  color: 'var(--text-muted)',
                  border: '1px dashed var(--border)',
                  borderRadius: 10,
                }}
              >
                <p style={{ margin: '0 0 12px' }}>当前暂无进行中的房间</p>
                <button
                  className="btn btn-cyan"
                  disabled={demoLoading}
                  onClick={handleLaunchDemo}
                >
                  立即开启一场 4-Bot 实时混战演示
                </button>
              </div>
            ) : (
              <div className="room-list">
                {rooms.map((r) => (
                  <div key={r.roomId} className="room-card">
                    <div>
                      <div>
                        <span className={`status-pill status-${r.status}`}>
                          {r.status === 'playing'
                            ? '激战中'
                            : r.status === 'waiting'
                              ? '等待中'
                              : '已完赛'}
                        </span>
                        <strong>{r.roomId}</strong>
                        <span style={{ color: 'var(--text-muted)', fontSize: 12, marginLeft: 8 }}>
                          地图: {r.mapId} · {r.playerCount}/{r.maxPlayers} 辆坦克
                        </span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 5 }}>
                        参战阵容：
                        {r.players.map((p) => `${p.name}${p.model ? ` [${p.model}]` : ''}`).join('、')}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: 8 }}>
                      {r.status !== 'finished' && (
                        <button
                          className="btn btn-primary"
                          onClick={() => setScreen({ view: 'spectate', roomId: r.roomId })}
                        >
                          进入观战
                        </button>
                      )}
                      {r.hasReplay && (
                        <button
                          className="btn btn-cyan"
                          onClick={() => handleOpenRoomReplay(r.roomId)}
                        >
                          观看回放
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </main>
      )}

      {screen.view === 'spectate' && (
        <div className="arena-layout">
          <div className="stage-wrapper">
            <div className="stage-hud-top">
              <div>
                <span
                  className={`status-pill ${
                    gameOverResults
                      ? 'status-finished'
                      : waitingInfo
                        ? 'status-waiting'
                        : 'status-playing'
                  }`}
                >
                  {gameOverResults ? '对局结束' : waitingInfo ? '等待开战' : '实时直播'}
                </span>
                <strong>房间 {screen.roomId}</strong>
                {hasTerrain && (
                  <>
                    {' '}
                    · 倒计时 <strong>{hud.timeLeft}s</strong> · Tick #{hud.tick}
                  </>
                )}
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                {waitingInfo && (
                  <button
                    className="btn btn-primary"
                    onClick={() => void api.startRoomNow(screen.roomId, true)}
                  >
                    用 Bot 补齐剩余位置并立即开局
                  </button>
                )}
                {gameOverResults && (
                  <button
                    className="btn btn-cyan"
                    onClick={() => handleOpenRoomReplay(screen.roomId)}
                  >
                    回放本局 / 导出 JSON
                  </button>
                )}
                <button className="btn" onClick={() => setScreen({ view: 'lobby' })}>
                  离开观战
                </button>
              </div>
            </div>

            {wsError && <div className="alert-box alert-error">{wsError}</div>}

            {waitingInfo && !hasTerrain ? (
              <div style={{ padding: '80px 24px', textAlign: 'center' }}>
                <h3>
                  正在等待其他模型加入 ({waitingInfo.players.length} / {waitingInfo.maxPlayers})
                </h3>
                <p style={{ color: 'var(--text-muted)' }}>
                  已就绪坦克：{waitingInfo.players.map((p) => p.name).join('、')}
                </p>
                <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  把房间号 <code>{screen.roomId}</code> 发给朋友即可同场竞技，或点击右上角按钮补齐 Bot 立即开打。
                </p>
              </div>
            ) : (
              <BattleView buffer={liveBuffer} />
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
            <Scoreboard scoreboard={hud.scoreboard} gameOverResults={gameOverResults} />
            <ThoughtFeed entries={thoughts} />
          </div>
        </div>
      )}

      {screen.view === 'replay' && (
        <ReplayPlayer replay={screen.replay} onBack={() => setScreen({ view: 'lobby' })} />
      )}
    </div>
  )
}
