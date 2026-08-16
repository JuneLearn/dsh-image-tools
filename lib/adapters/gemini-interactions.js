import { inspectImage } from '../assets.js'
import { DEFAULT_TIMEOUT_SECONDS } from '../constants.js'
import { ImageToolsError } from '../errors.js'
import { fetchJson } from '../http.js'

function baseUrl(profile) {
  let parsed
  try { parsed = new URL(String(profile.baseURL ?? '').trim()) } catch { throw new ImageToolsError('invalid_config', 'Gemini 接口地址不是合法 URL') }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new ImageToolsError('invalid_config', 'Gemini 接口地址必须使用 http(s)')
  let path = parsed.pathname.replace(/\/+$/, '')
  for (const suffix of ['/interactions', '/models']) if (path.endsWith(suffix)) path = path.slice(0, -suffix.length)
  parsed.pathname = path
  parsed.search = ''
  parsed.hash = ''
  return parsed
}

export function geminiEndpoint(profile, kind, modelId) {
  const base = baseUrl(profile)
  if (['interactions', 'generate', 'edit'].includes(kind)) base.pathname = `${base.pathname.replace(/\/+$/, '')}/interactions`
  else if (kind === 'model') {
    const modelsPath = base.pathname.replace(/\/+$/, '')
    base.pathname = `${modelsPath.endsWith('/models') ? modelsPath : `${modelsPath}/models`}/${encodeURIComponent(String(modelId).replace(/^models\//, ''))}`
    return base.toString()
  }
  else base.pathname = `${base.pathname.replace(/\/+$/, '')}/models`
  return base.toString()
}

function headersOf(profile, apiKey) {
  return {
    'x-goog-api-key': apiKey,
    'Content-Type': 'application/json; charset=utf-8',
    'User-Agent': 'dsh-image-tools/0.1',
  }
}

function decodeImageData(item) {
  let encoded = item?.data ?? item?.inline_data?.data ?? item?.inlineData?.data
  if (typeof encoded !== 'string' || encoded === '') return undefined
  const dataUri = /^data:image\/[A-Za-z0-9.+-]+;base64,(.*)$/s.exec(encoded)
  if (dataUri) encoded = dataUri[1]
  if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new ImageToolsError('invalid_response', 'Gemini 返回了非法 base64 图片')
  const data = Buffer.from(encoded, 'base64')
  inspectImage(data)
  return data
}

function imageItemsFromStep(step) {
  if (step?.type !== 'model_output') return []
  const candidates = []
  for (const key of ['content', 'output']) {
    const value = step[key]
    if (Array.isArray(value)) candidates.push(...value)
    else if (value && typeof value === 'object') candidates.push(value)
  }
  return candidates.filter(item => item?.type === 'image' || item?.inline_data || item?.inlineData)
}

export function decodeGeminiImages(result) {
  const candidates = []
  if (result?.output_image && typeof result.output_image === 'object') {
    candidates.push(result.output_image)
  } else if (Array.isArray(result?.steps)) {
    for (const step of result.steps) candidates.push(...imageItemsFromStep(step))
  }
  const images = []
  const seen = new Set()
  for (const item of candidates) {
    const data = decodeImageData(item)
    if (!data) continue
    const key = data.subarray(0, Math.min(64, data.length)).toString('base64') + data.length
    if (seen.has(key)) continue
    seen.add(key)
    images.push({ data, revisedPrompt: undefined })
  }
  if (images.length === 0) throw new ImageToolsError('invalid_response', 'Gemini 未返回 output_image 或模型输出图片')
  return images
}

export function buildGeminiPayload(modelId, request) {
  const input = [{ type: 'text', text: request.prompt }]
  for (const image of request.references ?? []) {
    input.push({ type: 'image', mime_type: image.mediaType, data: image.data.toString('base64') })
  }
  const responseFormat = { type: 'image', mime_type: `image/${request.options.outputFormat}` }
  if (request.options.aspectRatio !== 'auto') responseFormat.aspect_ratio = request.options.aspectRatio
  if (request.options.resolution !== 'AUTO') responseFormat.image_size = request.options.resolution
  return {
    model: modelId.replace(/^models\//, ''),
    input,
    response_format: responseFormat,
    store: false,
  }
}

async function requestGemini(profile, model, request, apiKey, runtime, mode) {
  const payload = buildGeminiPayload(model.id, request)
  const { response, value } = await fetchJson(geminiEndpoint(profile, mode), {
    method: 'POST',
    headers: headersOf(profile, apiKey),
    body: JSON.stringify(payload),
  }, { fetchFn: runtime.fetchFn, signal: runtime.signal, timeoutMs: (profile.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000 })
  return {
    images: decodeGeminiImages(value),
    usage: value.usage,
    providerRequestId: value.id ?? response.headers.get('x-request-id') ?? undefined,
    outputText: typeof value.output_text === 'string' ? value.output_text : undefined,
  }
}

export const geminiInteractionsAdapter = Object.freeze({
  protocol: 'gemini-interactions',

  async testConnection(profile, model, apiKey, runtime = {}) {
    const { value } = await fetchJson(geminiEndpoint(profile, 'model', model.id), {
      method: 'GET',
      headers: headersOf(profile, apiKey),
    }, { fetchFn: runtime.fetchFn, signal: runtime.signal, timeoutMs: (profile.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000 })
    const returned = String(value.name ?? '').replace(/^models\//, '')
    return {
      status: returned === model.id.replace(/^models\//, '') ? 'verified' : 'reachable',
      modelFound: returned === model.id.replace(/^models\//, ''),
      message: returned ? '连接成功，已验证模型' : '服务可达，但未返回模型标识',
    }
  },

  async listModels(profile, apiKey, runtime = {}) {
    const models = []
    let pageToken = ''
    for (let page = 0; page < 10; page += 1) {
      const endpoint = new URL(geminiEndpoint(profile, 'models'))
      endpoint.searchParams.set('pageSize', '1000')
      if (pageToken) endpoint.searchParams.set('pageToken', pageToken)
      const { value } = await fetchJson(endpoint.toString(), {
        method: 'GET',
        headers: headersOf(profile, apiKey),
      }, { fetchFn: runtime.fetchFn, signal: runtime.signal, timeoutMs: (profile.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000 })
      for (const item of Array.isArray(value.models) ? value.models : []) {
        const id = String(item?.name ?? '').replace(/^models\//, '')
        if (id) models.push({ id, name: item.displayName || id })
      }
      pageToken = String(value.nextPageToken ?? '')
      if (!pageToken) break
    }
    return models.sort((left, right) => left.id.localeCompare(right.id))
  },

  async generate(profile, model, request, apiKey, runtime = {}) {
    return requestGemini(profile, model, { ...request, references: [] }, apiKey, runtime, 'generate')
  },

  async edit(profile, model, request, apiKey, runtime = {}) {
    return requestGemini(profile, model, request, apiKey, runtime, 'edit')
  },
})
