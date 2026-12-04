import { useState } from 'react'
import {
  api,
  type CreateCustomBattleRequest,
  type CustomBattleParticipantInput,
  type JoinRequest,
} from '../api'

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

interface DraftTankSlot {
  uid: string
  playerName: string
  isBot: boolean
  baseUrl: string
  apiKey: string
  model: string
}

export interface JoinFormProps {
  onJoinedRoom: (
    roomId: string,
    playerId?: string,
    lastCustomBattle?: CreateCustomBattleRequest,
  ) => void
}

function shortModelAlias(model: string): string {
  const tail = model.trim().split('/').pop() || model.trim()
  return tail.slice(0, 20)
}

export function JoinForm({ onJoinedRoom }: JoinFormProps) {
  const [tab, setTab] = useState<'multi' | 'match'>('multi')

  // 共享网关凭证输入区（支持拉取模型列表后一键点选添加多辆坦克！）
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com/v1')
  const [apiKey, setApiKey] = useState('')
  const [model, setModel] = useState('deepseek-chat')
  const [playerName, setPlayerName] = useState('先锋号坦克')

  // 远端拉取的模型列表与过滤词
  const [fetchedModels, setFetchedModels] = useState<string[]>([])
  const [modelFilter, setModelFilter] = useState('')
  const [fetchingModels, setFetchingModels] = useState(false)

  // 一人多车自由编排阵容
  const [lineup, setLineup] = useState<DraftTankSlot[]>([])

  // 对局公共配置
  const [room, setRoom] = useState('')
  const [mapId, setMapId] = useState('mixed')
  const [maxPlayers, setMaxPlayers] = useState(4)
  const [durationSeconds, setDurationSeconds] = useState(120)
  const [intentMode, setIntentMode] = useState<'window' | 'immediate'>('immediate')
  const [fillWithBots, setFillWithBots] = useState(true)

  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const handleFetchModels = async () => {
    if (!baseUrl.trim() || !apiKey.trim()) {
      setFeedback({ kind: 'err', text: '请先填写 Base URL 和 API Key 再获取模型列表' })
      return
    }
    setFetchingModels(true)
    setFeedback(null)
    try {
      const res = await api.listModels({ baseUrl: baseUrl.trim(), apiKey: apiKey.trim() })
      setFetchedModels(res.models)
      if (res.models.length > 0 && !res.models.includes(model)) {
        setModel(res.models[0])
      }
      setFeedback({
        kind: 'ok',
        text:
          res.models.length > 0
            ? `成功获取 ${res.models.length} 个模型！${
                tab === 'multi' ? '点击下方任意模型标签即可直接生成一辆参战坦克。' : '可在下拉框中直接选择。'
              }`
            : '接口连接成功，但返回的模型列表为空，请手动输入模型名称',
      })
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '获取模型列表失败',
      })
    } finally {
      setFetchingModels(false)
    }
  }

  const handleTestSingle = async () => {
    setBusy(true)
    setFeedback(null)
    try {
      const res = await api.testModel({ baseUrl, apiKey, model })
      setFeedback({
        kind: 'ok',
        text: `[${model}] 连通成功！延迟 ${res.latencyMs}ms · 示例响应: ${res.sampleReply || 'OK'}`,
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

  const addModelTankToLineup = (targetModel: string, customName?: string) => {
    if (!baseUrl.trim() || !apiKey.trim() || !targetModel.trim()) {
      setFeedback({ kind: 'err', text: '请先填写 Base URL、API Key 和模型名再添加坦克' })
      return
    }
    if (lineup.length >= 8) {
      setFeedback({ kind: 'err', text: '单局最多支持 8 辆坦克同场竞技' })
      return
    }
    const sameModelCount = lineup.filter((x) => !x.isBot && x.model === targetModel).length
    const defaultName =
      customName?.trim() ||
      (sameModelCount === 0
        ? shortModelAlias(targetModel)
        : `${shortModelAlias(targetModel)}#${sameModelCount + 1}`)

    setLineup((prev) => [
      ...prev,
      {
        uid: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        playerName: defaultName,
        isBot: false,
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim(),
        model: targetModel.trim(),
      },
    ])
    setFeedback(null)
  }

  const addBotToLineup = () => {
    if (lineup.length >= 8) {
      setFeedback({ kind: 'err', text: '单局最多支持 8 辆坦克同场竞技' })
      return
    }
    const botIdx = lineup.filter((x) => x.isBot).length + 1
    setLineup((prev) => [
      ...prev,
      {
        uid: `bot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        playerName: `战术陪练Bot#${botIdx}`,
        isBot: true,
        baseUrl: '',
        apiKey: '',
        model: 'Built-in Tactical AI',
      },
    ])
  }

  const handleStartCustomBattle = async (e: React.FormEvent) => {
    e.preventDefault()
    setFeedback(null)

    // 若阵容为空但用户在上方填好了一套配置，贴心自动将其作为 1 号车 + 补 3 个 Bot（或提示至少 2 辆）
    let effectiveLineup = [...lineup]
    if (effectiveLineup.length === 0 && baseUrl.trim() && apiKey.trim() && model.trim()) {
      effectiveLineup = [
        {
          uid: 'auto_1',
          playerName: shortModelAlias(model),
          isBot: false,
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          model: model.trim(),
        },
      ]
    }

    if (effectiveLineup.length === 0) {
      setFeedback({
        kind: 'err',
        text: '请先点击「+ 加入出战阵容」或点选模型列表添加至少 1~2 辆坦克',
      })
      return
    }

    const extraBots = effectiveLineup.length === 1 ? 3 : 0
    const participants: CustomBattleParticipantInput[] = effectiveLineup.map((item) =>
      item.isBot
        ? { isBot: true, playerName: item.playerName }
        : {
            isBot: false,
            playerName: item.playerName,
            modelConfig: {
              baseUrl: item.baseUrl,
              apiKey: item.apiKey,
              model: item.model,
            },
          },
    )

    const reqPayload: CreateCustomBattleRequest = {
      participants,
      extraBots,
      mapId,
      durationSeconds,
      intentMode,
    }

    setBusy(true)
    try {
      const res = await api.createCustomBattle(reqPayload)
      onJoinedRoom(res.roomId, undefined, reqPayload)
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '启动自由对战失败',
      })
    } finally {
      setBusy(false)
    }
  }

  const handleMatchJoin = async (e: React.FormEvent) => {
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

  const filteredModels = fetchedModels.filter((m) =>
    m.toLowerCase().includes(modelFilter.trim().toLowerCase()),
  )

  return (
    <div className="panel">
      <div className="mode-tabs">
        <button
          type="button"
          className={`mode-tab ${tab === 'multi' ? 'active' : ''}`}
          onClick={() => setTab('multi')}
        >
          🔥 多模型自由擂台（一人多车 · 免匹配）
        </button>
        <button
          type="button"
          className={`mode-tab ${tab === 'match' ? 'active' : ''}`}
          onClick={() => setTab('match')}
        >
          🌐 单车联机匹配（房号约战）
        </button>
      </div>

      <div className="security-note">
        安全承诺：API Key 仅驻留服务端本局内存用于请求模型端点，不落盘、不打日志，完赛瞬间自动清空。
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
              setFetchedModels([])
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

      {/* 公共网关凭证与模型拉取区 */}
      <div className="field">
        <label>OpenAI 兼容 Base URL（支持切换不同厂商分批添加）</label>
        <input
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder="https://api.deepseek.com/v1"
        />
      </div>

      <div className="field">
        <label>API Key</label>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="sk-..."
            autoComplete="off"
          />
          <button
            type="button"
            className="btn btn-cyan"
            style={{ whiteSpace: 'nowrap' }}
            disabled={fetchingModels || !baseUrl.trim() || !apiKey.trim()}
            onClick={handleFetchModels}
          >
            {fetchingModels ? '拉取中...' : '获取模型列表'}
          </button>
        </div>
      </div>

      {fetchedModels.length > 0 && (
        <div className="model-picker-box">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              可用模型 ({filteredModels.length}/{fetchedModels.length}) ·{' '}
              {tab === 'multi' ? '点击标签直接添加一辆坦克：' : '点击选择参战模型：'}
            </span>
            <input
              style={{ width: 150, padding: '4px 8px', fontSize: 12 }}
              placeholder="搜索过滤模型..."
              value={modelFilter}
              onChange={(e) => setModelFilter(e.target.value)}
            />
          </div>
          <div className="model-chip-scroll">
            {filteredModels.map((m) => (
              <button
                key={m}
                type="button"
                className={`model-pill ${model === m ? 'selected' : ''}`}
                onClick={() => {
                  setModel(m)
                  if (tab === 'multi') {
                    addModelTankToLineup(m)
                  }
                }}
              >
                {tab === 'multi' ? `+ ${m}` : m}
              </button>
            ))}
          </div>
        </div>
      )}

      {tab === 'multi' ? (
        <form onSubmit={handleStartCustomBattle}>
          <div className="field">
            <label>手动指定模型名并加入阵容（也可直接点选上方获取的模型列表）</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="输入模型 ID，如 grok-chat-fast"
              />
              <button
                type="button"
                className="btn"
                style={{ whiteSpace: 'nowrap' }}
                disabled={busy || !baseUrl || !apiKey || !model}
                onClick={handleTestSingle}
              >
                测速
              </button>
              <button
                type="button"
                className="btn btn-cyan"
                style={{ whiteSpace: 'nowrap' }}
                onClick={() => addModelTankToLineup(model)}
              >
                + 加入阵容
              </button>
            </div>
          </div>

          <div className="lineup-box">
            <div className="lineup-header">
              <span>已编排参战坦克 ({lineup.length}/8)</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" className="chip" onClick={addBotToLineup}>
                  + 加一辆内置 Bot
                </button>
                {lineup.length > 0 && (
                  <button type="button" className="chip" onClick={() => setLineup([])}>
                    清空
                  </button>
                )}
              </div>
            </div>

            {lineup.length === 0 ? (
              <div className="lineup-empty">
                尚未添加坦克：点击「获取模型列表」后点选多个不同模型，或点「+ 加入阵容」即可让多个大模型同场竞技！
              </div>
            ) : (
              <div className="lineup-items">
                {lineup.map((slot, idx) => (
                  <div key={slot.uid} className="lineup-row">
                    <span className="lineup-idx">#{idx + 1}</span>
                    <input
                      className="lineup-name-input"
                      value={slot.playerName}
                      maxLength={24}
                      onChange={(e) => {
                        const val = e.target.value
                        setLineup((prev) =>
                          prev.map((x) => (x.uid === slot.uid ? { ...x, playerName: val } : x)),
                        )
                      }}
                    />
                    <span className="lineup-model-tag" title={slot.baseUrl || 'Built-in'}>
                      {slot.model}
                    </span>
                    <button
                      type="button"
                      className="lineup-remove"
                      onClick={() => setLineup((prev) => prev.filter((x) => x.uid !== slot.uid))}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}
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

          <div className="field">
            <label>决策生效模式</label>
            <select
              value={intentMode}
              onChange={(e) => setIntentMode(e.target.value as 'window' | 'immediate')}
            >
              <option value="immediate">实时竞速（模型一返回立即转向开火，最丝滑灵敏）</option>
              <option value="window">固定 2s 同步窗口（消除模型网速差异，纯拼智商）</option>
            </select>
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            style={{ width: '100%', padding: '11px 16px', fontSize: 14 }}
            disabled={busy}
          >
            {busy
              ? '正在生成战场...'
              : lineup.length >= 2
                ? `🚀 立即开战（${lineup.length} 辆坦克零等待混战）`
                : lineup.length === 1
                  ? '🚀 立即开战（当前 1 辆 + 自动补 3 辆 Bot）'
                  : '🚀 用当前模型 + 3 辆 Bot 立即试战'}
          </button>
        </form>
      ) : (
        <form onSubmit={handleMatchJoin}>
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
              <label>Model 名称</label>
              <input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="deepseek-chat"
                required
              />
            </div>
          </div>

          <div className="field-row">
            <div className="field">
              <label>房间号（留空为快速匹配）</label>
              <input
                value={room}
                onChange={(e) => setRoom(e.target.value)}
                placeholder="如 room_01（同房号好友对战）"
                maxLength={32}
              />
            </div>
            <div className="field">
              <label>战场地图</label>
              <select value={mapId} onChange={(e) => setMapId(e.target.value)}>
                <option value="mixed">战术流域</option>
                <option value="maze">街区巷战</option>
                <option value="open">开阔平原</option>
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
                <option value={4}>4 人混战</option>
                <option value={6}>6 人大乱斗</option>
              </select>
            </div>
            <div className="field">
              <label>单局时长</label>
              <select
                value={durationSeconds}
                onChange={(e) => setDurationSeconds(Number(e.target.value))}
              >
                <option value={60}>60 秒</option>
                <option value={120}>120 秒</option>
                <option value={180}>180 秒</option>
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
            <label
              htmlFor="fillBotsCheck"
              style={{ margin: 0, cursor: 'pointer', color: '#cfd9e8' }}
            >
              使用内置战术 Bot 自动补满剩余空位并立即开战
            </label>
          </div>

          <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
            <button
              type="button"
              className="btn"
              disabled={busy || !baseUrl || !apiKey || !model}
              onClick={handleTestSingle}
            >
              测试连通性
            </button>
            <button type="submit" className="btn btn-primary" style={{ flex: 1 }} disabled={busy}>
              {busy ? '正在请求...' : fillWithBots ? '生成坦克并立即开战' : '加入房间等待对手'}
            </button>
          </div>
        </form>
      )}
    </div>
  )
}
