import { inspectImage } from '../assets.js'
import { DEFAULT_TIMEOUT_SECONDS } from '../constants.js'
import { ImageToolsError } from '../errors.js'
import { downloadImage, fetchJson } from '../http.js'

function urlOf(value, label) {
  let parsed
  try { parsed = new URL(String(value ?? '').trim()) } catch { throw new ImageToolsError('invalid_config', `${label}不是合法 URL`) }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new ImageToolsError('invalid_config', `${label}必须使用 http(s)`) 
  return parsed
}

function apiRoot(profile) {
  const parsed = urlOf(profile.baseURL, 'OpenAI 接口地址')
  let path = parsed.pathname.replace(/\/+$/, '')
  for (const suffix of ['/images/generations', '/images/edits', '/models']) {
    if (path.endsWith(suffix)) path = path.slice(0, -suffix.length)
  }
  parsed.pathname = path
  parsed.search = ''
  parsed.hash = ''
  return parsed
}

export function openaiEndpoint(profile, kind) {
  const root = apiRoot(profile)
  root.pathname = `${root.pathname.replace(/\/+$/, '')}${kind === 'models' ? '/models' : `/images/${kind === 'generate' ? 'generations' : 'edits'}`}`
  return root.toString()
}

function headersOf(profile, apiKey) {
  return {
    Authorization: `Bearer ${apiKey}`,
    'User-Agent': 'dsh-image-tools/0.1',
  }
}

function decodeBase64(value) {
  let encoded = String(value ?? '')
  const dataUri = /^data:image\/[A-Za-z0-9.+-]+;base64,(.*)$/s.exec(encoded)
  if (dataUri) encoded = dataUri[1]
  if (encoded.length === 0 || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    throw new ImageToolsError('invalid_response', 'API 返回了非法 base64 图片数据')
  }
  const data = Buffer.from(encoded, 'base64')
  inspectImage(data)
  return data
}

export async function decodeOpenAIImages(result, runtime = {}) {
  const images = []
  for (const item of Array.isArray(result?.data) ? result.data : []) {
    if (item === null || typeof item !== 'object') continue
    let data
    if (typeof item.b64_json === 'string' && item.b64_json !== '') data = decodeBase64(item.b64_json)
    else if (typeof item.url === 'string' && item.url !== '') {
      data = await downloadImage(item.url, {
        fetchFn: runtime.fetchFn,
        signal: runtime.signal,
        timeoutMs: runtime.downloadTimeoutMs ?? 120_000,
      })
      inspectImage(data)
    }
    if (data) images.push({ data, revisedPrompt: typeof item.revised_prompt === 'string' ? item.revised_prompt : undefined })
  }
  if (images.length === 0) throw new ImageToolsError('invalid_response', 'API 未返回 data[].b64_json 或 data[].url 图片')
  return images
}

export function buildOpenAIGeneratePayload(modelId, prompt, options) {
  const payload = { model: modelId, prompt, n: 1 }
  if (options.size !== 'auto') payload.size = options.size
  if (options.quality !== undefined) payload.quality = options.quality
  if (options.outputFormat !== undefined) payload.output_format = options.outputFormat
  if (options.compression !== undefined) payload.output_compression = options.compression
  if (options.background !== undefined) payload.background = options.background
  return payload
}

function appendOpenAIOptions(form, options) {
  if (options.size !== 'auto') form.append('size', options.size)
  if (options.quality !== undefined) form.append('quality', options.quality)
  if (options.outputFormat !== undefined) form.append('output_format', options.outputFormat)
  if (options.compression !== undefined) form.append('output_compression', String(options.compression))
  if (options.background !== undefined) form.append('background', options.background)
}

async function requestImages(url, init, profile, runtime) {
  const { response, value } = await fetchJson(url, init, {
    fetchFn: runtime.fetchFn,
    signal: runtime.signal,
    timeoutMs: (profile.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000,
  })
  return {
    images: await decodeOpenAIImages(value, runtime),
    usage: value.usage,
    providerRequestId: response.headers.get('x-request-id') ?? undefined,
  }
}

export const openAIImagesAdapter = Object.freeze({
  protocol: 'openai-images',

  async testConnection(profile, model, apiKey, runtime = {}) {
    try {
      const models = await this.listModels(profile, apiKey, runtime)
      return {
        status: models.some(item => item.id === model.id) ? 'verified' : 'reachable',
        modelFound: models.some(item => item.id === model.id),
        message: models.some(item => item.id === model.id) ? '连接成功，已验证模型' : '连接成功，但模型列表中未找到当前模型',
      }
    } catch (error) {
      if (error instanceof ImageToolsError && error.code === 'upstream_request' && [404, 405].includes(error.status)) {
        return { status: 'reachable', modelFound: false, message: '服务可达，但不支持模型列表；请保留手工模型配置' }
      }
      throw error
    }
  },

  async listModels(profile, apiKey, runtime = {}) {
    const { value } = await fetchJson(openaiEndpoint(profile, 'models'), {
      method: 'GET',
      headers: headersOf(profile, apiKey),
    }, { fetchFn: runtime.fetchFn, signal: runtime.signal, timeoutMs: (profile.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000 })
    if (!Array.isArray(value.data)) throw new ImageToolsError('invalid_response', '模型接口未返回 data 数组')
    return value.data
      .filter(item => typeof item?.id === 'string' && item.id.trim() !== '')
      .map(item => ({ id: item.id, name: item.id }))
      .sort((left, right) => left.id.localeCompare(right.id))
  },

  async generate(profile, model, request, apiKey, runtime = {}) {
    const payload = buildOpenAIGeneratePayload(model.id, request.prompt, request.options)
    return requestImages(openaiEndpoint(profile, 'generate'), {
      method: 'POST',
      headers: { ...headersOf(profile, apiKey), 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
    }, profile, runtime)
  },

  async edit(profile, model, request, apiKey, runtime = {}) {
    const form = new FormData()
    const field = request.references.length === 1 ? 'image' : 'image[]'
    for (const image of request.references) form.append(field, new Blob([image.data], { type: image.mediaType }), image.name)
    if (request.mask) form.append('mask', new Blob([request.mask.data], { type: request.mask.mediaType }), request.mask.name)
    form.append('model', model.id)
    form.append('prompt', request.prompt)
    form.append('n', '1')
    appendOpenAIOptions(form, request.options)
    return requestImages(openaiEndpoint(profile, 'edit'), {
      method: 'POST',
      headers: headersOf(profile, apiKey),
      body: form,
    }, profile, runtime)
  },
})
