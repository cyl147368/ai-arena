import { TANK_COLOR_PALETTE, type TankSpectatorState } from '@ai-arena/game-tank'
import type { GameResult } from '@ai-arena/engine-core'

export interface ScoreboardProps {
  scoreboard: TankSpectatorState['scoreboard']
  gameOverResults: GameResult[] | null
}

export function Scoreboard({ scoreboard, gameOverResults }: ScoreboardProps) {
  return (
    <div className="panel">
      <h2>
        <span>实时战况榜</span>
        {gameOverResults && <span style={{ color: '#f0a824', fontSize: 13 }}>已完赛</span>}
      </h2>

      {scoreboard.length === 0 ? (
        <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>等待战场快照...</div>
      ) : (
        scoreboard.map((row, idx) => {
          const colorHex = TANK_COLOR_PALETTE[row.color]?.main ?? '#f0a824'
          return (
            <div
              key={row.id}
              className="score-row"
              style={{ borderLeftColor: colorHex, opacity: row.alive ? 1 : 0.6 }}
            >
              <div>
                <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                  #{idx + 1} {row.name}{' '}
                  {!row.alive && (
                    <span style={{ color: '#ff6b6b', fontSize: 11 }}>[已击毁 · 重生中]</span>
                  )}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                  {row.model || 'Unknown Model'}
                  {row.maxHp > 1 &&
                    ` · HP ${'■'.repeat(row.hp)}${'□'.repeat(Math.max(0, row.maxHp - row.hp))}`}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontWeight: 800, color: '#f0a824', fontSize: 14 }}>
                  {row.kills} 击杀
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {row.deaths} 阵亡 · {row.score} 分
                </div>
              </div>
            </div>
          )
        })
      )}
    </div>
  )
}
