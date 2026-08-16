import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { ASSET_ID_PATTERN, INPUT_MEDIA_TYPES, OUTPUT_DIR } from './constants.js'
import { ImageToolsError } from './errors.js'

function pngInfo(bytes) {
  if (bytes.length < 26) throw new ImageToolsError('invalid_image', 'PNG 文件头不完整')
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  const colorType = bytes[25]
  return { mediaType: 'image/png', extension: '.png', width, height, hasAlpha: colorType === 4 || colorType === 6 }
}

function jpegInfo(bytes) {
  let offset = 2
  const sof = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf])
  while (offset + 8 < bytes.length) {
    if (bytes[offset] !== 0xff) { offset += 1; continue }
    const marker = bytes[offset + 1]
    if (marker === 0xd8 || marker === 0xd9) { offset += 2; continue }
    const length = bytes.readUInt16BE(offset + 2)
    if (length < 2 || offset + 2 + length > bytes.length) break
    if (sof.has(marker)) {
      const height = bytes.readUInt16BE(offset + 5)
      const width = bytes.readUInt16BE(offset + 7)
      return { mediaType: 'image/jpeg', extension: '.jpg', width, height, hasAlpha: false }
    }
    offset += 2 + length
  }
  throw new ImageToolsError('invalid_image', '无法读取 JPEG 尺寸')
}

function webpInfo(bytes) {
  if (bytes.length < 30) throw new ImageToolsError('invalid_image', 'WebP 文件头不完整')
  const kind = bytes.toString('ascii', 12, 16)
  if (kind === 'VP8X') {
    const width = 1 + bytes.readUIntLE(24, 3)
    const height = 1 + bytes.readUIntLE(27, 3)
    return { mediaType: 'image/webp', extension: '.webp', width, height, hasAlpha: (bytes[20] & 0x10) !== 0 }
  }
  if (kind === 'VP8L' && bytes[20] === 0x2f) {
    const b0 = bytes[21]
    const b1 = bytes[22]
    const b2 = bytes[23]
    const b3 = bytes[24]
    const width = 1 + (b0 | ((b1 & 0x3f) << 8))
    const height = 1 + ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10))
    return { mediaType: 'image/webp', extension: '.webp', width, height, hasAlpha: true }
  }
  if (kind === 'VP8 ' && bytes.toString('hex', 23, 26) === '9d012a') {
    const width = bytes.readUInt16LE(26) & 0x3fff
    const height = bytes.readUInt16LE(28) & 0x3fff
    return { mediaType: 'image/webp', extension: '.webp', width, height, hasAlpha: false }
  }
  throw new ImageToolsError('invalid_image', '无法读取 WebP 尺寸')
}

export function inspectImage(value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value)
  let info
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) info = pngInfo(bytes)
  else if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) info = jpegInfo(bytes)
  else if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') info = webpInfo(bytes)
  else throw new ImageToolsError('invalid_image', '只支持 PNG、JPEG 或 WebP 图片')
  if (!Number.isInteger(info.width) || !Number.isInteger(info.height) || info.width <= 0 || info.height <= 0) {
    throw new ImageToolsError('invalid_image', '图片尺寸不合法')
  }
  return { ...info, bytes: bytes.length }
}

function isWithin(root, path) {
  const rel = relative(resolve(root), resolve(path))
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

export function sessionCwdOf(exec) {
  const cwd = exec?.agent?.session?.header?.cwd
  return typeof cwd === 'string' && cwd.trim() !== '' ? resolve(cwd) : process.cwd()
}

export function outputRootOf(cwd) {
  return resolve(cwd, OUTPUT_DIR)
}

function assetPathOf(assetId, cwd) {
  const match = ASSET_ID_PATTERN.exec(assetId)
  if (!match) throw new ImageToolsError('invalid_asset', 'assetId 格式不合法')
  const root = outputRootOf(cwd)
  for (const extension of ['.png', '.jpg', '.jpeg', '.webp']) {
    const candidate = resolve(root, `${match[1]}${extension}`)
    if (!isWithin(root, candidate)) throw new ImageToolsError('invalid_asset', 'assetId 越出输出目录')
    if (existsSync(candidate)) return candidate
  }
  throw new ImageToolsError('asset_not_found', `找不到资源 ${assetId}`)
}

export function readImageSource(source, cwd, options = {}) {
  const text = String(source ?? '').trim()
  if (text === '') throw new ImageToolsError('invalid_input', '参考图不能为空')
  if (/^https?:\/\//i.test(text)) throw new ImageToolsError('remote_reference_denied', '首版不接受远程 URL 参考图')
  const path = text.startsWith('asset:') ? assetPathOf(text, cwd) : resolve(cwd, text)
  if (!text.startsWith('asset:') && !isWithin(cwd, path)) {
    throw new ImageToolsError('path_outside_workspace', '参考图必须位于当前会话工作目录内')
  }
  let stat
  try { stat = statSync(path) } catch { throw new ImageToolsError('reference_not_found', `参考图不存在或不可读：${text}`) }
  if (!stat.isFile()) throw new ImageToolsError('reference_not_found', `参考图不是普通文件：${text}`)
  const maxBytes = options.maxBytes ?? 50 * 1024 * 1024
  if (stat.size > maxBytes) throw new ImageToolsError('input_too_large', `参考图超过 ${Math.ceil(maxBytes / 1024 / 1024)}MB 上限`)
  const data = readFileSync(path)
  const info = inspectImage(data)
  if (!INPUT_MEDIA_TYPES.includes(info.mediaType)) throw new ImageToolsError('invalid_image', '参考图格式不受支持')
  return { source: text, path, name: `${basename(path, extname(path))}${info.extension}`, data, ...info }
}

export function readImageSources(sources, cwd, options = {}) {
  if (!Array.isArray(sources) || sources.length === 0) throw new ImageToolsError('invalid_input', '图生图至少需要一张参考图')
  const maxImages = options.maxImages ?? 1
  if (sources.length > maxImages) throw new ImageToolsError('capability_mismatch', `当前模型最多接受 ${maxImages} 张参考图`)
  const images = sources.map(source => readImageSource(source, cwd, options))
  const total = images.reduce((sum, image) => sum + image.data.length, 0)
  const maxTotalBytes = options.maxTotalBytes ?? 100 * 1024 * 1024
  if (total > maxTotalBytes) throw new ImageToolsError('input_too_large', `参考图总大小超过 ${Math.ceil(maxTotalBytes / 1024 / 1024)}MB 上限`)
  return images
}

export function validateMask(mask, firstReference) {
  if (mask.mediaType !== 'image/png' || !mask.hasAlpha) {
    throw new ImageToolsError('invalid_mask', '蒙版必须是带 alpha 通道的 PNG')
  }
  if (mask.width !== firstReference.width || mask.height !== firstReference.height) {
    throw new ImageToolsError('invalid_mask', '蒙版尺寸必须与第一张参考图一致')
  }
}

function timestamp(date = new Date()) {
  const pad = value => String(value).padStart(2, '0')
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
}

export function saveAsset(value, cwd, metadata, options = {}) {
  const data = Buffer.isBuffer(value) ? value : Buffer.from(value)
  const info = inspectImage(data)
  const root = outputRootOf(cwd)
  mkdirSync(root, { recursive: true })
  const base = `image-${timestamp(options.now)}-${(options.randomHex ?? randomBytes(4).toString('hex')).toLowerCase()}`
  let stem = base
  let index = 1
  while (existsSync(resolve(root, `${stem}${info.extension}`)) || existsSync(resolve(root, `${stem}.json`))) {
    index += 1
    stem = `${base}-${index}`
  }
  const imagePath = resolve(root, `${stem}${info.extension}`)
  const metadataPath = resolve(root, `${stem}.json`)
  writeFileSync(imagePath, data, { flag: 'wx' })
  const assetId = `asset:${stem}`
  const record = {
    ...metadata,
    version: 1,
    assetId,
    file: basename(imagePath),
    mediaType: info.mediaType,
    bytes: data.length,
    width: info.width,
    height: info.height,
  }
  writeFileSync(metadataPath, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
  return {
    assetId,
    path: imagePath,
    relativePath: relative(cwd, imagePath).replaceAll('\\', '/'),
    filename: basename(imagePath),
    metadataPath,
    ...info,
  }
}
