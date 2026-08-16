import { basename } from 'node:path'
import { adapterFor } from './adapters/index.js'
import { inspectImage, readImageSource, readImageSources, saveAsset, sessionCwdOf, validateMask } from './assets.js'
import {
  CREDENTIAL_REF_PATTERN,
  DEFAULT_TIMEOUT_SECONDS,
  PLUGIN_ID,
  SETTINGS_VERSION,
} from './constants.js'
import { ImageToolsError, errorInfo } from './errors.js'
import {
  normalizedSettings,
  objectOf,
  resolveOptions,
  selectRoutes,
  validateSettings,
} from './profiles.js'

export const name = PLUGIN_ID
export const inject = ['tools', 'credentials']

const MUTABLE_FIELDS = new Set(['version', 'profiles'])
const FAILOVER_CODES = new Set(['network', 'timeout', 'rate_limit', 'upstream', 'authentication', 'credential_missing'])

export async function resolveKey(ctx, profile) {
  const ref = String(profile.credentialRef ?? '')
  if (!CREDENTIAL_REF_PATTERN.test(ref)) throw new ImageToolsError('invalid_config', `档案 ${profile.id} 的 credential ref 不合法`)
  const credential = await ctx.credentials.resolve(ref)
  if (!credential) throw new ImageToolsError('credential_missing', `档案 ${profile.name} 尚未配置 API Key`)
  return credential.value
}

async function saveConversationImage(ctx, data, filename) {
  const attachments = ctx.get('attachments')
  if (attachments === undefined) return undefined
  const info = inspectImage(data)
  const limit = attachments.imageLimits?.maxImageBytes
  if (Number.isFinite(limit) && data.length > limit) {
    ctx.logger?.warn?.(`image-tools: ${filename} 超过会话附件上限，已保留本地资源`)
    return undefined
  }
  try {
    const ref = await attachments.saveImage({ data: new Uint8Array(data), mediaType: info.mediaType, name: filename })
    return {
      attachmentId: String(ref.attachmentId),
      mediaType: ref.mediaType,
      bytes: ref.bytes,
      width: ref.width,
      height: ref.height,
      ...(ref.name === undefined ? {} : { name: ref.name }),
    }
  } catch (error) {
    ctx.logger?.warn?.(`image-tools: 保存会话图片附件失败，已保留本地资源：${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

function markerOf(items) {
  const payload = items
    .filter(item => item.attachment !== undefined)
    .map(item => ({ ...item.attachment, assetId: item.assetId, filename: item.filename }))
  return payload.length === 0 ? '' : `<!-- image-tools-assets-base64:${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')} -->`
}

function jsonClone(value) {
  if (value === undefined) return undefined
  try { return JSON.parse(JSON.stringify(value)) } catch { return undefined }
}

export function canFailover(error) {
  return error instanceof ImageToolsError && FAILOVER_CODES.has(error.code)
}

function errorWithAttempts(error, attemptedProfiles) {
  const info = errorInfo(error)
  const attempted = attemptedProfiles.join(', ')
  const wrapped = new ImageToolsError(info.code, `${info.message}（已尝试服务：${attempted}）`, {
    cause: error,
    status: info.status,
    retryable: info.retryable,
    ambiguous: info.ambiguous,
  })
  wrapped.attemptedProfiles = [...attemptedProfiles]
  return wrapped
}

async function executeRouteBatch(ctx, route, mode, args, exec, deps, cwd, started, attemptedProfiles) {
  const { profile, model, capabilities } = route
  const options = resolveOptions(profile, model, capabilities, args, mode)
  let references = []
  let mask
  if (mode === 'edit') {
    references = readImageSources(args.refs, cwd, {
      maxImages: capabilities.maxReferences,
      maxBytes: capabilities.maxInputBytes,
      maxTotalBytes: capabilities.maxTotalInputBytes,
    })
    if (args.mask !== undefined && args.mask !== '') {
      if (capabilities.mask !== true) throw new ImageToolsError('capability_mismatch', '当前模型不支持蒙版编辑')
      mask = readImageSource(args.mask, cwd, { maxBytes: capabilities.maxInputBytes })
      validateMask(mask, references[0])
    }
  }

  const adapter = adapterFor(profile.protocol)
  const apiKey = await resolveKey(ctx, profile)
  const items = []
  let failure
  for (let index = 1; index <= options.count; index += 1) {
    const itemStarted = Date.now()
    try {
      const outcome = await adapter[mode](profile, model, {
        prompt: args.prompt,
        options,
        references,
        mask,
      }, apiKey, { fetchFn: deps.fetchFn, signal: exec?.signal })
      if (!Array.isArray(outcome.images) || outcome.images.length !== 1) {
        throw new ImageToolsError('invalid_response', `单次请求应返回 1 张图片，实际为 ${outcome.images?.length ?? 0} 张`)
      }
      const generated = outcome.images[0]
      const elapsedMs = Date.now() - itemStarted
      const asset = saveAsset(generated.data, cwd, {
        createdAt: new Date().toISOString(),
        prompt: args.prompt,
        profileId: profile.id,
        protocol: profile.protocol,
        model: model.id,
        mode,
        options: {
          size: options.size,
          aspectRatio: options.aspectRatio,
          resolution: options.resolution,
          quality: options.quality,
          outputFormat: options.outputFormat,
          compression: options.compression,
          background: options.background,
        },
        elapsedMs,
        ...(generated.revisedPrompt ? { revisedPrompt: generated.revisedPrompt } : {}),
        ...(outcome.providerRequestId ? { providerRequestId: outcome.providerRequestId } : {}),
        ...(jsonClone(outcome.usage) === undefined ? {} : { usage: jsonClone(outcome.usage) }),
      })
      const attachment = await saveConversationImage(ctx, generated.data, asset.filename)
      items.push({
        index,
        assetId: asset.assetId,
        filename: asset.filename,
        relativePath: asset.relativePath,
        mediaType: asset.mediaType,
        bytes: asset.bytes,
        width: asset.width,
        height: asset.height,
        elapsedMs,
        ...(generated.revisedPrompt ? { revisedPrompt: generated.revisedPrompt } : {}),
        ...(attachment === undefined ? {} : { attachment }),
      })
    } catch (error) {
      if (items.length === 0) throw error
      failure = { index, ...errorInfo(error) }
      break
    }
  }
  return {
    status: failure === undefined ? 'completed' : 'partial',
    mode,
    profile: profile.id,
    protocol: profile.protocol,
    model: model.id,
    attemptedProfiles: [...attemptedProfiles],
    requestedCount: options.count,
    completedCount: items.length,
    elapsedMs: Date.now() - started,
    items,
    ...(failure === undefined ? {} : { failure }),
  }
}

async function executeImageTask(ctx, current, mode, args, exec, deps = {}) {
  if (typeof args.prompt !== 'string' || args.prompt.trim() === '') throw new ImageToolsError('invalid_input', 'prompt 不能为空')
  const routes = selectRoutes(current(), args)
  const cwd = sessionCwdOf(exec)
  const started = Date.now()
  const attemptedProfiles = []
  for (const route of routes) {
    attemptedProfiles.push(route.profile.id)
    try {
      return await executeRouteBatch(ctx, route, mode, args, exec, deps, cwd, started, attemptedProfiles)
    } catch (error) {
      const hasAnother = attemptedProfiles.length < routes.length
      if (!hasAnother || !canFailover(error)) throw errorWithAttempts(error, attemptedProfiles)
    }
  }
  throw new ImageToolsError('no_profiles_configured', '尚未配置图片服务')
}

function respondJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(payload))
}

function readJsonBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = []
    let total = 0
    req.on('data', chunk => {
      total += chunk.length
      if (total > 1024 * 1024) {
        reject(new ImageToolsError('bad_request', '请求体超过 1MB 上限'))
        req.destroy()
      } else chunks.push(chunk)
    })
    req.on('end', () => {
      try { resolveBody(chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
      catch { reject(new ImageToolsError('bad_request', '请求体不是合法 JSON')) }
    })
    req.on('error', reject)
  })
}

function safeSettingsValue(value) {
  const settings = normalizedSettings(value)
  const secretFields = new Set(['apikey', 'api_key', 'key', 'secret', 'token', 'authorization', 'cookie'])
  return JSON.parse(JSON.stringify(settings, (key, item) => secretFields.has(String(key).toLowerCase()) ? undefined : item))
}

function currentDescriptor(ctx, current) {
  const settings = ctx.get('settings')
  const descriptor = (settings?.describe?.({ redactSecrets: true }) ?? []).find(item => String(item?.ns) === PLUGIN_ID)
  return {
    value: safeSettingsValue(descriptor?.value ?? current()),
    revision: descriptor?.revision ?? 0,
    writable: settings?.writable ?? true,
  }
}

function validateMutationBody(body) {
  if (!Number.isInteger(body?.expectedRevision) || body.expectedRevision < 0) throw new ImageToolsError('bad_request', 'expectedRevision 必须是非负整数')
  if (!Array.isArray(body?.ops) || body.ops.length < 1 || body.ops.length > 2) throw new ImageToolsError('bad_request', 'ops 必须包含 1~2 项')
  const fields = new Set()
  for (const operation of body.ops) {
    if (!['set', 'unset'].includes(operation?.op)) throw new ImageToolsError('bad_request', 'op 只允许 set 或 unset')
    if (!Array.isArray(operation.path) || operation.path.length !== 1 || !MUTABLE_FIELDS.has(operation.path[0])) throw new ImageToolsError('bad_request', '设置字段不允许修改')
    const field = operation.path[0]
    if (fields.has(field)) throw new ImageToolsError('bad_request', `字段 ${field} 重复修改`)
    fields.add(field)
    if (operation.op === 'unset' && field === 'profiles') throw new ImageToolsError('bad_request', 'profiles 不能 unset，请设为空数组')
  }
}

function attachmentRefFromUrl(url) {
  const attachmentId = url.searchParams.get('id') ?? ''
  const mediaType = url.searchParams.get('mediaType') ?? ''
  const bytes = Number(url.searchParams.get('bytes'))
  const width = Number(url.searchParams.get('width'))
  const height = Number(url.searchParams.get('height'))
  if (!/^sha256:[a-f0-9]{64}$/.test(attachmentId)) throw new ImageToolsError('bad_request', '附件 id 不合法')
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(mediaType)) throw new ImageToolsError('bad_request', '附件类型不合法')
  if (![bytes, width, height].every(value => Number.isInteger(value) && value > 0)) throw new ImageToolsError('bad_request', '附件元数据不合法')
  return { attachmentId, mediaType, bytes, width, height }
}

function statusFor(error) {
  if (error instanceof ImageToolsError) {
    if (error.code === 'authentication') return 401
    if (error.code === 'rate_limit') return 429
    if (['bad_request', 'invalid_config', 'invalid_input', 'profile_not_found', 'no_profiles_configured', 'credential_missing'].includes(error.code)) return 400
    if (Number.isInteger(error.status) && error.status >= 400 && error.status < 600) return error.status
  }
  return 500
}

export async function handleImageToolsHttp(ctx, current, req, res, deps = {}) {
  const url = new URL(req.url ?? '/', 'http://dsh-image-tools.local')
  try {
    if (req.method === 'GET' && url.pathname === '/image-tools/attachment') {
      const ref = attachmentRefFromUrl(url)
      const attachments = ctx.get('attachments')
      if (attachments === undefined) throw new ImageToolsError('unavailable', '附件服务不可用')
      const stored = await attachments.readImage(ref)
      const data = Buffer.from(stored.data)
      res.writeHead(200, {
        'content-type': ref.mediaType,
        'content-length': String(data.length),
        'cache-control': 'private, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
      })
      res.end(data)
      return
    }
    if (req.method === 'GET' && url.pathname === '/image-tools/state') {
      respondJson(res, 200, { ok: true, value: currentDescriptor(ctx, current) })
      return
    }
    if (req.method === 'POST' && url.pathname === '/image-tools/mutate') {
      const body = await readJsonBody(req)
      validateMutationBody(body)
      const settings = ctx.get('settings')
      if (settings === undefined) throw new ImageToolsError('unavailable', 'settings 服务不可用')
      try { await settings.mutate(PLUGIN_ID, body.ops, body.expectedRevision) }
      catch (error) {
        if (error?.code === 'SETTINGS_CONFLICT') {
          respondJson(res, 200, { ok: false, error: { code: 'settings_conflict', message: error.message ?? '配置已被其他页面修改' } })
          return
        }
        throw error
      }
      respondJson(res, 200, { ok: true, value: currentDescriptor(ctx, current) })
      return
    }
    if (req.method === 'POST' && url.pathname === '/image-tools/profiles/test') {
      const body = await readJsonBody(req)
      const settings = normalizedSettings(current())
      const route = selectRoutes(settings, { profile: body.profileId })[0]
      const apiKey = await resolveKey(ctx, route.profile)
      const adapter = adapterFor(route.profile.protocol)
      const value = await adapter.testConnection(route.profile, route.model, apiKey, { fetchFn: deps.fetchFn })
      respondJson(res, 200, { ok: true, value })
      return
    }
    respondJson(res, 404, { ok: false, error: { code: 'not_found', message: url.pathname } })
  } catch (error) {
    const info = errorInfo(error)
    respondJson(res, statusFor(error), { ok: false, error: info })
  }
}

const attachmentSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    attachmentId: { type: 'string' },
    mediaType: { type: 'string' },
    bytes: { type: 'integer' },
    width: { type: 'integer' },
    height: { type: 'integer' },
    name: { type: 'string' },
  },
}

const outputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['completed', 'partial'] },
    mode: { type: 'string', enum: ['generate', 'edit'] },
    profile: { type: 'string' },
    protocol: { type: 'string' },
    model: { type: 'string' },
    attemptedProfiles: { type: 'array', items: { type: 'string' } },
    requestedCount: { type: 'integer' },
    completedCount: { type: 'integer' },
    elapsedMs: { type: 'integer' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          index: { type: 'integer' },
          assetId: { type: 'string' },
          filename: { type: 'string' },
          relativePath: { type: 'string' },
          mediaType: { type: 'string' },
          bytes: { type: 'integer' },
          width: { type: 'integer' },
          height: { type: 'integer' },
          elapsedMs: { type: 'integer' },
          revisedPrompt: { type: 'string' },
          attachment: attachmentSchema,
        },
      },
    },
    failure: {
      type: 'object',
      additionalProperties: false,
      properties: {
        index: { type: 'integer' },
        code: { type: 'string' },
        message: { type: 'string' },
        retryable: { type: 'boolean' },
        ambiguous: { type: 'boolean' },
        status: { type: 'integer' },
      },
    },
  },
}

function renderOutcome(_args, value) {
  const assets = value.items.map(item => item.assetId).join(', ')
  const summary = value.status === 'partial'
    ? `部分完成：${value.completedCount}/${value.requestedCount}；第 ${value.failure.index} 项失败（${value.failure.code}：${value.failure.message}）`
    : `完成：${value.completedCount}/${value.requestedCount}`
  return [{
    type: 'text',
    text: `${value.mode === 'edit' ? '图片编辑' : '图片生成'}${summary}\n路由：${value.profile} / ${value.model}\n已尝试服务：${value.attemptedProfiles.join(', ')}\n可继续编辑的资源引用：${assets}\n图片已保存到 outputs/images。${markerOf(value.items)}`,
  }]
}

const commonParameters = {
  prompt: { type: 'string', required: true, description: '图片生成或编辑提示词' },
  profile: { type: 'string', description: '可选服务档案 ID；省略时按设置顺序尝试，指定后只调用该服务' },
  count: { type: 'number', description: '生成数量 1~8，默认 1；始终顺序执行' },
  size: { type: 'string', description: '尺寸或方向：auto、square、portrait、landscape、OpenAI WIDTHxHEIGHT，或 Gemini 分辨率档位。已提供 aspect_ratio 时请省略 size' },
  aspect_ratio: { type: 'string', description: '首选的画面宽高比：auto 或模型支持的 W:H，例如 1:1、3:4、16:9。使用本参数时不要再传 size' },
  resolution: { type: 'string', description: 'Gemini 分辨率：auto、0.5K、1K、2K、4K' },
  quality: { type: 'string', description: '模型支持的质量档位，例如 auto、low、medium、high' },
  output_format: { type: 'string', description: '输出格式：png、jpeg 或 webp' },
  compression: { type: 'number', description: 'JPEG/WebP 压缩率 0~100' },
  background: { type: 'string', description: '模型支持的背景模式，例如 auto、opaque、transparent' },
}

export async function apply(ctx, config = {}, deps = {}) {
  const Schema = deps.Schema ?? (await import('@deepseek-ai/schemastery')).default
  const { defineTool } = deps.defineTool ? { defineTool: deps.defineTool } : await import('@deepseek-ai/dsh-tools')
  const { installSettingsSection } = deps.installSettingsSection
    ? { installSettingsSection: deps.installSettingsSection }
    : await import('@deepseek-ai/dsh-settings')

  const settingsSchema = Schema.object({
    version: Schema.number().default(SETTINGS_VERSION),
    profiles: Schema.array(Schema.any()).default([]),
  })
  let current = () => ({ version: SETTINGS_VERSION, profiles: [], ...objectOf(config) })
  installSettingsSection(ctx, PLUGIN_ID, settingsSchema, config, {
    setSource: source => { current = source },
    onChange: () => {},
    validate: validateSettings,
  })

  ctx.tools.register(defineTool({
    name: 'image-generate',
    description: '使用有序图片服务生成图片。画面比例优先使用 aspect_ratio，不要同时传 size。省略 profile 时仅对连接类错误按顺序故障转移；批量不会跨服务混合。结果含可供后续 image-edit 使用的 assetId。',
    parameters: commonParameters,
    output: { schema: outputSchema, render: renderOutcome },
    execute: (args, exec) => executeImageTask(ctx, current, 'generate', args, exec, deps),
  }))

  ctx.tools.register(defineTool({
    name: 'image-edit',
    description: '使用本地参考图或先前结果的 assetId 编辑图片。画面比例优先使用 aspect_ratio，不要同时传 size。refs 只接受当前会话工作目录内的路径或 asset:image-*；mask 仅在模型支持时可用。',
    parameters: {
      ...commonParameters,
      refs: { type: 'array', items: { type: 'string' }, required: true, description: '一个或多个本地路径/assetId' },
      mask: { type: 'string', description: '可选蒙版路径或 assetId；必须为与第一张参考图同尺寸且带 alpha 的 PNG' },
    },
    output: { schema: outputSchema, render: renderOutcome },
    execute: (args, exec) => executeImageTask(ctx, current, 'edit', args, exec, deps),
  }))

  ctx.inject(['webServer'], (httpCtx) => {
    httpCtx.effect(() => httpCtx.webServer.register({
      kind: 'prefix',
      path: '/image-tools',
      handler: (req, res) => handleImageToolsHttp(ctx, current, req, res, deps),
    }))
  })
}

export const __test = Object.freeze({
  attachmentRefFromUrl,
  canFailover,
  executeImageTask,
  markerOf,
  safeSettingsValue,
  saveConversationImage,
  validateMutationBody,
})

export default { name, inject, apply }
