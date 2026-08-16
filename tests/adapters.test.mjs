import assert from 'node:assert/strict'
import test from 'node:test'
import { inspectImage } from '../lib/assets.js'
import { geminiInteractionsAdapter, buildGeminiPayload, decodeGeminiImages, geminiEndpoint } from '../lib/adapters/gemini-interactions.js'
import { openAIImagesAdapter, buildOpenAIGeneratePayload, decodeOpenAIImages, openaiEndpoint } from '../lib/adapters/openai-images.js'
import { createProfileFromPreset } from '../lib/profiles.js'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+3MxZ5wAAAABJRU5ErkJggg==', 'base64')

test('OpenAI endpoint and payload mapping', () => {
  const profile = createProfileFromPreset('openai-compatible', 'relay')
  profile.baseURL = 'https://relay.test/v1/images/generations'
  assert.equal(openaiEndpoint(profile, 'generate'), 'https://relay.test/v1/images/generations')
  assert.equal(openaiEndpoint(profile, 'edit'), 'https://relay.test/v1/images/edits')
  assert.deepEqual(buildOpenAIGeneratePayload('gpt-image-2', 'cat', {
    size: '1024x1024', quality: 'high', outputFormat: 'webp', compression: 75, background: 'opaque',
  }), { model: 'gpt-image-2', prompt: 'cat', n: 1, size: '1024x1024', quality: 'high', output_format: 'webp', output_compression: 75, background: 'opaque' })
})

test('OpenAI generation sends bearer auth and decodes base64', async () => {
  const profile = createProfileFromPreset('openai-official', 'openai')
  const model = { id: profile.model }
  let captured
  const fetchFn = async (url, init) => {
    captured = { url, init }
    return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64'), revised_prompt: 'revised' }], usage: { images: 1 } }), { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'req-1' } })
  }
  const result = await openAIImagesAdapter.generate(profile, model, {
    prompt: 'cat', options: { size: 'auto', outputFormat: 'png' },
  }, 'sk-test-secret', { fetchFn })
  assert.equal(captured.url, 'https://api.openai.com/v1/images/generations')
  assert.equal(captured.init.headers.Authorization, 'Bearer sk-test-secret')
  assert.equal(JSON.parse(captured.init.body).output_format, 'png')
  assert.equal(result.images[0].revisedPrompt, 'revised')
  assert.equal(inspectImage(result.images[0].data).width, 1)
})

test('OpenAI edit emits multipart images and mask', async () => {
  const profile = createProfileFromPreset('openai-official', 'openai')
  const model = { id: profile.model }
  let fields
  const fetchFn = async (_url, init) => {
    fields = [...init.body.entries()]
    return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), { status: 200 })
  }
  const image = { data: png, mediaType: 'image/png', name: 'ref.png' }
  await openAIImagesAdapter.edit(profile, model, {
    prompt: 'edit', references: [image, image], mask: image, options: { size: 'auto', outputFormat: 'png' },
  }, 'sk-test', { fetchFn })
  assert.equal(fields.filter(([key]) => key === 'image[]').length, 2)
  assert.equal(fields.filter(([key]) => key === 'mask').length, 1)
})

test('OpenAI decoder accepts URL responses', async () => {
  const result = await decodeOpenAIImages({ data: [{ url: 'https://cdn.test/a.png' }] }, {
    fetchFn: async () => new Response(png, { status: 200, headers: { 'content-length': String(png.length) } }),
  })
  assert.equal(result.length, 1)
})

test('OpenAI connection tests only query model metadata', async () => {
  const profile = createProfileFromPreset('openai-official', 'openai')
  const model = { id: profile.model }
  const requests = []
  const verified = await openAIImagesAdapter.testConnection(profile, model, 'secret', {
    fetchFn: async (url, init) => {
      requests.push({ url, init })
      return new Response(JSON.stringify({ data: [{ id: profile.model }] }), { status: 200 })
    },
  })
  assert.equal(verified.status, 'verified')
  assert.deepEqual(requests.map(item => [item.url, item.init.method]), [['https://api.openai.com/v1/models', 'GET']])

  const reachable = await openAIImagesAdapter.testConnection(profile, model, 'secret', {
    fetchFn: async () => new Response(JSON.stringify({ error: { message: 'not supported' } }), { status: 404 }),
  })
  assert.equal(reachable.status, 'reachable')
  assert.equal(reachable.modelFound, false)
})

test('Gemini payload is stateless and maps native image options', () => {
  const profile = createProfileFromPreset('google-gemini', 'gemini')
  assert.equal(geminiEndpoint(profile, 'interactions'), 'https://generativelanguage.googleapis.com/v1beta/interactions')
  assert.equal(geminiEndpoint(profile, 'generate'), 'https://generativelanguage.googleapis.com/v1beta/interactions')
  assert.equal(geminiEndpoint(profile, 'edit'), 'https://generativelanguage.googleapis.com/v1beta/interactions')
  assert.equal(geminiEndpoint(profile, 'model', profile.model), 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image')
  const payload = buildGeminiPayload(profile.model, {
    prompt: 'cat', references: [{ data: png, mediaType: 'image/png' }],
    options: { outputFormat: 'jpeg', aspectRatio: '16:9', resolution: '2K' },
  })
  assert.equal(payload.store, false)
  assert.equal(payload.input[1].type, 'image')
  assert.deepEqual(payload.response_format, { type: 'image', mime_type: 'image/jpeg', aspect_ratio: '16:9', image_size: '2K' })
})

test('Gemini generation sends x-goog-api-key and decodes output_image', async () => {
  const profile = createProfileFromPreset('google-gemini', 'gemini')
  const model = { id: profile.model }
  let captured
  const fetchFn = async (url, init) => {
    captured = { url, init }
    return new Response(JSON.stringify({ id: 'interaction-1', output_image: { data: png.toString('base64'), mime_type: 'image/png' }, usage: { total_output_tokens: 1 } }), { status: 200 })
  }
  const result = await geminiInteractionsAdapter.generate(profile, model, {
    prompt: 'cat', options: { outputFormat: 'png', aspectRatio: 'auto', resolution: 'AUTO' },
  }, 'gemini-secret', { fetchFn })
  assert.equal(captured.init.headers['x-goog-api-key'], 'gemini-secret')
  assert.equal(JSON.parse(captured.init.body).store, false)
  assert.equal(result.providerRequestId, 'interaction-1')
  assert.equal(decodeGeminiImages({ output_image: { data: png.toString('base64') } }).length, 1)
})

test('Gemini connection tests use the configured model metadata endpoint', async () => {
  const profile = createProfileFromPreset('google-gemini', 'gemini')
  const model = { id: profile.model }
  let captured
  const result = await geminiInteractionsAdapter.testConnection(profile, model, 'secret', {
    fetchFn: async (url, init) => {
      captured = { url, init }
      return new Response(JSON.stringify({ name: `models/${profile.model}` }), { status: 200 })
    },
  })
  assert.equal(result.status, 'verified')
  assert.equal(captured.url, `https://generativelanguage.googleapis.com/v1beta/models/${profile.model}`)
  assert.equal(captured.init.method, 'GET')
})

test('Gemini model listing follows pagination', async () => {
  const profile = createProfileFromPreset('google-gemini', 'gemini')
  let calls = 0
  const models = await geminiInteractionsAdapter.listModels(profile, 'key', {
    fetchFn: async () => {
      calls += 1
      return new Response(JSON.stringify(calls === 1 ? { models: [{ name: 'models/b' }], nextPageToken: 'next' } : { models: [{ name: 'models/a', displayName: 'A' }] }), { status: 200 })
    },
  })
  assert.equal(calls, 2)
  assert.deepEqual(models, [{ id: 'a', name: 'A' }, { id: 'b', name: 'b' }])
})
