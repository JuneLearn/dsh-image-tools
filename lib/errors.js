const SECRET_PATTERNS = [
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted]'],
  [/([?&](?:api_?key|key|token)=)[^&\s]+/gi, '$1[redacted]'],
  [/(bearer\s+)[A-Za-z0-9._~-]+/gi, '$1[redacted]'],
]

export function sanitizeMessage(value) {
  let text = String(value ?? '')
  for (const [pattern, replacement] of SECRET_PATTERNS) text = text.replace(pattern, replacement)
  return text.slice(0, 1000)
}

export class ImageToolsError extends Error {
  constructor(code, message, options = {}) {
    super(sanitizeMessage(message), options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'ImageToolsError'
    this.code = code
    this.status = options.status
    this.retryable = options.retryable === true
    this.ambiguous = options.ambiguous === true
  }
}

export function errorInfo(error, fallbackCode = 'internal') {
  if (error instanceof ImageToolsError) {
    return {
      code: error.code,
      message: sanitizeMessage(error.message),
      retryable: error.retryable,
      ambiguous: error.ambiguous,
      ...(Number.isInteger(error.status) ? { status: error.status } : {}),
    }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { code: fallbackCode, message: sanitizeMessage(message), retryable: false, ambiguous: false }
}

export function httpError(status, payload) {
  const bodyError = payload?.error
  const upstreamCode = String(bodyError?.code ?? payload?.code ?? '')
  const detail = bodyError?.message ?? payload?.message ?? JSON.stringify(payload ?? {}).slice(0, 500)
  if (upstreamCode === 'moderation_blocked') {
    return new ImageToolsError('moderation_blocked', detail || '图片请求被内容审核拦截', { status })
  }
  if (status === 401 || status === 403) return new ImageToolsError('authentication', detail || `HTTP ${status}`, { status })
  if (status === 429) return new ImageToolsError('rate_limit', detail || 'HTTP 429', { status, retryable: true })
  if (status >= 500) return new ImageToolsError('upstream', detail || `HTTP ${status}`, { status, retryable: true, ambiguous: true })
  if (status === 400 || status === 404 || status === 405 || status === 422) {
    return new ImageToolsError('upstream_request', detail || `HTTP ${status}`, { status })
  }
  return new ImageToolsError('upstream', detail || `HTTP ${status}`, { status, ambiguous: status >= 500 })
}
