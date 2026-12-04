import dns from 'node:dns'
import net from 'node:net'
import { Agent } from 'undici'

export class SsrfBlockedError extends Error {
  readonly code = 'SSRF_BLOCKED'
  constructor(message: string) {
    super(message)
    this.name = 'SsrfBlockedError'
  }
}

function isBlockedIPv4Parts(parts: number[]): boolean {
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true
  }
  const [a, b] = parts
  return (
    a === 0 || // 0.0.0.0/8
    a === 10 || // 10.0.0.0/8
    a === 127 || // 127.0.0.0/8 loopback
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT
    (a === 169 && b === 254) || // 169.254.0.0/16 link-local / cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
    (a === 192 && b === 168) || // 192.168.0.0/16
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 benchmark
    a >= 224 // multicast & reserved
  )
}

/**
 * 判断 IP（IPv4 或 IPv6，含 ::ffff: 映射点分与十六进制形式）是否属于禁止访问的内网/保留地址
 */
export function isBlockedIP(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '')

  if (net.isIPv4(ip)) {
    return isBlockedIPv4Parts(ip.split('.').map(Number))
  }

  if (!net.isIPv6(ip)) {
    return true
  }

  if (ip === '::' || ip === '::1') {
    return true
  }

  // ::ffff:a.b.c.d 点分形式
  if (ip.startsWith('::ffff:')) {
    const rest = ip.slice('::ffff:'.length)
    if (net.isIPv4(rest)) {
      return isBlockedIPv4Parts(rest.split('.').map(Number))
    }
    // ::ffff:7f00:1 十六进制形式
    const hexParts = rest.split(':')
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16)
      const lo = parseInt(hexParts[1], 16)
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        return isBlockedIPv4Parts([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff])
      }
    }
    return true
  }

  // fe80::/10 link-local, fc00::/7 unique local, ff00::/8 multicast
  if (
    ip.startsWith('fe8') ||
    ip.startsWith('fe9') ||
    ip.startsWith('fea') ||
    ip.startsWith('feb') ||
    ip.startsWith('fc') ||
    ip.startsWith('fd') ||
    ip.startsWith('ff')
  ) {
    return true
  }

  return false
}

/**
 * 校验并标准化玩家提供的模型 baseUrl，返回拼接好目标子路径（如 `/chat/completions` 或 `/models`）的完整 URL
 */
export function buildOpenAiEndpointUrl(
  baseUrl: string,
  subPath: '/chat/completions' | '/models',
  allowPrivate = false,
): string {
  let parsed: URL
  try {
    parsed = new URL(baseUrl.trim())
  } catch {
    throw new Error('INVALID_BASE_URL: baseUrl 不是合法的 URL')
  }

  if (!allowPrivate && parsed.protocol !== 'https:') {
    throw new SsrfBlockedError('仅允许使用 https:// 协议的模型端点')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SsrfBlockedError('仅支持 http/https 协议')
  }

  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError('baseUrl 不允许包含内嵌账号密码')
  }

  const bareHost = parsed.hostname.replace(/^\[|\]$/g, '')
  if (!allowPrivate) {
    if (bareHost.toLowerCase() === 'localhost' || bareHost.endsWith('.local')) {
      throw new SsrfBlockedError('禁止访问本地主机地址')
    }
    if (net.isIP(bareHost) !== 0 && isBlockedIP(bareHost)) {
      throw new SsrfBlockedError(`禁止访问内网或保留 IP 地址: ${bareHost}`)
    }
  }

  let cleanPath = parsed.pathname.replace(/\/+$/, '')
  if (cleanPath.endsWith('/chat/completions')) {
    cleanPath = cleanPath.slice(0, -'/chat/completions'.length)
  } else if (cleanPath.endsWith('/models')) {
    cleanPath = cleanPath.slice(0, -'/models'.length)
  }

  if (cleanPath === '') {
    parsed.pathname = `/v1${subPath}`
  } else {
    parsed.pathname = `${cleanPath}${subPath}`
  }
  parsed.search = ''
  parsed.hash = ''
  return parsed.toString()
}

export function buildChatCompletionsUrl(baseUrl: string, allowPrivate = false): string {
  return buildOpenAiEndpointUrl(baseUrl, '/chat/completions', allowPrivate)
}

/**
 * 创建防 DNS Rebinding 的 undici Agent：
 * 在连接建立时的同一次 lookup 回调中检查所有解析出的 IP，杜绝先查后连的 TOCTOU 漏洞。
 */
export function createSsrfSafeDispatcher(lookupFn: typeof dns.lookup = dns.lookup): Agent {
  return new Agent({
    connect: {
      lookup(hostname, options, callback) {
        lookupFn(hostname, { ...options, all: true }, (err, addresses) => {
          if (err) {
            callback(err, [], 4)
            return
          }
          const list = Array.isArray(addresses)
            ? addresses
            : [{ address: addresses as unknown as string, family: 4 }]
          if (list.length === 0) {
            callback(new Error(`DNS resolution returned empty for ${hostname}`), [], 4)
            return
          }
          for (const entry of list) {
            if (isBlockedIP(entry.address)) {
              callback(
                new SsrfBlockedError(`DNS 解析命中受限内网地址 (${entry.address})`),
                [],
                entry.family,
              )
              return
            }
          }
          if (options && options.all) {
            callback(null, list)
          } else {
            callback(null, list[0].address as unknown as dns.LookupAddress[], list[0].family)
          }
        })
      },
    },
  })
}
