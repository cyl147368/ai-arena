import { TANK_COLOR_PALETTE, type TankSpectatorState } from '@ai-arena/game-tank'

export interface ThoughtEntry {
  key: string
  tick: number
  playerId: string
  name: string
  model?: string
  color: keyof typeof TANK_COLOR_PALETTE
  thought: string
}

export function ThoughtFeed({ entries }: { entries: ThoughtEntry[] }) {
  return (
    <div className="panel">
      <h2>
        <span>AI 战术内心独白</span>
        <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 400 }}>
          仅观众可见 · 战争迷雾隔离
        </span>
      </h2>

      {entries.length === 0 ? (
        <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>
          等待各模型在决策窗口输出战术思考...
        </div>
      ) : (
        <div className="thought-list">
          {entries.map((item) => {
            const colorHex = TANK_COLOR_PALETTE[item.color]?.main ?? '#f0a824'
            return (
              <div key={item.key} className="thought-item">
                <div className="thought-header">
                  <span style={{ color: colorHex, fontWeight: 700 }}>
                    ● {item.name} {item.model ? `(${item.model})` : ''}
                  </span>
                  <span>Tick #{item.tick}</span>
                </div>
                <div>{item.thought}</div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** 从最新快照提取与历史不同的新思考记录 */
export function collectNewThoughts(
  snapshot: TankSpectatorState,
  lastThoughtByPlayer: Map<string, string>,
  prevFeed: ThoughtEntry[],
): ThoughtEntry[] {
  const added: ThoughtEntry[] = []
  for (const t of snapshot.tanks) {
    if (!t.thought) continue
    const prev = lastThoughtByPlayer.get(t.id)
    if (prev !== t.thought) {
      lastThoughtByPlayer.set(t.id, t.thought)
      added.push({
        key: `${t.id}_${snapshot.tick}_${t.thought.slice(0, 12)}`,
        tick: snapshot.tick,
        playerId: t.id,
        name: t.name,
        model: t.model,
        color: t.color,
        thought: t.thought,
      })
    }
  }
  if (added.length === 0) return prevFeed
  return [...added.reverse(), ...prevFeed].slice(0, 40)
}
