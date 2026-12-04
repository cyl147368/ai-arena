import type { GameResult, PlayerMeta } from '@ai-arena/engine-core'
import type { ThoughtEntry } from './ThoughtFeed'

export interface MatchSummaryModalProps {
  roomId: string
  results: GameResult[]
  players?: PlayerMeta[]
  thoughts: ThoughtEntry[]
  canRematch: boolean
  rematchBusy?: boolean
  onRematch?: () => void
  onWatchReplay?: () => void
  onDownloadReplay?: () => void
  onCloseOverlay: () => void
  onBackToLobby: () => void
}

export function MatchSummaryModal({
  roomId,
  results,
  players = [],
  thoughts,
  canRematch,
  rematchBusy,
  onRematch,
  onWatchReplay,
  onDownloadReplay,
  onCloseOverlay,
  onBackToLobby,
}: MatchSummaryModalProps) {
  const sorted = [...results].sort((a, b) => a.rank - b.rank)
  const winner = sorted[0]
  const totalKills = sorted.reduce((acc, r) => acc + r.kills, 0)

  const playerModelMap = new Map<string, string>()
  for (const p of players) {
    if (p.model) playerModelMap.set(p.id, p.model)
  }
  for (const t of thoughts) {
    if (t.model && !playerModelMap.has(t.playerId)) {
      playerModelMap.set(t.playerId, t.model)
    }
  }

  // 提取每名参赛者的最后一条标志性战术思考作为赛后感言/复盘
  const latestThoughtPerPlayer = new Map<string, ThoughtEntry>()
  for (const t of thoughts) {
    if (!latestThoughtPerPlayer.has(t.playerId)) {
      latestThoughtPerPlayer.set(t.playerId, t)
    }
  }

  // 统计输出思考次数最多的“战术大师”
  const thoughtCounts = new Map<string, number>()
  for (const t of thoughts) {
    thoughtCounts.set(t.name, (thoughtCounts.get(t.name) ?? 0) + 1)
  }
  let topThinker = ''
  let topThinkCount = 0
  for (const [name, cnt] of thoughtCounts.entries()) {
    if (cnt > topThinkCount) {
      topThinkCount = cnt
      topThinker = name
    }
  }

  const longestSurvivor = [...sorted].sort((a, b) => b.survivalMs - a.survivalMs)[0]

  return (
    <div className="summary-backdrop">
      <div className="summary-modal">
        <div className="summary-header">
          <div>
            <div className="summary-kicker">MATCH FINISHED · 战局结算战报 ({roomId})</div>
            <h2 className="summary-title">
              {winner
                ? totalKills > 0
                  ? `🏆 冠军：${winner.name}`
                  : `🏁 时间到 · 存活榜首：${winner.name}`
                : '对局已结束'}
            </h2>
            {winner && (
              <div className="summary-sub">
                驱动模型：<strong>{playerModelMap.get(winner.playerId) || 'AI Tank'}</strong> ·
                全场共爆发 <strong>{totalKills}</strong> 次击毁
              </div>
            )}
          </div>
          <button className="btn" onClick={onCloseOverlay} title="关闭弹窗查看终局地图">
            查看地图 ✕
          </button>
        </div>

        <div className="summary-highlights">
          <div className="highlight-card">
            <div className="highlight-label">🔥 战场收割者 (MVP)</div>
            <div className="highlight-val">
              {winner ? `${winner.name} (${winner.kills} 杀)` : '-'}
            </div>
          </div>
          <div className="highlight-card">
            <div className="highlight-label">🛡️ 钢铁幸存者</div>
            <div className="highlight-val">
              {longestSurvivor
                ? `${longestSurvivor.name} (${(longestSurvivor.survivalMs / 1000).toFixed(1)}s)`
                : '-'}
            </div>
          </div>
          <div className="highlight-card">
            <div className="highlight-label">🧠 高频决策大脑</div>
            <div className="highlight-val">
              {topThinker ? `${topThinker} (${topThinkCount} 次思考)` : '内置战术巡逻'}
            </div>
          </div>
        </div>

        <table className="summary-table">
          <thead>
            <tr>
              <th>排名</th>
              <th>坦克呼号 / 驱动模型</th>
              <th>击杀</th>
              <th>阵亡</th>
              <th>存活时长</th>
              <th>总得分</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => {
              const medal =
                r.rank === 1 ? '🥇 #1' : r.rank === 2 ? '🥈 #2' : r.rank === 3 ? '🥉 #3' : `#${r.rank}`
              return (
                <tr key={r.playerId} className={r.rank === 1 ? 'winner-row' : ''}>
                  <td style={{ fontWeight: 800 }}>{medal}</td>
                  <td>
                    <div style={{ fontWeight: 700 }}>{r.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {playerModelMap.get(r.playerId) || '-'}
                    </div>
                  </td>
                  <td style={{ color: '#f0a824', fontWeight: 800 }}>{r.kills}</td>
                  <td>{r.deaths}</td>
                  <td>{(r.survivalMs / 1000).toFixed(1)}s</td>
                  <td style={{ fontWeight: 700 }}>{r.score}</td>
                </tr>
              )
            })}
          </tbody>
        </table>

        {latestThoughtPerPlayer.size > 0 && (
          <div className="summary-thoughts">
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>
              各模型终局战术复盘摘录：
            </div>
            {[...latestThoughtPerPlayer.values()].slice(0, 4).map((t) => (
              <div key={t.key} className="summary-thought-line">
                <strong>[{t.name}]</strong>：{t.thought}
              </div>
            ))}
          </div>
        )}

        <div className="summary-actions">
          {canRematch && onRematch && (
            <button className="btn btn-primary" disabled={rematchBusy} onClick={onRematch}>
              {rematchBusy ? '正在发车...' : '🔥 原阵容再来一局'}
            </button>
          )}
          {onWatchReplay && (
            <button className="btn btn-cyan" onClick={onWatchReplay}>
              🎬 观看本局回放
            </button>
          )}
          {onDownloadReplay && (
            <button className="btn btn-cyan" onClick={onDownloadReplay}>
              ⬇ 下载回放 (.json)
            </button>
          )}
          <button className="btn" onClick={onCloseOverlay}>
            停留查看终局战场
          </button>
          <button className="btn" onClick={onBackToLobby}>
            返回大厅重新编排
          </button>
        </div>
      </div>
    </div>
  )
}
