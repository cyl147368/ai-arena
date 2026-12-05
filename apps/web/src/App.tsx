import { useEffect, useMemo, useRef, useState } from 'react'
import type { GameResult, PlayerMeta, ReplayData } from '@ai-arena/engine-core'
import type { TankFastFrame, TankSpectatorState, TankWelcomeState } from '@ai-arena/game-tank'
import {
  api,
  buildSpectateWsUrl,
  triggerReplayBlobDownload,
  type CreateCustomBattleRequest,
  type RoomSummary,
} from './api'
import { BattleView } from './components/BattleView'
import { JoinForm } from './components/JoinForm'
import { MatchSummaryModal } from './components/MatchSummaryModal'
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
  const [lastCustomBattle, setLastCustomBattle] = useState<CreateCustomBattleRequest | null>(null)
  const [rematchBusy, setRematchBusy] = useState(false)

  // Live spectate UI state
  const [hasTerrain, setHasTerrain] = useState(false)
  const [roomPlayers, setRoomPlayers] = useState<PlayerMeta[]>([])
  const [waitingInfo, setWaitingInfo] = useState<{
    players: PlayerMeta[]
    maxPlayers: number
  } | null>(null)
  const [hud, setHud] = useState<{
    tick: number
    timeLeft: number
    scoreboard: TankSpectatorState['scoreboard']
    tanks: TankSpectatorState['tanks']
  }>({ tick: 0, timeLeft: 0, scoreboard: [], tanks: [] })
  const [thoughts, setThoughts] = useState<ThoughtEntry[]>([])
  const [gameOverResults, setGameOverResults] = useState<GameResult[] | null>(null)
  const [showSummaryModal, setShowSummaryModal] = useState(false)
  const [wsError, setWsError] = useState<string | null>(null)

  const liveBuffer = useMemo(() => new SnapshotBuffer(120), [])
  const fileInputRef = useRef<HTMLInputElement | null>(null)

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

  useEffect(() => {
    if (screen.view !== 'spectate') return

    liveBuffer.reset()
    setHasTerrain(false)
    setRoomPlayers([])
    setWaitingInfo(null)
    setHud({ tick: 0, timeLeft: 0, scoreboard: [], tanks: [] })
    setThoughts([])
    setGameOverResults(null)
    setShowSummaryModal(false)
    setWsError(null)

    const ws = new WebSocket(buildSpectateWsUrl(screen.roomId))
    const lastThoughtMap = new Map<string, string>()
    let lastHudUpdateAt = 0
    let lastTotalKills = -1
    let latestScoreboard: TankSpectatorState['scoreboard'] = []
    let latestTick = 0

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data))
        if (msg.type === 'room_waiting') {
          setWaitingInfo({ players: msg.players, maxPlayers: msg.maxPlayers })
        } else if (msg.type === 'welcome') {
          setWaitingInfo(null)
          if (Array.isArray(msg.players)) {
            setRoomPlayers(msg.players)
          }
          liveBuffer.setWelcome(msg as TankWelcomeState & { players?: PlayerMeta[] })
          setHasTerrain(true)
        } else if (msg.type === 'frame') {
          // 30Hz 极简 215B 单包运动帧：直接进入无回弹插值缓冲器，零 React 状态操作！
          liveBuffer.pushFastFrame(msg as TankFastFrame)
        } else if (msg.type === 'snapshot') {
          const snap = msg as TankSpectatorState
          liveBuffer.pushSnapshot(snap)
          latestScoreboard = snap.scoreboard
          latestTick = snap.tick

          setThoughts((prev) => collectNewThoughts(snap, lastThoughtMap, prev))

          const totalKills = snap.scoreboard.reduce((s, r) => s + r.kills, 0)
          const now = performance.now()
          // 当剩余时间为 0、发生击杀、或达到 200ms 节流间隔时立即同步 HUD（杜绝卡在 0.1s！）
          if (snap.timeLeft <= 0 || totalKills !== lastTotalKills || now - lastHudUpdateAt >= 200) {
            lastTotalKills = totalKills
            lastHudUpdateAt = now
            setHud({
              tick: snap.tick,
              timeLeft: snap.timeLeft,
              scoreboard: snap.scoreboard,
              tanks: snap.tanks,
            })
          }
        } else if (msg.type === 'game_over') {
          liveBuffer.markGameOver()
          if (Array.isArray(msg.players) && msg.players.length > 0) {
            setRoomPlayers(msg.players)
          }
          // 强制将倒计时精准归零并弹出战报总结大屏！
          setHud((prev) => ({
            ...prev,
            tick: Math.max(prev.tick, latestTick),
            timeLeft: 0,
            scoreboard: latestScoreboard.length > 0 ? latestScoreboard : prev.scoreboard,
          }))
          setGameOverResults(msg.results ?? [])
          setShowSummaryModal(true)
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
      setLastCustomBattle(null)
      const summary = await api.createDemoRoom('mixed', 4, 90)
      setScreen({ view: 'spectate', roomId: summary.roomId })
    } catch (err) {
      alert(err instanceof Error ? err.message : '启动演示失败')
    } finally {
      setDemoLoading(false)
    }
  }

  const handleRematch = async () => {
    if (!lastCustomBattle) return
    setRematchBusy(true)
    try {
      const res = await api.createCustomBattle(lastCustomBattle)
      setScreen({ view: 'spectate', roomId: res.roomId })
    } catch (err) {
      alert(err instanceof Error ? err.message : '再来一局启动失败')
    } finally {
      setRematchBusy(false)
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

  const handleDownloadRoomReplay = async (roomId: string) => {
    try {
      const replay = await api.getReplay(roomId)
      triggerReplayBlobDownload(replay, roomId)
    } catch (err) {
      alert(err instanceof Error ? err.message : '下载回放失败')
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
              一人多车自由擂台 · 自适应抗抖动插值 · 60Hz 权威确定性引擎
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
            onJoinedRoom={(roomId, playerId, customReq) => {
              setLastCustomBattle(customReq ?? null)
              setScreen({ view: 'spectate', roomId, myPlayerId: playerId })
            }}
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
                          onClick={() => {
                            setLastCustomBattle(null)
                            setScreen({ view: 'spectate', roomId: r.roomId })
                          }}
                        >
                          进入观战
                        </button>
                      )}
                      {r.hasReplay && (
                        <>
                          <button
                            className="btn btn-cyan"
                            onClick={() => void handleOpenRoomReplay(r.roomId)}
                          >
                            观看回放
                          </button>
                          <button
                            className="btn"
                            onClick={() => void handleDownloadRoomReplay(r.roomId)}
                            title="下载该局回放 JSON 文件到本地"
                          >
                            ⬇ 下载回放
                          </button>
                        </>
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
          <div className="stage-wrapper" style={{ position: 'relative' }}>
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
                  {gameOverResults ? '对局已完赛' : waitingInfo ? '等待开战' : '实时直播'}
                </span>
                <strong>房间 {screen.roomId}</strong>
                {hasTerrain && (
                  <>
                    {' '}
                    · 倒计时 <strong>{hud.timeLeft.toFixed(1)}s</strong> · Tick #{hud.tick}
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
                {gameOverResults && !showSummaryModal && (
                  <button
                    className="btn btn-primary"
                    onClick={() => setShowSummaryModal(true)}
                  >
                    🏆 查看战报总结
                  </button>
                )}
                {gameOverResults && (
                  <>
                    <button
                      className="btn btn-cyan"
                      onClick={() => void handleOpenRoomReplay(screen.roomId)}
                    >
                      观看回放
                    </button>
                    <button
                      className="btn"
                      onClick={() => void handleDownloadRoomReplay(screen.roomId)}
                    >
                      ⬇ 下载回放
                    </button>
                  </>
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

            {gameOverResults && showSummaryModal && (
              <MatchSummaryModal
                roomId={screen.roomId}
                results={gameOverResults}
                players={roomPlayers}
                thoughts={thoughts}
                canRematch={Boolean(lastCustomBattle)}
                rematchBusy={rematchBusy}
                onRematch={handleRematch}
                onWatchReplay={() => void handleOpenRoomReplay(screen.roomId)}
                onDownloadReplay={() => void handleDownloadRoomReplay(screen.roomId)}
                onCloseOverlay={() => setShowSummaryModal(false)}
                onBackToLobby={() => setScreen({ view: 'lobby' })}
              />
            )}

            <div className="legend-bar">
              <span>一击必杀：炮弹命中即刻引爆</span>
              <span>橙砖：可击毁掩体</span>
              <span>银钢：不可摧毁装甲墙</span>
              <span>蓝河：阻挡坦克 / 子弹可飞越</span>
              <span>绿林：潜伏隐蔽（2 格内才暴露）</span>
              <span>青金双圈：0.6 秒短暂出生护盾</span>
            </div>
          </div>

          <div className="sidebar-stack">
            <Scoreboard scoreboard={hud.scoreboard} gameOverResults={gameOverResults} />
            <ThoughtFeed entries={thoughts} liveTanks={hud.tanks} />
          </div>
        </div>
      )}

      {screen.view === 'replay' && (
        <ReplayPlayer replay={screen.replay} onBack={() => setScreen({ view: 'lobby' })} />
      )}
    </div>
  )
}
