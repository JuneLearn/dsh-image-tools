import { ImageToolsError } from '../errors.js'
import { geminiInteractionsAdapter } from './gemini-interactions.js'
import { openAIImagesAdapter } from './openai-images.js'

const adapters = new Map([
  [openAIImagesAdapter.protocol, openAIImagesAdapter],
  [geminiInteractionsAdapter.protocol, geminiInteractionsAdapter],
])

export function adapterFor(protocol) {
  const adapter = adapters.get(protocol)
  if (!adapter) throw new ImageToolsError('invalid_config', `不支持的图片协议 ${protocol}`)
  return adapter
}

export const adapterProtocols = Object.freeze([...adapters.keys()])
