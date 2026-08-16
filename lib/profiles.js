import {
  CREDENTIAL_REF_PATTERN,
  DEFAULT_TIMEOUT_SECONDS,
  MAX_BATCH_COUNT,
  OUTPUT_FORMATS,
  PROFILE_ID_PATTERN,
  PROFILE_PRESETS,
  SETTINGS_VERSION,
} from './constants.js'
import { ImageToolsError } from './errors.js'

export function objectOf(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function validateHttpUrl(value, label) {
  const text = String(value ?? '').trim()
  let parsed
  try { parsed = new URL(text) } catch { throw new ImageToolsError('invalid_config', `${label}必须是合法的 http(s) URL`) }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new ImageToolsError('invalid_config', `${label}必须是 http(s) URL`)
  return text
}

export function defaultCredentialRef(profileId) {
  return `DSH_IMAGE_TOOLS_${String(profileId).toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`
}

export function createProfileFromPreset(presetId, profileId) {
  const preset = PROFILE_PRESETS[presetId]
  if (!preset) throw new ImageToolsError('invalid_config', `未知预设 ${presetId}`)
  if (!PROFILE_ID_PATTERN.test(profileId)) throw new ImageToolsError('invalid_config', '档案 ID 格式不合法')
  return {
    id: profileId,
    name: preset.name,
    protocol: preset.protocol,
    baseURL: preset.baseURL,
    credentialRef: defaultCredentialRef(profileId),
    model: preset.model,
  }
}

function legacyModelOf(profile) {
  const explicit = String(profile.model ?? '').trim()
  if (explicit) return explicit
  const defaultModel = String(profile.defaultModel ?? '').trim()
  if (defaultModel) return defaultModel
  const models = Array.isArray(profile.models) ? profile.models : []
  const enabled = models.find(item => item?.enabled !== false && String(item?.id ?? '').trim() !== '')
  const first = enabled ?? models.find(item => String(item?.id ?? '').trim() !== '')
  return String(first?.id ?? '').trim()
}

function normalizeProfile(value) {
  const profile = objectOf(value)
  const id = String(profile.id ?? '').trim()
  return {
    id,
    name: String(profile.name ?? '').trim(),
    protocol: String(profile.protocol ?? '').trim(),
    baseURL: String(profile.baseURL ?? '').trim(),
    credentialRef: String(profile.credentialRef ?? defaultCredentialRef(id)).trim(),
    model: legacyModelOf(profile),
  }
}

function validateNormalizedSettings(settings) {
  if (settings.version !== SETTINGS_VERSION) throw new ImageToolsError('invalid_config', '不支持的设置版本')
  if (!Array.isArray(settings.profiles)) throw new ImageToolsError('invalid_config', 'profiles 必须是数组')
  if (settings.profiles.length > 32) throw new ImageToolsError('invalid_config', '图片服务最多 32 个')
  const ids = new Set()
  for (const profile of settings.profiles) {
    if (!PROFILE_ID_PATTERN.test(profile.id)) throw new ImageToolsError('invalid_config', `档案 ID 不合法：${profile.id}`)
    if (ids.has(profile.id)) throw new ImageToolsError('invalid_config', `档案 ID 重复：${profile.id}`)
    ids.add(profile.id)
    if (profile.name === '' || profile.name.length > 80) throw new ImageToolsError('invalid_config', `档案 ${profile.id} 名称不合法`)
    if (!['openai-images', 'gemini-interactions'].includes(profile.protocol)) throw new ImageToolsError('invalid_config', `档案 ${profile.id} 协议不支持`)
    validateHttpUrl(profile.baseURL, `档案 ${profile.id} 接口地址`)
    if (!CREDENTIAL_REF_PATTERN.test(profile.credentialRef)) throw new ImageToolsError('invalid_config', `档案 ${profile.id} credential ref 不合法`)
    if (profile.model === '' || profile.model.length > 256) throw new ImageToolsError('invalid_config', `档案 ${profile.id} 模型名不合法`)
  }
}

export function normalizedSettings(value) {
  const source = objectOf(value)
  const sourceVersion = source.version ?? SETTINGS_VERSION
  if (![1, SETTINGS_VERSION].includes(sourceVersion)) throw new ImageToolsError('invalid_config', '不支持的设置版本')
  if (source.profiles !== undefined && !Array.isArray(source.profiles)) throw new ImageToolsError('invalid_config', 'profiles 必须是数组')
  const settings = {
    version: SETTINGS_VERSION,
    profiles: (source.profiles ?? []).map(normalizeProfile),
  }
  validateNormalizedSettings(settings)
  return settings
}

export function validateSettings(value) {
  normalizedSettings(value)
  return true
}

const OPENAI_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9']
const GEMINI_RATIOS = [...OPENAI_RATIOS]

export function baseCapabilities(protocol, modelId) {
  if (protocol === 'gemini-interactions') {
    return {
      generate: true,
      edit: true,
      mask: false,
      maxReferences: String(modelId).includes('2.5-flash') ? 3 : 14,
      maxInputBytes: 20 * 1024 * 1024,
      maxTotalInputBytes: 20 * 1024 * 1024,
      dimensions: false,
      aspectRatios: GEMINI_RATIOS,
      resolutions: String(modelId).includes('3.1-flash-image') ? ['0.5K', '1K', '2K', '4K'] : ['1K', '2K', '4K'],
      qualities: [],
      outputFormats: ['png', 'jpeg'],
      backgrounds: [],
      compression: false,
    }
  }
  const isGptImage2 = modelId === 'gpt-image-2'
  return {
    generate: true,
    edit: true,
    mask: isGptImage2,
    maxReferences: 8,
    maxInputBytes: 50 * 1024 * 1024,
    maxTotalInputBytes: 100 * 1024 * 1024,
    dimensions: true,
    customDimensions: isGptImage2,
    aspectRatios: OPENAI_RATIOS,
    resolutions: [],
    qualities: ['auto', 'low', 'medium', 'high'],
    outputFormats: OUTPUT_FORMATS,
    backgrounds: isGptImage2 ? ['auto', 'opaque'] : ['auto'],
    compression: true,
  }
}

export function capabilitiesOf(profile, model) {
  return baseCapabilities(profile.protocol, model.id)
}

export function selectRoutes(settingsValue, args = {}) {
  if (Object.hasOwn(args, 'model')) throw new ImageToolsError('invalid_input', 'model 参数已移除；请在图片工具设置中配置模型')
  const settings = normalizedSettings(settingsValue)
  if (settings.profiles.length === 0) throw new ImageToolsError('no_profiles_configured', '尚未配置图片服务')
  const requestedId = String(args.profile ?? '').trim()
  let candidates = settings.profiles
  if (requestedId) {
    const selected = settings.profiles.find(item => item.id === requestedId)
    if (!selected) throw new ImageToolsError('profile_not_found', `图片服务 ${requestedId} 不存在`)
    candidates = [selected]
  }
  return candidates.map(configured => {
    const profile = { ...configured, timeoutSeconds: DEFAULT_TIMEOUT_SECONDS }
    const model = { id: profile.model }
    return { profile, model, capabilities: capabilitiesOf(profile, model) }
  })
}

function parseRatio(text) {
  const match = /^(\d+):(\d+)$/.exec(String(text ?? ''))
  if (!match || Number(match[1]) === 0 || Number(match[2]) === 0) return undefined
  return Number(match[1]) / Number(match[2])
}

function validateDimensions(text) {
  const match = /^(\d+)x(\d+)$/.exec(text)
  if (!match) return undefined
  const width = Number(match[1])
  const height = Number(match[2])
  const pixels = width * height
  const ratio = Math.max(width, height) / Math.min(width, height)
  if (width % 16 || height % 16 || Math.max(width, height) > 3840 || pixels < 655_360 || pixels > 8_294_400 || ratio > 3) {
    throw new ImageToolsError('capability_mismatch', `尺寸 ${text} 不满足 16 倍数、边长、像素或宽高比约束`)
  }
  return { width, height }
}

function dimensionsForRatio(ratioText) {
  const ratio = parseRatio(ratioText)
  if (!ratio) throw new ImageToolsError('invalid_input', `宽高比 ${ratioText} 不合法`)
  const long = 1536
  const width = ratio >= 1 ? long : Math.round((long * ratio) / 16) * 16
  const height = ratio >= 1 ? Math.round((long / ratio) / 16) * 16 : long
  validateDimensions(`${width}x${height}`)
  return `${width}x${height}`
}

function supplied(args, key) {
  return Object.hasOwn(args, key) && args[key] !== undefined && args[key] !== null && args[key] !== ''
}

function aliasMatchesRatio(alias, ratioText) {
  const ratio = parseRatio(ratioText)
  if (ratio === undefined) throw new ImageToolsError('invalid_input', `宽高比 ${ratioText} 不合法`)
  if (alias === 'square') return ratio === 1
  if (alias === 'portrait') return ratio < 1
  if (alias === 'landscape') return ratio > 1
  return false
}

export function resolveOptions(profile, model, capabilities, args, mode) {
  const values = {}
  for (const key of ['size', 'aspect_ratio', 'resolution', 'quality', 'output_format', 'compression', 'background']) {
    if (supplied(args, key)) values[key] = args[key]
  }
  const count = args.count ?? 1
  if (!Number.isInteger(count) || count < 1 || count > MAX_BATCH_COUNT) throw new ImageToolsError('invalid_input', `count 必须是 1~${MAX_BATCH_COUNT} 的整数`)
  if (mode === 'generate' && capabilities.generate !== true) throw new ImageToolsError('capability_mismatch', '当前模型不支持文生图')
  if (mode === 'edit' && capabilities.edit !== true) throw new ImageToolsError('capability_mismatch', '当前模型不支持图生图')

  let size = String(values.size ?? 'auto')
  let aspectRatio = String(values.aspect_ratio ?? 'auto')
  let resolution = String(values.resolution ?? 'auto').toUpperCase()
  const aliases = { square: '1:1', portrait: '2:3', landscape: '3:2' }
  if (aliases[size]) {
    if (aspectRatio === 'auto') aspectRatio = aliases[size]
    else if (!aliasMatchesRatio(size, aspectRatio)) throw new ImageToolsError('invalid_input', 'size 与 aspect_ratio 方向冲突；指定比例时请省略 size')
    size = 'auto'
  }
  if (/^(?:0\.5|1|2|4)k$/i.test(size)) {
    if (resolution !== 'AUTO' && resolution !== size.toUpperCase()) throw new ImageToolsError('invalid_input', 'size 与 resolution 冲突')
    resolution = size.toUpperCase()
    size = 'auto'
  }

  if (profile.protocol === 'openai-images') {
    if (resolution !== 'AUTO') throw new ImageToolsError('capability_mismatch', 'OpenAI Images 档案不接受 resolution 档位')
    const exact = size === 'auto' ? undefined : validateDimensions(size)
    if (!exact && size !== 'auto') throw new ImageToolsError('invalid_input', 'OpenAI size 必须是 auto、方向别名或 WIDTHxHEIGHT')
    if (exact && capabilities.dimensions !== true) throw new ImageToolsError('capability_mismatch', '当前模型不支持精确尺寸')
    if (exact && capabilities.customDimensions !== true && !['1024x1024', '1024x1536', '1536x1024'].includes(size)) {
      throw new ImageToolsError('capability_mismatch', '当前模型只支持 1024x1024、1024x1536 或 1536x1024')
    }
    if (aspectRatio !== 'auto') {
      if (!capabilities.aspectRatios.includes(aspectRatio)) throw new ImageToolsError('capability_mismatch', `当前模型不支持宽高比 ${aspectRatio}`)
      if (exact) {
        const requested = parseRatio(aspectRatio)
        if (Math.abs(exact.width / exact.height - requested) > 0.02) throw new ImageToolsError('invalid_input', 'size 与 aspect_ratio 冲突')
      } else {
        size = dimensionsForRatio(aspectRatio)
      }
    }
  } else {
    if (size !== 'auto') throw new ImageToolsError('capability_mismatch', 'Gemini 使用 aspect_ratio 与 resolution，不接受精确 size')
    if (aspectRatio !== 'auto' && !capabilities.aspectRatios.includes(aspectRatio)) throw new ImageToolsError('capability_mismatch', `当前模型不支持宽高比 ${aspectRatio}`)
    if (resolution !== 'AUTO' && !capabilities.resolutions.includes(resolution)) throw new ImageToolsError('capability_mismatch', `当前模型不支持分辨率 ${resolution}`)
  }

  const quality = values.quality === undefined ? undefined : String(values.quality)
  if (quality !== undefined && !capabilities.qualities.includes(quality)) throw new ImageToolsError('capability_mismatch', `当前模型不支持 quality=${quality}`)
  const outputFormat = String(values.output_format ?? 'png').toLowerCase()
  if (!capabilities.outputFormats.includes(outputFormat)) throw new ImageToolsError('capability_mismatch', `当前模型不支持输出 ${outputFormat}`)
  const background = values.background === undefined ? undefined : String(values.background)
  if (background !== undefined && !capabilities.backgrounds.includes(background)) throw new ImageToolsError('capability_mismatch', `当前模型不支持 background=${background}`)
  const compression = values.compression === undefined ? undefined : Number(values.compression)
  if (compression !== undefined) {
    if (capabilities.compression !== true) throw new ImageToolsError('capability_mismatch', '当前模型不支持输出压缩率')
    if (!Number.isInteger(compression) || compression < 0 || compression > 100) throw new ImageToolsError('invalid_input', 'compression 必须是 0~100 的整数')
    if (!['jpeg', 'webp'].includes(outputFormat)) throw new ImageToolsError('invalid_input', 'compression 只适用于 JPEG 或 WebP')
  }
  return { count, size, aspectRatio, resolution, quality, outputFormat, compression, background }
}
