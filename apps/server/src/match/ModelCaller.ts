import dns from 'node:dns'
import Ajv, { type ValidateFunction } from 'ajv'
import { fetch as undiciFetch, type Dispatcher } from 'undici'
import type { JSONSchema } from '@ai-arena/engine-core'
import { sanitizeLogMessage } from '../logger'
import {
  SsrfBlockedError,
  buildChatCompletionsUrl,
  buildOpenAiEndpointUrl,
  createSsrfSafeDispatcher,
} from './ssrf'

export interface SecretModelConfig {
  baseUrl: string
  apiKey: string
  model: string
}

export interface ModelCallerOptions {
  timeoutMs: number
  maxResponseBytes: number
  allowPrivateUrl: boolean
  customLookup?: typeof dns.lookup
  customDispatcher?: Dispatcher
}

/**
 * 从模型输出字符串中提取 JSON 对象（兼容 <think> 标签与 ```json 代码块）
 */
export function extractJsonObject(rawContent: string): unknown {
  const withoutThink = rawContent.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  try {
    return JSON.parse(withoutThink)
  } catch {
    // 尝试提取 ```json ... ``` 或首个 {...} 对象
    const codeFenceMatch = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i)
    if (codeFenceMatch) {
      return JSON.parse(codeFenceMatch[1].trim())
    }
    const firstBrace = withoutThink.indexOf('{')
    const lastBrace = withoutThink.lastIndexOf('}')
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(withoutThink.slice(firstBrace, lastBrace + 1))
    }
    throw new Error('Model output does not contain valid JSON object')
  }
}

async function readBodyWithLimit(res: { body: AsyncIterable<Uint8Array> | null }, maxBytes: number): Promise<string> {
  if (!res.body) return ''
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of res.body) {
    total += chunk.byteLength
    if (total > maxBytes) {
      throw new Error(`Model response exceeded max size (${maxBytes} bytes)`)
    }
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

export class ModelCaller {
  private readonly ajv = new Ajv({ allErrors: true, removeAdditional: false })
  private readonly validators = new Map<string, ValidateFunction>()
  private readonly safeDispatcher: Dispatcher

  constructor(private readonly opts: ModelCallerOptions) {
    this.safeDispatcher =
      opts.customDispatcher ?? createSsrfSafeDispatcher(opts.customLookup)
  }

  private getValidator(gameId: string, schema: JSONSchema): ValidateFunction {
    let fn = this.validators.get(gameId)
    if (!fn) {
      fn = this.ajv.compile(schema)
      this.validators.set(gameId, fn)
    }
    return fn
  }

  /**
   * 发起单次决策调用：构建 OpenAI 兼容请求 → SSRF 防护 → 大小限制 → JSON 提取与 Schema 校验
   */
  async decide<TAction>(params: {
    gameId: string
    rulesPrompt: string
    actionSchema: JSONSchema
    observation: unknown
    modelConfig: SecretModelConfig
  }): Promise<TAction> {
    const endpoint = buildChatCompletionsUrl(
      params.modelConfig.baseUrl,
      this.opts.allowPrivateUrl,
    )

    const payload = {
      model: params.modelConfig.model,
      messages: [
        { role: 'system', content: params.rulesPrompt },
        { role: 'user', content: JSON.stringify(params.observation) },
      ],
      temperature: 0.4,
      max_tokens: 3000,
    }

    try {
      const res = await undiciFetch(endpoint, {
        method: 'POST',
        dispatcher: this.opts.allowPrivateUrl ? this.opts.customDispatcher : this.safeDispatcher,
        headers: {
          Authorization: `Bearer ${params.modelConfig.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'OpenAI/JS 4.86.1',
        },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: AbortSignal.timeout(this.opts.timeoutMs),
      })

      if (!res.ok) {
        const errBody = await readBodyWithLimit(res, 2048).catch(() => '')
        throw new Error(
          `HTTP ${res.status}: ${sanitizeLogMessage(errBody.slice(0, 200), [params.modelConfig.apiKey])}`,
        )
      }

      const text = await readBodyWithLimit(res, this.opts.maxResponseBytes)
      if (text.trimStart().startsWith('<')) {
        throw new Error(`Upstream gateway returned HTML page instead of JSON (HTTP ${res.status})`)
      }
      const parsedEnvelope = JSON.parse(text) as {
        choices?: Array<{
          message?: { content?: string | null; reasoning_content?: string | null }
        }>
      }
      const msgObj = parsedEnvelope.choices?.[0]?.message
      const content =
        typeof msgObj?.content === 'string' && msgObj.content.trim().length > 0
          ? msgObj.content
          : typeof msgObj?.reasoning_content === 'string'
            ? msgObj.reasoning_content
            : ''
      if (content.trim().length === 0) {
        throw new Error('Empty choices[0].message.content from model')
      }

      const actionObj = extractJsonObject(content)
      const validate = this.getValidator(params.gameId, params.actionSchema)
      if (!validate(actionObj)) {
        const reason = this.ajv.errorsText(validate.errors)
        throw new Error(`Action schema validation failed: ${reason}`)
      }

      return actionObj as TAction
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        throw err
      }
      const rawMsg = err instanceof Error ? err.message : String(err)
      const causeMsg =
        err instanceof Error && err.cause instanceof Error ? err.cause.message : ''
      if (rawMsg.includes('SSRF_BLOCKED') || causeMsg.includes('SSRF_BLOCKED') || err instanceof Error && err.cause instanceof SsrfBlockedError) {
        throw new SsrfBlockedError(
          sanitizeLogMessage(causeMsg || rawMsg, [params.modelConfig.apiKey]),
        )
      }
      throw new Error(
        sanitizeLogMessage(`${rawMsg}${causeMsg ? ` (${causeMsg})` : ''}`, [
          params.modelConfig.apiKey,
        ]),
      )
    }
  }

  /**
   * 供前端“测试连接”按钮使用的探针检查
   */
  async testConnection(modelConfig: SecretModelConfig): Promise<{ latencyMs: number; sampleReply: string }> {
    const endpoint = buildChatCompletionsUrl(modelConfig.baseUrl, this.opts.allowPrivateUrl)
    const start = performance.now()
    try {
      const res = await undiciFetch(endpoint, {
        method: 'POST',
        dispatcher: this.opts.allowPrivateUrl ? this.opts.customDispatcher : this.safeDispatcher,
        headers: {
          Authorization: `Bearer ${modelConfig.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'OpenAI/JS 4.86.1',
        },
        body: JSON.stringify({
          model: modelConfig.model,
          messages: [{ role: 'user', content: 'Reply with JSON: {"ok":true}' }],
          max_tokens: 32,
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(Math.max(this.opts.timeoutMs, 12000)),
      })

      if (!res.ok) {
        const errBody = await readBodyWithLimit(res, 1024).catch(() => '')
        throw new Error(
          `HTTP ${res.status}: ${sanitizeLogMessage(errBody.slice(0, 160), [modelConfig.apiKey])}`,
        )
      }

      const text = await readBodyWithLimit(res, this.opts.maxResponseBytes)
      const data = JSON.parse(text) as { choices?: Array<{ message?: { content?: string } }> }
      const reply = data.choices?.[0]?.message?.content ?? ''
      return {
        latencyMs: Math.round(performance.now() - start),
        sampleReply: reply.slice(0, 120),
      }
    } catch (err) {
      if (err instanceof SsrfBlockedError) throw err
      if (err instanceof Error && err.cause instanceof SsrfBlockedError) throw err.cause
      const msg = err instanceof Error ? err.message : String(err)
      throw new Error(sanitizeLogMessage(msg, [modelConfig.apiKey]))
    }
  }

  /**
   * 拉取 OpenAI 兼容网关的 `/models` 列表（带完整 SSRF 防护与大小限制）
   */
  async listModels(params: { baseUrl: string; apiKey: string }): Promise<string[]> {
    const endpoint = buildOpenAiEndpointUrl(
      params.baseUrl,
      '/models',
      this.opts.allowPrivateUrl,
    )
    try {
      const res = await undiciFetch(endpoint, {
        method: 'GET',
        dispatcher: this.opts.allowPrivateUrl ? this.opts.customDispatcher : this.safeDispatcher,
        headers: {
          Authorization: `Bearer ${params.apiKey}`,
          Accept: 'application/json',
          'User-Agent': 'OpenAI/JS 4.86.1',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      })

      if (!res.ok) {
        const errBody = await readBodyWithLimit(res, 1024).catch(() => '')
        throw new Error(
          `HTTP ${res.status}: ${sanitizeLogMessage(errBody.slice(0, 160), [params.apiKey])}`,
        )
      }

      // 模型目录可能较大，上限放宽至 512KB
      const text = await readBodyWithLimit(res, 512 * 1024)
      const parsed = JSON.parse(text) as {
        data?: Array<{ id?: string; name?: string }>
        models?: Array<{ id?: string; model?: string; name?: string } | string>
      }

      const rawList = Array.isArray(parsed.data)
        ? parsed.data.map((m) => m.id || m.name || '')
        : Array.isArray(parsed.models)
          ? parsed.models.map((m) =>
              typeof m === 'string' ? m : m.id || m.model || m.name || '',
            )
          : []

      const unique = [...new Set(rawList.map((s) => s.trim()).filter(Boolean))]
      unique.sort((a, b) => a.localeCompare(b))
      return unique.slice(0, 300)
    } catch (err) {
      if (err instanceof SsrfBlockedError) throw err
      if (err instanceof Error && err.cause instanceof SsrfBlockedError) throw err.cause
      const msg = err instanceof Error ? err.message : String(err)
      throw new Error(sanitizeLogMessage(msg, [params.apiKey]))
    }
  }
}
