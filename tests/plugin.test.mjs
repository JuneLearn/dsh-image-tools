import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import plugin, { __test, apply, handleImageToolsHttp } from '../lib/index.js'
import { createProfileFromPreset } from '../lib/profiles.js'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+3MxZ5wAAAABJRU5ErkJggg==', 'base64')
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

function configuredSettings() {
  const profile = createProfileFromPreset('openai-official', 'primary')
  return { version: 2, profiles: [profile] }
}

function failoverSettings() {
  const primary = { ...createProfileFromPreset('openai-compatible', 'primary'), baseURL: 'https://primary.test/v1' }
  const backup = { ...createProfileFromPreset('openai-compatible', 'backup'), baseURL: 'https://backup.test/v1' }
  return { version: 2, profiles: [primary, backup] }
}

function execution(cwd) {
  return { signal: new AbortController().signal, agent: { session: { header: { cwd } } } }
}

function context(attachmentSaves = []) {
  const attachments = {
    imageLimits: { maxImageBytes: 10 * 1024 * 1024 },
    async saveImage(input) {
      attachmentSaves.push(input)
      return { attachmentId: `sha256:${'a'.repeat(64)}`, mediaType: input.mediaType, bytes: input.data.length, width: 1, height: 1, name: input.name }
    },
  }
  return {
    credentials: { async resolve() { return { value: 'sk-secret', source: 'file' } } },
    get(name) { return name === 'attachments' ? attachments : undefined },
    logger: { warn() {} },
  }
}

function responseCapture() {
  const captured = {}
  return {
    captured,
    writeHead(status, headers) { captured.status = status; captured.headers = headers },
    end(body) { captured.body = body },
  }
}

function request(method, url, body) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  queueMicrotask(() => {
    if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)))
    req.emit('end')
  })
  req.destroy = () => {}
  return req
}

test('package and plugin expose only the new identity', () => {
  assert.equal(manifest.name, 'dsh-image-tools')
  assert.equal(manifest.version, '0.1.0')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(plugin.name, 'image-tools')
  assert.equal(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8').includes('image2'), false)
})

test('host applies settings, tools, and deferred web route', async () => {
  const tools = []
  const injections = []
  const installs = []
  const chain = () => ({ default() { return this }, role() { return this } })
  const Schema = { object: chain, array: chain, any: chain, number: chain, string: chain }
  const config = configuredSettings()
  const ctx = {
    tools: { register(definition) { tools.push(definition); return () => {} } },
    credentials: { async resolve() { return { value: 'key' } } },
    inject(services, callback) { injections.push({ services, callback }) },
    get() { return undefined },
  }
  await apply(ctx, config, {
    Schema,
    defineTool: definition => definition,
    installSettingsSection(_ctx, ns, _schema, _config, hooks) { installs.push({ ns, hooks }); hooks.setSource(() => config) },
  })
  assert.deepEqual(tools.map(item => item.name), ['image-generate', 'image-edit'])
  assert.equal(Object.hasOwn(tools[0].parameters, 'model'), false)
  assert.equal(installs[0].ns, 'image-tools')
  assert.equal(installs[0].hooks.validate(config), true)
  assert.deepEqual(injections.map(item => item.services), [['webServer']])
  const routes = []
  injections[0].callback({ effect(callback) { callback() }, webServer: { register(route) { routes.push(route); return () => {} } } })
  assert.equal(routes[0].path, '/image-tools')
})

test('generation saves an asset, sidecar, and conversation attachment', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-image-tools-task-'))
  const attachmentSaves = []
  const ctx = context(attachmentSaves)
  const settings = configuredSettings()
  const fetchFn = async () => new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64'), revised_prompt: 'clean prompt' }], usage: { images: 1 } }), { status: 200 })
  const result = await __test.executeImageTask(ctx, () => settings, 'generate', { prompt: 'test image' }, execution(cwd), { fetchFn })
  assert.equal(result.status, 'completed')
  assert.equal(result.items.length, 1)
  assert.match(result.items[0].assetId, /^asset:image-/)
  assert.equal(existsSync(join(cwd, result.items[0].relativePath)), true)
  assert.equal(existsSync(join(cwd, 'outputs/images', `${result.items[0].assetId.slice(6)}.json`)), true)
  assert.equal(attachmentSaves.length, 1)
  assert.equal(result.items[0].attachment.attachmentId, `sha256:${'a'.repeat(64)}`)
})

test('batch keeps completed assets and stops on the first failure', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-image-tools-partial-'))
  let calls = 0
  const fetchFn = async () => {
    calls += 1
    if (calls === 1) return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), { status: 200 })
    return new Response(JSON.stringify({ error: { message: 'slow down' } }), { status: 429 })
  }
  const result = await __test.executeImageTask(context(), configuredSettings, 'generate', { prompt: 'variants', count: 3 }, execution(cwd), { fetchFn })
  assert.equal(result.status, 'partial')
  assert.equal(result.completedCount, 1)
  assert.equal(result.failure.index, 2)
  assert.equal(result.failure.code, 'rate_limit')
  assert.equal(calls, 2)
})

test('retryable first-image failure moves the whole batch to the next service', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-image-tools-failover-'))
  const urls = []
  const result = await __test.executeImageTask(context(), failoverSettings, 'generate', { prompt: 'variants', count: 2 }, execution(cwd), {
    fetchFn: async url => {
      urls.push(url)
      if (url.startsWith('https://primary.test/')) return new Response(JSON.stringify({ error: { message: 'slow down' } }), { status: 429 })
      return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), { status: 200 })
    },
  })
  assert.equal(result.status, 'completed')
  assert.equal(result.profile, 'backup')
  assert.equal(result.completedCount, 2)
  assert.deepEqual(result.attemptedProfiles, ['primary', 'backup'])
  assert.equal(urls.filter(url => url.startsWith('https://backup.test/')).length, 2)
})

test('partial batches never continue on another service', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-image-tools-no-mix-'))
  const urls = []
  let primaryCalls = 0
  const result = await __test.executeImageTask(context(), failoverSettings, 'generate', { prompt: 'variants', count: 3 }, execution(cwd), {
    fetchFn: async url => {
      urls.push(url)
      primaryCalls += 1
      if (primaryCalls === 1) return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), { status: 200 })
      return new Response(JSON.stringify({ error: { message: 'slow down' } }), { status: 429 })
    },
  })
  assert.equal(result.status, 'partial')
  assert.equal(result.profile, 'primary')
  assert.deepEqual(result.attemptedProfiles, ['primary'])
  assert.equal(urls.some(url => url.startsWith('https://backup.test/')), false)
})

test('explicit profiles do not fail over and removed model args are rejected', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-image-tools-explicit-'))
  const urls = []
  await assert.rejects(
    __test.executeImageTask(context(), failoverSettings, 'generate', { prompt: 'one', profile: 'primary' }, execution(cwd), {
      fetchFn: async url => { urls.push(url); return new Response(JSON.stringify({ error: { message: 'slow down' } }), { status: 429 }) },
    }),
    error => error.code === 'rate_limit' && error.attemptedProfiles.join(',') === 'primary',
  )
  assert.equal(urls.length, 1)
  await assert.rejects(
    __test.executeImageTask(context(), failoverSettings, 'generate', { prompt: 'one', model: 'other' }, execution(cwd), { fetchFn: async () => { throw new Error('must not fetch') } }),
    error => error.code === 'invalid_input',
  )
})

test('missing credentials fail over, while all failures report attempted profiles', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-image-tools-credentials-'))
  const ctx = context()
  ctx.credentials.resolve = async ref => ref.includes('PRIMARY') ? undefined : { value: 'backup-key' }
  const result = await __test.executeImageTask(ctx, failoverSettings, 'generate', { prompt: 'fallback' }, execution(cwd), {
    fetchFn: async () => new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), { status: 200 }),
  })
  assert.equal(result.profile, 'backup')
  assert.deepEqual(result.attemptedProfiles, ['primary', 'backup'])

  await assert.rejects(
    __test.executeImageTask(context(), failoverSettings, 'generate', { prompt: 'fail all' }, execution(cwd), {
      fetchFn: async url => new Response(JSON.stringify({ error: { message: 'offline' } }), { status: url.startsWith('https://primary.test/') ? 429 : 503 }),
    }),
    error => error.code === 'upstream' && error.attemptedProfiles.join(',') === 'primary,backup' && /primary, backup/.test(error.message),
  )
})

test('a first request failure remains a tool failure', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-image-tools-fail-'))
  await assert.rejects(
    __test.executeImageTask(context(), configuredSettings, 'generate', { prompt: 'fail' }, execution(cwd), {
      fetchFn: async () => new Response(JSON.stringify({ error: { code: 'moderation_blocked', message: 'blocked' } }), { status: 400 }),
    }),
    error => error.code === 'moderation_blocked',
  )
})

test('moderation failures do not continue to the next service', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-image-tools-moderation-'))
  let calls = 0
  await assert.rejects(
    __test.executeImageTask(context(), failoverSettings, 'generate', { prompt: 'blocked' }, execution(cwd), {
      fetchFn: async () => { calls += 1; return new Response(JSON.stringify({ error: { code: 'moderation_blocked', message: 'blocked' } }), { status: 400 }) },
    }),
    error => error.code === 'moderation_blocked' && error.attemptedProfiles.join(',') === 'primary',
  )
  assert.equal(calls, 1)
})

test('image edit accepts a prior asset id', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-image-tools-edit-'))
  const first = await __test.executeImageTask(context(), configuredSettings, 'generate', { prompt: 'base' }, execution(cwd), {
    fetchFn: async () => new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), { status: 200 }),
  })
  let form
  const edited = await __test.executeImageTask(context(), configuredSettings, 'edit', { prompt: 'edit', refs: [first.items[0].assetId] }, execution(cwd), {
    fetchFn: async (_url, init) => {
      form = init.body
      return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), { status: 200 })
    },
  })
  assert.equal(edited.status, 'completed')
  assert.equal([...form.keys()].includes('image'), true)
})

test('settings HTTP state is redacted and mutations use the new namespace', async () => {
  const value = configuredSettings()
  value.profiles[0].apiKey = 'must-not-leak'
  const mutations = []
  const ctx = {
    get(name) {
      if (name !== 'settings') return undefined
      return {
        writable: true,
        describe() { return [{ ns: 'image-tools', revision: 4, value }] },
        async mutate(ns, ops, revision) { mutations.push({ ns, ops, revision }) },
      }
    },
  }
  const stateRes = responseCapture()
  await handleImageToolsHttp(ctx, () => value, request('GET', '/image-tools/state'), stateRes)
  const state = JSON.parse(stateRes.captured.body)
  assert.equal(stateRes.captured.status, 200)
  assert.equal(state.value.revision, 4)
  assert.equal(JSON.stringify(state).includes('must-not-leak'), false)

  const mutateRes = responseCapture()
  await handleImageToolsHttp(ctx, () => value, request('POST', '/image-tools/mutate', {
    expectedRevision: 4,
    ops: [
      { op: 'set', path: ['version'], value: 2 },
      { op: 'set', path: ['profiles'], value: value.profiles },
    ],
  }), mutateRes)
  assert.equal(mutations[0].ns, 'image-tools')
  assert.equal(mutations[0].revision, 4)

  const removedEndpointRes = responseCapture()
  await handleImageToolsHttp(ctx, () => value, request('POST', '/image-tools/profiles/models', { profileId: 'primary' }), removedEndpointRes)
  assert.equal(removedEndpointRes.captured.status, 404)
})

test('client pure helpers use the new markers and tools', () => {
  let definition
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
    URL,
    URLSearchParams,
    TextDecoder,
    atob,
  }
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), sandbox)
  const React = {
    createElement() {}, Fragment: Symbol('fragment'), useCallback(value) { return value }, useEffect() {}, useRef(value) { return { current: value } }, useState(value) { return [value, () => {}] },
  }
  const client = definition.factory(name => {
    assert.equal(name, 'react')
    return React
  }).__test
  const profile = client.createPresetProfile('google-gemini', 'gemini')
  assert.equal(profile.credentialRef, 'DSH_IMAGE_TOOLS_GEMINI_API_KEY')
  assert.equal(profile.model, 'gemini-3.1-flash-image')
  assert.equal(client.profileTypeOf(profile), 'google-gemini')
  const compatible = client.applyServiceType(profile, 'google-gemini', 'openai-compatible')
  assert.equal(compatible.protocol, 'openai-images')
  assert.equal(compatible.baseURL, '')
  assert.equal(compatible.model, 'gpt-image-2')
  assert.equal(compatible.name, 'OpenAI Compatible')
  assert.equal(client.profileTypeOf({ ...compatible, baseURL: 'https://relay.example/v1' }), 'openai-compatible')
  assert.equal(client.validateProfileDraft(profile), '')
  assert.equal(JSON.stringify(client.opsForState({ profiles: [] }).map(item => item.path[0])), JSON.stringify(['version', 'profiles']))
  assert.deepEqual(Array.from(client.moveProfiles([{ id: 'a' }, { id: 'b' }], 1, -1), item => item.id), ['b', 'a'])
  const migrated = client.normalizedState({ version: 1, profiles: [{ ...profile, model: undefined, defaultModel: 'legacy', endpoints: { generate: 'unused' } }] })
  assert.equal(migrated.version, 2)
  assert.equal(migrated.profiles[0].model, 'legacy')
  assert.equal(Object.hasOwn(migrated.profiles[0], 'endpoints'), false)
  const attachment = { attachmentId: `sha256:${'b'.repeat(64)}`, mediaType: 'image/png', bytes: png.length, width: 1, height: 1, assetId: 'asset:image-20260816-010203-a1b2c3d4' }
  const marker = `<!-- image-tools-assets-base64:${Buffer.from(JSON.stringify([attachment])).toString('base64')} -->`
  const parsed = client.imageAssetsOf({ content: [{ type: 'text', text: marker }] })
  assert.equal(parsed[0].assetId, attachment.assetId)
  assert.match(client.attachmentUrlOf(attachment), /^\/image-tools\/attachment\?/)
})
