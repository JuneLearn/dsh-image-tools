import { MAX_DOWNLOAD_BYTES, MAX_ERROR_BYTES, MAX_JSON_BYTES } from './constants.js'
import { ImageToolsError, httpError } from './errors.js'

export function combinedSignal(signal, timeoutMs) {
  const controller = new AbortController()
  let timedOut = false
  const onAbort = () => controller.abort(signal?.reason)
  if (signal?.aborted === true) onAbort()
  else signal?.addEventListener?.('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup() {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
    },
  }
}

export async function readBodyLimited(response, maxBytes, label) {
  const declared = Number(response.headers.get('content-length') ?? 0)
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ImageToolsError('response_too_large', `${label}超过 ${Math.ceil(maxBytes / 1024 / 1024)}MB 上限`)
  }
  if (response.body === null) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = Buffer.from(value)
      total += chunk.length
      if (total > maxBytes) {
        await reader.cancel()
        throw new ImageToolsError('response_too_large', `${label}超过 ${Math.ceil(maxBytes / 1024 / 1024)}MB 上限`)
      }
      chunks.push(chunk)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

function parseJson(bytes, label) {
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new ImageToolsError('invalid_response', `${label}不是合法 JSON`)
  }
}

export async function fetchBuffer(url, init, options = {}) {
  const timeoutMs = options.timeoutMs ?? 180_000
  const combined = combinedSignal(options.signal, timeoutMs)
  const fetchFn = options.fetchFn ?? globalThis.fetch
  try {
    const response = await fetchFn(url, { ...init, signal: combined.signal })
    const maxBytes = response.ok ? (options.maxBytes ?? MAX_JSON_BYTES) : MAX_ERROR_BYTES
    const body = await readBodyLimited(response, maxBytes, response.ok ? 'API 响应' : 'API 错误响应')
    if (!response.ok) {
      let payload
      try { payload = JSON.parse(body.toString('utf8')) } catch { payload = { message: body.toString('utf8').slice(0, 500) } }
      throw httpError(response.status, payload)
    }
    return { response, body }
  } catch (error) {
    if (options.signal?.aborted === true) throw new ImageToolsError('cancelled', '请求已取消', { cause: error })
    if (combined.timedOut()) {
      throw new ImageToolsError('timeout', `请求超时（${Math.round(timeoutMs / 1000)}s）；上游可能仍在处理，未自动重试`, {
        cause: error,
        retryable: true,
        ambiguous: true,
      })
    }
    if (error instanceof ImageToolsError) throw error
    throw new ImageToolsError('network', error instanceof Error ? error.message : String(error), { cause: error, retryable: true })
  } finally {
    combined.cleanup()
  }
}

export async function fetchJson(url, init, options = {}) {
  const { response, body } = await fetchBuffer(url, init, { ...options, maxBytes: options.maxBytes ?? MAX_JSON_BYTES })
  const value = parseJson(body, 'API 响应')
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ImageToolsError('invalid_response', 'API 响应必须是 JSON 对象')
  }
  return { response, value }
}

export async function downloadImage(url, options = {}) {
  let parsed
  try { parsed = new URL(url) } catch { throw new ImageToolsError('invalid_response', '返回的图片 URL 不合法') }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new ImageToolsError('invalid_response', '返回的图片 URL 必须使用 http(s)')
  }
  const { body } = await fetchBuffer(parsed.toString(), {
    method: 'GET',
    headers: { 'User-Agent': 'dsh-image-tools/0.1' },
  }, { ...options, maxBytes: options.maxBytes ?? MAX_DOWNLOAD_BYTES })
  return body
}
