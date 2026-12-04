/**
 * 脱敏任意文本或错误消息中可能出现的 Bearer Token / sk- 密钥 / 自定义 apiKey
 */
export function sanitizeLogMessage(message: string, knownSecrets: string[] = []): string {
  let out = message
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('***')
    }
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, 'Bearer ***')
  out = out.replace(/\bsk-[A-Za-z0-9._\-]{6,}\b/g, 'sk-***')
  return out
}

export const FASTIFY_REDACT_PATHS = [
  'req.headers.authorization',
  'req.body.apiKey',
  'req.body.modelConfig.apiKey',
  'req.body.participants[*].modelConfig.apiKey',
  '*.apiKey',
]
