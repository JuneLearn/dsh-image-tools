import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inspectImage, readImageSource, saveAsset, validateMask } from '../lib/assets.js'
import { ImageToolsError, errorInfo, sanitizeMessage } from '../lib/errors.js'
import {
  baseCapabilities,
  capabilitiesOf,
  createProfileFromPreset,
  normalizedSettings,
  resolveOptions,
  selectRoutes,
  validateSettings,
} from '../lib/profiles.js'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+3MxZ5wAAAABJRU5ErkJggg==', 'base64')

function settings(profile) {
  return { version: 2, profiles: [profile] }
}

test('profile presets, routing, and credential refs are stable', () => {
  const profile = createProfileFromPreset('openai-official', 'primary')
  const backup = createProfileFromPreset('google-gemini', 'backup')
  assert.equal(profile.credentialRef, 'DSH_IMAGE_TOOLS_PRIMARY_API_KEY')
  const value = { version: 2, profiles: [profile, backup] }
  assert.equal(validateSettings(value), true)
  const routes = selectRoutes(value, {})
  assert.deepEqual(routes.map(route => route.profile.id), ['primary', 'backup'])
  assert.equal(routes[0].model.id, 'gpt-image-2')
  assert.deepEqual(selectRoutes(value, { profile: 'backup' }).map(route => route.profile.id), ['backup'])
  assert.throws(() => selectRoutes(value, { model: 'other' }), /model 参数已移除/)
  assert.throws(() => selectRoutes({ version: 2, profiles: [] }, {}), error => error.code === 'no_profiles_configured')
})

test('version 1 settings migrate to the five-field profile shape', () => {
  const profile = createProfileFromPreset('openai-official', 'primary')
  const migrated = normalizedSettings({
    version: 1,
    defaultProfileId: profile.id,
    profiles: [{ ...profile, model: undefined, defaultModel: 'legacy-image', enabled: false, timeoutSeconds: 12, endpoints: { generate: 'https://unused.test' }, extraHeaders: { 'X-Test': 'value' } }],
  })
  assert.deepEqual(migrated, {
    version: 2,
    profiles: [{ id: 'primary', name: 'OpenAI', protocol: 'openai-images', baseURL: 'https://api.openai.com/v1', credentialRef: 'DSH_IMAGE_TOOLS_PRIMARY_API_KEY', model: 'legacy-image' }],
  })
})

test('settings reject invalid fields and duplicate ids', () => {
  const profile = createProfileFromPreset('openai-official', 'primary')
  assert.throws(() => validateSettings({ version: 2, profiles: [{ ...profile, baseURL: 'file:///tmp/image' }] }), /http\(s\)/)
  assert.throws(() => validateSettings({ version: 2, profiles: [{ ...profile, model: '' }] }), /模型名/)
  assert.throws(() => validateSettings({ version: 2, profiles: [profile, profile] }), /重复/)
})

test('OpenAI and Gemini options are capability driven', () => {
  const openai = createProfileFromPreset('openai-official', 'openai')
  const openaiModel = { id: openai.model }
  const openaiOptions = resolveOptions(openai, openaiModel, capabilitiesOf(openai, openaiModel), {
    count: 2, aspect_ratio: '16:9', quality: 'high', output_format: 'webp', compression: 80,
  }, 'generate')
  assert.equal(openaiOptions.size, '1536x864')
  assert.equal(openaiOptions.count, 2)
  assert.equal(openaiOptions.outputFormat, 'webp')

  const explicitPortraitRatio = resolveOptions(openai, openaiModel, capabilitiesOf(openai, openaiModel), {
    size: 'portrait', aspect_ratio: '3:4', quality: 'high',
  }, 'generate')
  assert.equal(explicitPortraitRatio.size, '1152x1536')
  assert.equal(explicitPortraitRatio.aspectRatio, '3:4')
  assert.throws(
    () => resolveOptions(openai, openaiModel, capabilitiesOf(openai, openaiModel), { size: 'portrait', aspect_ratio: '16:9' }, 'generate'),
    /方向冲突/,
  )

  const gemini = createProfileFromPreset('google-gemini', 'gemini')
  const geminiModel = { id: gemini.model }
  const geminiOptions = resolveOptions(gemini, geminiModel, baseCapabilities(gemini.protocol, geminiModel.id), {
    aspect_ratio: '21:9', resolution: '2k', output_format: 'jpeg',
  }, 'generate')
  assert.equal(geminiOptions.resolution, '2K')
  const geminiLandscape = resolveOptions(gemini, geminiModel, baseCapabilities(gemini.protocol, geminiModel.id), {
    size: 'landscape', aspect_ratio: '16:9',
  }, 'generate')
  assert.equal(geminiLandscape.size, 'auto')
  assert.equal(geminiLandscape.aspectRatio, '16:9')
  assert.throws(() => resolveOptions(gemini, geminiModel, baseCapabilities(gemini.protocol, geminiModel.id), { size: '1024x1024' }, 'generate'), /Gemini/)
  assert.throws(() => resolveOptions(openai, openaiModel, capabilitiesOf(openai, openaiModel), { background: 'transparent' }, 'generate'), /不支持/)
})

test('assets save with sidecars and resolve by asset id', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-image-tools-assets-'))
  const info = inspectImage(png)
  assert.deepEqual({ type: info.mediaType, width: info.width, height: info.height, alpha: info.hasAlpha }, { type: 'image/png', width: 1, height: 1, alpha: true })
  const asset = saveAsset(png, cwd, { prompt: 'test', profileId: 'primary' }, { randomHex: 'a1b2c3d4', now: new Date('2026-08-16T01:02:03Z') })
  assert.equal(asset.assetId, 'asset:image-20260816-010203-a1b2c3d4')
  const sidecar = JSON.parse(readFileSync(asset.metadataPath, 'utf8'))
  assert.equal(sidecar.prompt, 'test')
  assert.equal(sidecar.assetId, asset.assetId)
  assert.equal(readImageSource(asset.assetId, cwd).path, asset.path)
  assert.throws(() => readImageSource('../outside.png', cwd), /工作目录/)
  assert.throws(() => readImageSource('https://example.com/a.png', cwd), /远程 URL/)
})

test('mask requires PNG alpha and matching dimensions', () => {
  const source = { ...inspectImage(png), data: png }
  assert.doesNotThrow(() => validateMask(source, source))
  assert.throws(() => validateMask({ ...source, width: 2 }, source), /尺寸/)
  assert.throws(() => validateMask({ ...source, hasAlpha: false }, source), /alpha/)
})

test('errors redact keys and preserve stable metadata', () => {
  assert.equal(sanitizeMessage('Bearer secret-token'), 'Bearer [redacted]')
  assert.equal(sanitizeMessage('https://x.test?a=1&api_key=secret'), 'https://x.test?a=1&api_key=[redacted]')
  const info = errorInfo(new ImageToolsError('timeout', 'late', { retryable: true, ambiguous: true }))
  assert.deepEqual(info, { code: 'timeout', message: 'late', retryable: true, ambiguous: true })
})
