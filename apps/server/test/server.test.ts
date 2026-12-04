import http from 'node:http'
import { WebSocket } from 'ws'
import { afterEach, describe, expect, it } from 'vitest'
import { TANK_ACTION_SCHEMA } from '@ai-arena/game-tank'
import { buildServer, type ServerBundle } from '../src/app'
import { sanitizeLogMessage } from '../src/logger'
import { ModelCaller, extractJsonObject } from '../src/match/ModelCaller'
import { SsrfBlockedError, buildChatCompletionsUrl, isBlockedIP } from '../src/match/ssrf'

describe('SSRF Protection & Secret Redaction', () => {
  it('blocks private IPv4, loopback, metadata, CGNAT, IPv6 local & IPv4-mapped IPv6', () => {
    expect(isBlockedIP('127.0.0.1')).toBe(true)
    expect(isBlockedIP('10.0.0.8')).toBe(true)
    expect(isBlockedIP('172.16.5.1')).toBe(true)
    expect(isBlockedIP('172.31.255.255')).toBe(true)
    expect(isBlockedIP('192.168.1.1')).toBe(true)
    expect(isBlockedIP('169.254.169.254')).toBe(true)
    expect(isBlockedIP('100.64.1.2')).toBe(true)
    expect(isBlockedIP('0.0.0.0')).toBe(true)
    expect(isBlockedIP('::1')).toBe(true)
    expect(isBlockedIP('fe80::1')).toBe(true)
    expect(isBlockedIP('fc00::1234')).toBe(true)
    expect(isBlockedIP('::ffff:127.0.0.1')).toBe(true)
    expect(isBlockedIP('::ffff:7f00:1')).toBe(true)
    expect(isBlockedIP('::ffff:a9fe:a9fe')).toBe(true)

    // Public IPs are allowed
    expect(isBlockedIP('8.8.8.8')).toBe(false)
    expect(isBlockedIP('1.1.1.1')).toBe(false)
    expect(isBlockedIP('172.32.0.1')).toBe(false)
    expect(isBlockedIP('2606:4700:4700::1111')).toBe(false)
  })

  it('rejects non-https and localhost URLs unless allowPrivate=true', () => {
    expect(() => buildChatCompletionsUrl('http://api.openai.com/v1', false)).toThrow(
      SsrfBlockedError,
    )
    expect(() => buildChatCompletionsUrl('https://localhost:11434/v1', false)).toThrow(
      SsrfBlockedError,
    )
    expect(() => buildChatCompletionsUrl('https://127.0.0.1/v1', false)).toThrow(
      SsrfBlockedError,
    )
    expect(() => buildChatCompletionsUrl('https://[::ffff:127.0.0.1]/v1', false)).toThrow(
      SsrfBlockedError,
    )

    expect(buildChatCompletionsUrl('https://api.deepseek.com/v1/', false)).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    )
    expect(buildChatCompletionsUrl('http://127.0.0.1:11434/v1', true)).toBe(
      'http://127.0.0.1:11434/v1/chat/completions',
    )
  })

  it('prevents DNS rebinding when domain resolves to private IP at connection lookup time', async () => {
    const caller = new ModelCaller({
      timeoutMs: 1000,
      maxResponseBytes: 8192,
      allowPrivateUrl: false,
      customLookup: ((_host: string, _opts: any, cb: any) => {
        cb(null, [{ address: '169.254.169.254', family: 4 }])
      }) as any,
    })

    await expect(
      caller.decide({
        gameId: 'tank',
        rulesPrompt: 'rules',
        actionSchema: TANK_ACTION_SCHEMA,
        observation: { tick: 1 },
        modelConfig: {
          baseUrl: 'https://evil-rebind.example.com/v1',
          apiKey: 'sk-super-secret-12345678',
          model: 'fake',
        },
      }),
    ).rejects.toThrow(SsrfBlockedError)
  })

  it('parses markdown-wrapped and <think>-prefixed JSON outputs and redacts secrets', () => {
    const raw = `<think>分析敌情...</think>\n\`\`\`json\n{"moveTo":[10,8],"face":"left","fire":true}\n\`\`\``
    expect(extractJsonObject(raw)).toEqual({ moveTo: [10, 8], face: 'left', fire: true })

    const sanitized = sanitizeLogMessage(
      'Auth failed with Bearer sk-mysecretkey999 and custom token my-priv-tok',
      ['my-priv-tok'],
    )
    expect(sanitized).not.toContain('sk-mysecretkey999')
    expect(sanitized).not.toContain('my-priv-tok')
  })
})

describe('Server End-to-End Match Lifecycle, WS Spectate & Memory Key Purge', () => {
  let mockLlmServer: http.Server | null = null
  let bundle: ServerBundle | null = null

  afterEach(async () => {
    if (bundle) {
      await bundle.app.close()
      bundle = null
    }
    if (mockLlmServer) {
      await new Promise<void>((resolve) => mockLlmServer!.close(() => resolve()))
      mockLlmServer = null
    }
  })

  it('runs a live match with mock LLM + 3 Bots, streams WS snapshots, saves replay, and purges API keys', async () => {
    let llmCalls = 0
    mockLlmServer = http.createServer((req, res) => {
      if (req.url === '/v1/models' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            data: [{ id: 'mock-gpt-fast' }, { id: 'mock-deepseek-tank' }],
          }),
        )
        return
      }
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        llmCalls += 1
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    moveTo: [14, 10],
                    face: 'right',
                    fire: true,
                    thought: `第 ${llmCalls} 次战术推进`,
                    memory: '向中路压制',
                  }),
                },
              },
            ],
          }),
        )
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => mockLlmServer!.listen(0, '127.0.0.1', () => resolve()))
    const llmAddr = mockLlmServer.address() as { port: number }
    const mockBaseUrl = `http://127.0.0.1:${llmAddr.port}/v1`

    bundle = await buildServer({
      enableLogger: false,
      config: {
        allowPrivateModelUrl: true,
        decisionIntervalMs: 300,
        modelTimeoutMs: 1000,
      },
    })
    await bundle.app.listen({ port: 0, host: '127.0.0.1' })
    const serverAddr = bundle.app.server.address() as { port: number }
    const apiBase = `http://127.0.0.1:${serverAddr.port}`

    // Verify /api/models/list fetches model catalog cleanly
    const listRes = await fetch(`${apiBase}/api/models/list`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: mockBaseUrl, apiKey: 'sk-test-list-key' }),
    })
    expect(listRes.status).toBe(200)
    const listBody = (await listRes.json()) as { ok: boolean; models: string[] }
    expect(listBody.models).toEqual(['mock-deepseek-tank', 'mock-gpt-fast'])

    // Verify /api/rooms/create-battle allows 1 person to pit multiple models without waiting
    const secretKey = 'sk-test-ephemeral-key-987654321'
    const joinRes = await fetch(`${apiBase}/api/rooms/create-battle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        participants: [
          {
            playerName: 'MockCommander',
            modelConfig: { baseUrl: mockBaseUrl, apiKey: secretKey, model: 'mock-gpt-fast' },
          },
          {
            playerName: 'MockChallenger',
            modelConfig: { baseUrl: mockBaseUrl, apiKey: secretKey, model: 'mock-deepseek-tank' },
          },
        ],
        extraBots: 2,
        mapId: 'open',
        durationSeconds: 15,
      }),
    })
    expect(joinRes.status).toBe(200)
    const joinBody = (await joinRes.json()) as { status: string; roomId: string }
    expect(joinBody.status).toBe('started')
    expect(bundle.roomManager.getSecretKeyCount(joinBody.roomId)).toBe(2)

    // Connect spectator WebSocket and collect welcome + snapshot messages
    const messages: any[] = []
    const ws = new WebSocket(`ws://127.0.0.1:${serverAddr.port}/ws/spectate?roomId=${joinBody.roomId}`)

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('WS timeout waiting for snapshots')), 5000)
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString())
        messages.push(msg)
        // Wait until we see welcome AND at least one snapshot where MockCommander's thought updated
        const hasWelcome = messages.some((m) => m.type === 'welcome')
        const hasThoughtSnapshot = messages.some(
          (m) =>
            m.type === 'snapshot' &&
            m.tanks?.some((t: any) => t.id === 'p1' && t.thought?.includes('战术推进')),
        )
        if (hasWelcome && hasThoughtSnapshot) {
          clearTimeout(timeout)
          resolve()
        }
      })
      ws.on('error', reject)
    })

    expect(llmCalls).toBeGreaterThanOrEqual(1)

    // Wait for game_over (10s match; ~9s remaining) or terminate test cleanly — let's wait for natural game_over!
    const gameOverMsg = await new Promise<any>((resolve, reject) => {
      const existing = messages.find((m) => m.type === 'game_over')
      if (existing) return resolve(existing)
      const timeout = setTimeout(() => reject(new Error('Timeout waiting for game_over')), 18000)
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString())
        if (msg.type === 'game_over') {
          clearTimeout(timeout)
          resolve(msg)
        }
      })
    })
    ws.close()

    expect(gameOverMsg.results.length).toBe(4)
    expect(Array.isArray(gameOverMsg.players)).toBe(true)

    // Crucial security assertion: secret API key MUST be purged from memory immediately on finish!
    expect(bundle.roomManager.getSecretKeyCount(joinBody.roomId)).toBe(0)

    // Replay endpoint returns valid replay without any API key leaked
    const replayRes = await fetch(`${apiBase}/api/rooms/${joinBody.roomId}/replay`)
    expect(replayRes.status).toBe(200)
    const replayText = await replayRes.text()
    expect(replayText).not.toContain(secretKey)
    const replayJson = JSON.parse(replayText)
    expect(replayJson.actions.length).toBeGreaterThan(0)
  }, 20000)
})
