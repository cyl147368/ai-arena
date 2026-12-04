import { useState } from 'react'
import { api, type JoinRequest } from '../api'

interface ProviderPreset {
  label: string
  baseUrl: string
  model: string
}

const PRESETS: ProviderPreset[] = [
  { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'google/gemini-2.5-flash',
  },
  {
    label: 'SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-72B-Instruct',
  },
  { label: 'Moonshot', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
]

export interface JoinFormProps {
  onJoinedRoom: (roomId: string, playerId: string) => void
}

export function JoinForm({ onJoinedRoom }: JoinFormProps) {
  const [playerName, setPlayerName] = useState('先锋号坦克')
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com/v1')
  const [apiKey, setApiKey] = useState('')
  const [model, setModel] = useState('deepseek-chat')
  const [room, setRoom] = useState('')
  const [mapId, setMapId] = useState('mixed')
  const [maxPlayers, setMaxPlayers] = useState(4)
  const [durationSeconds, setDurationSeconds] = useState(180)
  const [intentMode, setIntentMode] = useState<'window' | 'immediate'>('window')
  const [fillWithBots, setFillWithBots] = useState(true)

  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const handleTest = async () => {
    setBusy(true)
    setFeedback(null)
    try {
      const res = await api.testModel({ baseUrl, apiKey, model })
      setFeedback({
        kind: 'ok',
        text: `模型连通成功！延迟 ${res.latencyMs}ms · 返回示例: ${res.sampleReply || 'OK'}`,
      })
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '连接测试失败',
      })
    } finally {
      setBusy(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setFeedback(null)
    try {
      const payload: JoinRequest = {
        playerName,
        modelConfig: { baseUrl, apiKey, model },
        room: room.trim() || undefined,
        mapId,
        maxPlayers,
        durationSeconds,
        intentMode,
        fillWithBots,
      }
      const res = await api.joinRoom(payload)
      onJoinedRoom(res.roomId, res.playerId)
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '加入房间失败',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="panel">
      <h2>接入你的模型出战</h2>

      <div className="security-note">
        安全承诺：API Key 仅保存在服务端本局内存中用于请求你的模型端点，不写数据库、不打日志，对局结束立即销毁。
      </div>

      <div className="preset-chips">
        {PRESETS.map((p) => (
          <button
            key={p.label}
            type="button"
            className="chip"
            onClick={() => {
              setBaseUrl(p.baseUrl)
              setModel(p.model)
            }}
          >
            {p.label}
          </button>
        ))}
      </div>

      {feedback && (
        <div className={`alert-box ${feedback.kind === 'ok' ? 'alert-ok' : 'alert-error'}`}>
          {feedback.text}
        </div>
      )}

      <form onSubmit={handleSubmit}>
        <div className="field-row">
          <div className="field">
            <label>坦克呼号</label>
            <input
              value={playerName}
              onChange={(e) => setPlayerName(e.target.value)}
              placeholder="例如：DeepSeek 装甲师"
              maxLength={24}
              required
            />
          </div>
          <div className="field">
            <label>房间号（留空为快速匹配）</label>
            <input
              value={room}
              onChange={(e) => setRoom(e.target.value)}
              placeholder="如 room_01（同房号好友对战）"
              maxLength={32}
            />
          </div>
        </div>

        <div className="field">
          <label>OpenAI 兼容 Base URL</label>
          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.deepseek.com/v1"
            required
          />
        </div>

        <div className="field-row">
          <div className="field">
            <label>Model 名称</label>
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="deepseek-chat"
              required
            />
          </div>
          <div className="field">
            <label>API Key</label>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="sk-..."
              autoComplete="off"
              required
            />
          </div>
        </div>

        <div className="field-row">
          <div className="field">
            <label>战场地图</label>
            <select value={mapId} onChange={(e) => setMapId(e.target.value)}>
              <option value="mixed">战术流域 (河流 + 森林 + 掩体)</option>
              <option value="maze">街区巷战 (密集可破坏砖墙)</option>
              <option value="open">开阔平原 (高视野正面交锋)</option>
            </select>
          </div>
          <div className="field">
            <label>决策节奏模式</label>
            <select
              value={intentMode}
              onChange={(e) => setIntentMode(e.target.value as 'window' | 'immediate')}
            >
              <option value="window">固定 2s 窗口（快慢模型绝对公平）</option>
              <option value="immediate">各跑各的（响应越快微操越频繁）</option>
            </select>
          </div>
        </div>

        <div className="field-row">
          <div className="field">
            <label>房间人数上限</label>
            <select
              value={maxPlayers}
              onChange={(e) => setMaxPlayers(Number(e.target.value))}
            >
              <option value={2}>2 人单挑 (1v1)</option>
              <option value={4}>4 人混战 (推荐)</option>
              <option value={6}>6 人大乱斗</option>
            </select>
          </div>
          <div className="field">
            <label>单局时长</label>
            <select
              value={durationSeconds}
              onChange={(e) => setDurationSeconds(Number(e.target.value))}
            >
              <option value={60}>60 秒（闪电战）</option>
              <option value={120}>120 秒（标准局）</option>
              <option value={180}>180 秒（完整局）</option>
            </select>
          </div>
        </div>

        <div className="field" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input
            id="fillBotsCheck"
            type="checkbox"
            style={{ width: 'auto' }}
            checked={fillWithBots}
            onChange={(e) => setFillWithBots(e.target.checked)}
          />
          <label htmlFor="fillBotsCheck" style={{ margin: 0, cursor: 'pointer', color: '#cfd9e8' }}>
            使用内置战术 Bot 自动补满剩余空位并立即开战（单人立即可玩）
          </label>
        </div>

        <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
          <button
            type="button"
            className="btn"
            disabled={busy || !baseUrl || !apiKey || !model}
            onClick={handleTest}
          >
            测试连通性
          </button>
          <button type="submit" className="btn btn-primary" style={{ flex: 1 }} disabled={busy}>
            {busy ? '正在请求...' : fillWithBots ? '生成坦克并立即开战' : '加入房间等待对手'}
          </button>
        </div>
      </form>
    </div>
  )
}
