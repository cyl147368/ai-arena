import { useState } from 'react'
import { BLOCK_SIZE, TANK_COLOR_PALETTE, type TankSpectatorState } from '@ai-arena/game-tank'

export interface ThoughtEntry {
  key: string
  tick: number
  gameTimeSec: string
  playerId: string
  name: string
  model?: string
  color: keyof typeof TANK_COLOR_PALETTE
  posBlock: [number, number]
  targetPos: [number, number] | null
  face: string
  firing: boolean
  thought: string
  plan?: string | null
}

const FACE_ARROW: Record<string, string> = {
  up: '↑上',
  down: '↓下',
  left: '←左',
  right: '→右',
}

export interface ThoughtFeedProps {
  entries: ThoughtEntry[]
  liveTanks?: TankSpectatorState['tanks']
}

export function ThoughtFeed({ entries, liveTanks = [] }: ThoughtFeedProps) {
  const [filterPlayerId, setFilterPlayerId] = useState<string>('all')
  const [copied, setCopied] = useState(false)

  const visibleEntries =
    filterPlayerId === 'all'
      ? entries
      : entries.filter((e) => e.playerId === filterPlayerId)

  const handleCopyLog = () => {
    const lines = [...visibleEntries]
      .reverse()
      .map(
        (e) =>
          `[${e.gameTimeSec}s | Tick#${e.tick}] ${e.name}${e.model ? ` (${e.model})` : ''} @ [${e.posBlock[0]},${e.posBlock[1]}]${
            e.targetPos ? ` -> 目标[${e.targetPos[0]},${e.targetPos[1]}]` : ''
          }\n  思考: ${e.thought}${e.plan ? `\n  计划: ${e.plan}` : ''}`,
      )
      .join('\n\n')
    void navigator.clipboard?.writeText(lines).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    })
  }

  return (
    <div className="panel">
      <h2>
        <span>🧠 坦克感知与自主思考终端</span>
        {entries.length > 0 && (
          <button
            type="button"
            className="chip"
            onClick={handleCopyLog}
            title="复制完整思考日志文本"
          >
            {copied ? '✓ 已复制' : '复制思考日志'}
          </button>
        )}
      </h2>

      {/* 1. 各车实时脑内作战计划看板 */}
      {liveTanks.length > 0 && (
        <div className="active-plans-box">
          <div className="active-plans-title">各车当前感知动作与持续计划</div>
          {liveTanks.map((t) => {
            const colorHex = TANK_COLOR_PALETTE[t.color]?.main ?? '#f0a824'
            const curCol = Math.round(t.pos[0] / BLOCK_SIZE)
            const curRow = Math.round(t.pos[1] / BLOCK_SIZE)
            return (
              <div
                key={t.id}
                className="active-plan-card"
                style={{ borderLeftColor: colorHex }}
              >
                <div className="active-plan-top">
                  <span style={{ color: colorHex, fontWeight: 700 }}>{t.name}</span>
                  <span className="action-telemetry">
                    位置[{curCol},{curRow}]
                    {t.targetPos ? ` → 目标[${t.targetPos[0]},${t.targetPos[1]}]` : ''} ·{' '}
                    {FACE_ARROW[t.face] ?? t.face} · {t.firing ? '🔥开火' : '静默'}
                  </span>
                </div>
                <div className="active-plan-text">
                  📋 当前计划：{t.plan || t.thought || '正在扫描全图态势...'}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* 2. 按坦克筛选标签 */}
      {liveTanks.length > 1 && (
        <div className="preset-chips" style={{ marginBottom: 8 }}>
          <button
            type="button"
            className={`chip ${filterPlayerId === 'all' ? 'chip-active' : ''}`}
            onClick={() => setFilterPlayerId('all')}
          >
            全部 ({entries.length})
          </button>
          {liveTanks.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`chip ${filterPlayerId === t.id ? 'chip-active' : ''}`}
              onClick={() => setFilterPlayerId(t.id)}
            >
              {t.name}
            </button>
          ))}
        </div>
      )}

      {/* 3. 实时打印的思考意识滚动流 */}
      {visibleEntries.length === 0 ? (
        <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>
          等待坦克雷达感知敌情并输出自主思考...
        </div>
      ) : (
        <div className="thought-list">
          {visibleEntries.map((item) => {
            const colorHex = TANK_COLOR_PALETTE[item.color]?.main ?? '#f0a824'
            return (
              <div
                key={item.key}
                className="thought-item"
                style={{ borderLeft: `3px solid ${colorHex}` }}
              >
                <div className="thought-header">
                  <span style={{ color: colorHex, fontWeight: 700 }}>
                    ● {item.name} {item.model ? `[${item.model}]` : ''}
                  </span>
                  <span>
                    {item.gameTimeSec}s · #{item.tick}
                  </span>
                </div>

                <div className="thought-cmd-bar">
                  <span>📍 当前[{item.posBlock[0]},{item.posBlock[1]}]</span>
                  {item.targetPos && (
                    <span>🎯 机动→[{item.targetPos[0]},{item.targetPos[1]}]</span>
                  )}
                  <span>🧭 {FACE_ARROW[item.face] ?? item.face}</span>
                  <span>{item.firing ? '🔥 开火压制' : '🛡️ 机动规避'}</span>
                </div>

                <div className="thought-body">💭 {item.thought}</div>
                {item.plan && (
                  <div className="thought-plan-line">📋 计划备忘：{item.plan}</div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** 从最新快照提取新增思考或计划更新，保留高达 80 条完整意识日志 */
export function collectNewThoughts(
  snapshot: TankSpectatorState,
  lastSigByPlayer: Map<string, string>,
  prevFeed: ThoughtEntry[],
): ThoughtEntry[] {
  const added: ThoughtEntry[] = []
  const gameTimeSec = (snapshot.gameTimeMs / 1000).toFixed(1)

  for (const t of snapshot.tanks) {
    if (!t.thought) continue
    const sig = `${t.thought}||${t.plan ?? ''}`
    const prevSig = lastSigByPlayer.get(t.id)
    if (prevSig !== sig) {
      lastSigByPlayer.set(t.id, sig)
      added.push({
        key: `${t.id}_${snapshot.tick}_${prevFeed.length + added.length}`,
        tick: snapshot.tick,
        gameTimeSec,
        playerId: t.id,
        name: t.name,
        model: t.model,
        color: t.color,
        posBlock: [Math.round(t.pos[0] / BLOCK_SIZE), Math.round(t.pos[1] / BLOCK_SIZE)],
        targetPos: t.targetPos,
        face: t.face,
        firing: t.firing,
        thought: t.thought,
        plan: t.plan,
      })
    }
  }
  if (added.length === 0) return prevFeed
  return [...added.reverse(), ...prevFeed].slice(0, 80)
}
