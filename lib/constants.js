export const PLUGIN_ID = 'image-tools'
export const SETTINGS_VERSION = 2
export const OUTPUT_DIR = 'outputs/images'
export const MAX_BATCH_COUNT = 8
export const MAX_JSON_BYTES = 64 * 1024 * 1024
export const MAX_ERROR_BYTES = 64 * 1024
export const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024
export const DEFAULT_TIMEOUT_SECONDS = 180
export const MIN_TIMEOUT_SECONDS = 1
export const MAX_TIMEOUT_SECONDS = 3600
export const INPUT_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp']
export const OUTPUT_FORMATS = ['png', 'jpeg', 'webp']
export const CREDENTIAL_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
export const PROFILE_ID_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/
export const ASSET_ID_PATTERN = /^asset:(image-\d{8}-\d{6}-[a-f0-9]{8}(?:-\d+)?)$/

export const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'api-key',
  'x-api-key',
  'x-goog-api-key',
])

export const PROFILE_PRESETS = Object.freeze({
  'openai-official': {
    protocol: 'openai-images',
    name: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    model: 'gpt-image-2',
  },
  'openai-compatible': {
    protocol: 'openai-images',
    name: 'OpenAI Compatible',
    baseURL: '',
    model: 'gpt-image-2',
  },
  'google-gemini': {
    protocol: 'gemini-interactions',
    name: 'Google Gemini',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-3.1-flash-image',
  },
})
