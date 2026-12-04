import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import cors from '@fastify/cors'
import rateLimit from '@fastify/rate-limit'
import fastifyStatic from '@fastify/static'
import websocket from '@fastify/websocket'
import Fastify, { type FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
import { BUILTIN_MAPS } from '@ai-arena/game-tank'
import { loadConfig, type ServerConfig } from './config'
import { FASTIFY_REDACT_PATHS, sanitizeLogMessage } from './logger'
import { ModelCaller, type ModelCallerOptions } from './match/ModelCaller'
import { RoomManager } from './match/RoomManager'
import { SsrfBlockedError } from './match/ssrf'

export interface BuildServerOptions {
  config?: Partial<ServerConfig>
  modelCallerOptions?: Partial<ModelCallerOptions>
  enableLogger?: boolean
}

export interface ServerBundle {
  app: FastifyInstance
  roomManager: RoomManager
  modelCaller: ModelCaller
  config: ServerConfig
}

export async function buildServer(opts: BuildServerOptions = {}): Promise<ServerBundle> {
  const config = loadConfig(opts.config)

  const app = Fastify({
    bodyLimit: 64 * 1024,
    logger:
      opts.enableLogger === false
        ? false
        : {
            level: config.logLevel,
            redact: {
              paths: FASTIFY_REDACT_PATHS,
              censor: '***',
            },
          },
  })

  await app.register(cors, {
    origin: true,
    methods: ['GET', 'POST', 'OPTIONS'],
  })

  await app.register(rateLimit, {
    max: 120,
    timeWindow: '1 minute',
  })

  await app.register(websocket)

  const modelCaller = new ModelCaller({
    timeoutMs: config.modelTimeoutMs,
    maxResponseBytes: config.maxModelResponseBytes,
    allowPrivateUrl: config.allowPrivateModelUrl,
    ...opts.modelCallerOptions,
  })

  const roomManager = new RoomManager(config, modelCaller, (level, msg) => {
    app.log[level](msg)
  })

  app.addHook('onClose', async () => {
    roomManager.dispose()
  })

  // 健康检查与地图元数据列表
  app.get('/api/meta', async () => {
    return {
      maps: Object.values(BUILTIN_MAPS).map((m) => ({
        id: m.id,
        name: m.name,
        description: m.description,
      })),
      allowPrivateModelUrl: config.allowPrivateModelUrl,
      decisionIntervalMs: config.decisionIntervalMs,
    }
  })

  // 获取所有房间摘要（大厅列表）
  app.get('/api/rooms', async () => {
    return { rooms: roomManager.listRooms() }
  })

  // 拉取指定厂商端点的可用模型列表 (/v1/models)
  app.post('/api/models/list', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    handler: async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>
      const baseUrl = String(body.baseUrl ?? '').trim()
      const apiKey = String(body.apiKey ?? '').trim()

      if (!baseUrl || !apiKey) {
        return reply.code(400).send({
          error: 'INVALID_REQUEST',
          message: '请先填写 Base URL 和 API Key',
        })
      }

      try {
        const models = await modelCaller.listModels({ baseUrl, apiKey })
        return { ok: true, models }
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          return reply.code(403).send({ error: 'SSRF_BLOCKED', message: err.message })
        }
        const safeMsg = sanitizeLogMessage(
          err instanceof Error ? err.message : String(err),
          [apiKey],
        )
        return reply.code(400).send({ error: 'MODEL_LIST_FAILED', message: safeMsg })
      }
    },
  })

  // 单人自由编排多辆模型坦克（无需匹配等待，直接开战）
  app.post('/api/rooms/create-battle', {
    config: { rateLimit: { max: 15, timeWindow: '1 minute' } },
    handler: async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, any>
      const rawParticipants = Array.isArray(body.participants) ? body.participants : []
      const knownSecrets = rawParticipants
        .map((p: any) => p?.modelConfig?.apiKey)
        .filter((k: any): k is string => typeof k === 'string' && k.length > 0)

      try {
        const summary = roomManager.createCustomBattle({
          participants: rawParticipants,
          extraBots: typeof body.extraBots === 'number' ? body.extraBots : 0,
          mapId: typeof body.mapId === 'string' ? body.mapId : 'mixed',
          durationSeconds:
            typeof body.durationSeconds === 'number' ? body.durationSeconds : 120,
          intentMode: body.intentMode === 'immediate' ? 'immediate' : 'window',
        })
        return { ...summary, status: 'started' as const }
      } catch (err: any) {
        if (err instanceof SsrfBlockedError) {
          return reply.code(403).send({ error: 'SSRF_BLOCKED', message: err.message })
        }
        if (err?.code === 'SERVER_BUSY') {
          return reply.code(503).send({ error: 'SERVER_BUSY', message: err.message })
        }
        const safeMsg = sanitizeLogMessage(
          err instanceof Error ? err.message : String(err),
          knownSecrets,
        )
        return reply.code(400).send({ error: 'INVALID_REQUEST', message: safeMsg })
      }
    },
  })

  // 测试模型连通性
  app.post('/api/models/test', {
    config: { rateLimit: { max: 15, timeWindow: '1 minute' } },
    handler: async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>
      const baseUrl = String(body.baseUrl ?? '')
      const apiKey = String(body.apiKey ?? '')
      const model = String(body.model ?? '')

      if (!baseUrl || !apiKey || !model) {
        return reply.code(400).send({
          error: 'INVALID_REQUEST',
          message: '请完整填写 baseUrl、apiKey 和 model',
        })
      }

      try {
        const res = await modelCaller.testConnection({ baseUrl, apiKey, model })
        return { ok: true, ...res }
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          return reply.code(403).send({ error: 'SSRF_BLOCKED', message: err.message })
        }
        const safeMsg = sanitizeLogMessage(
          err instanceof Error ? err.message : String(err),
          [apiKey],
        )
        return reply.code(400).send({ error: 'INVALID_API_KEY', message: safeMsg })
      }
    },
  })

  // 创建或加入房间
  app.post('/api/rooms/join', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    handler: async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, any>
      const playerName = typeof body.playerName === 'string' ? body.playerName : ''
      const mc = body.modelConfig ?? {}
      const baseUrl = typeof mc.baseUrl === 'string' ? mc.baseUrl : ''
      const apiKey = typeof mc.apiKey === 'string' ? mc.apiKey : ''
      const model = typeof mc.model === 'string' ? mc.model : ''

      if (!playerName.trim() || !baseUrl.trim() || !apiKey.trim() || !model.trim()) {
        return reply.code(400).send({
          error: 'INVALID_REQUEST',
          message: 'playerName、baseUrl、apiKey、model 均为必填项',
        })
      }

      try {
        const result = await roomManager.joinRoom({
          playerName,
          modelConfig: { baseUrl, apiKey, model },
          room: typeof body.room === 'string' ? body.room : undefined,
          mapId: typeof body.mapId === 'string' ? body.mapId : undefined,
          maxPlayers: typeof body.maxPlayers === 'number' ? body.maxPlayers : undefined,
          durationSeconds:
            typeof body.durationSeconds === 'number' ? body.durationSeconds : undefined,
          intentMode: body.intentMode === 'immediate' ? 'immediate' : 'window',
          fillWithBots: Boolean(body.fillWithBots),
          verifyOnJoin: Boolean(body.verifyOnJoin),
        })
        return result
      } catch (err: any) {
        if (err instanceof SsrfBlockedError) {
          return reply.code(403).send({ error: 'SSRF_BLOCKED', message: err.message })
        }
        if (err?.code === 'ROOM_FULL') {
          return reply.code(409).send({ error: 'ROOM_FULL', message: err.message })
        }
        if (err?.code === 'SERVER_BUSY') {
          return reply.code(503).send({ error: 'SERVER_BUSY', message: err.message })
        }
        const safeMsg = sanitizeLogMessage(
          err instanceof Error ? err.message : String(err),
          [apiKey],
        )
        return reply.code(400).send({ error: 'INVALID_API_KEY', message: safeMsg })
      }
    },
  })

  // 一键启动纯内置 Bot 观战演示房间
  app.post('/api/rooms/demo', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    handler: async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, any>
      try {
        const summary = roomManager.createBotDemoRoom({
          mapId: typeof body.mapId === 'string' ? body.mapId : 'mixed',
          botCount: typeof body.botCount === 'number' ? body.botCount : 4,
          durationSeconds:
            typeof body.durationSeconds === 'number' ? body.durationSeconds : 120,
        })
        return summary
      } catch (err: any) {
        return reply
          .code(503)
          .send({ error: err?.code ?? 'DEMO_FAILED', message: err?.message ?? '创建失败' })
      }
    },
  })

  // 手动提前开始等待中的房间（可选补齐 Bot）
  app.post('/api/rooms/:roomId/start', async (req, reply) => {
    const { roomId } = req.params as { roomId: string }
    const body = (req.body ?? {}) as Record<string, any>
    try {
      const fillWithBots = body.fillWithBots !== false
      return roomManager.startWaitingRoom(roomId, fillWithBots)
    } catch (err: any) {
      const code = err?.code === 'ROOM_NOT_FOUND' ? 404 : 400
      return reply
        .code(code)
        .send({ error: err?.code ?? 'INVALID_REQUEST', message: err?.message })
    }
  })

  // 查询房间详情
  app.get('/api/rooms/:roomId', async (req, reply) => {
    const { roomId } = req.params as { roomId: string }
    const detail = roomManager.getRoomDetail(roomId)
    if (!detail) {
      return reply.code(404).send({ error: 'ROOM_NOT_FOUND', message: '房间不存在或已过期' })
    }
    return detail
  })

  // 获取已完成房间的回放数据（绝不包含任何 API Key，支持 ?download=1 直接触发文件下载）
  app.get('/api/rooms/:roomId/replay', async (req, reply) => {
    const { roomId } = req.params as { roomId: string }
    const query = (req.query ?? {}) as Record<string, string | undefined>
    const replay = roomManager.getReplay(roomId)
    if (!replay) {
      return reply.code(404).send({ error: 'REPLAY_NOT_FOUND', message: '回放尚未生成或已过期' })
    }
    if (query.download === '1') {
      const safeFile = `ai-arena-${roomId.replace(/[^A-Za-z0-9_-]/g, '')}.json`
      reply.header('Content-Disposition', `attachment; filename="${safeFile}"`)
      reply.header('Content-Type', 'application/json; charset=utf-8')
      return JSON.stringify(replay, null, 2)
    }
    return replay
  })

  // 玩家主动离开房间
  app.post('/api/rooms/:roomId/leave', async (req) => {
    const { roomId } = req.params as { roomId: string }
    const body = (req.body ?? {}) as Record<string, any>
    if (typeof body.playerId === 'string') {
      roomManager.leaveRoom(roomId, body.playerId)
    }
    return { ok: true }
  })

  // 观战只读 WebSocket
  app.get('/ws/spectate', { websocket: true }, (connOrSocket: any, req) => {
    const ws: WebSocket = connOrSocket.socket ?? connOrSocket
    const query = (req.query ?? {}) as Record<string, string | undefined>
    const roomId = query.roomId
    if (!roomId) {
      ws.send(JSON.stringify({ type: 'error', message: 'Missing roomId query parameter' }))
      ws.close()
      return
    }
    const ok = roomManager.attachSpectator(roomId, ws)
    if (!ok) {
      ws.send(JSON.stringify({ type: 'error', message: `Room ${roomId} not found` }))
      ws.close()
    }
  })

  // 开发环境调试端点
  if (process.env.NODE_ENV !== 'production') {
    app.get('/api/debug/rooms', async () => ({ rooms: roomManager.listRooms() }))
    app.post('/api/debug/rooms/:roomId/terminate', async (req) => {
      const { roomId } = req.params as { roomId: string }
      return { terminated: roomManager.terminateRoom(roomId) }
    })
  }

  // 生产模式下若存在前端构建产物，直接托管静态文件与 SPA 路由
  const currentDir = path.dirname(fileURLToPath(import.meta.url))
  const webDistPath = path.resolve(currentDir, '../../web/dist')
  if (fs.existsSync(webDistPath)) {
    await app.register(fastifyStatic, {
      root: webDistPath,
      prefix: '/',
    })
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api') || req.url.startsWith('/ws')) {
        reply.code(404).send({ error: 'NOT_FOUND', message: 'Endpoint not found' })
        return
      }
      reply.sendFile('index.html')
    })
  }

  return { app, roomManager, modelCaller, config }
}
