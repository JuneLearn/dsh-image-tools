window.__ModuleLoader__.load({
  id: 'dsh-image-tools',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const { createElement: h, useCallback, useEffect, useRef, useState } = React
    const NS = 'image-tools'
    const PRESETS = {
      'openai-official': { name: 'OpenAI', protocol: 'openai-images', baseURL: 'https://api.openai.com/v1', model: 'gpt-image-2' },
      'openai-compatible': { name: 'OpenAI Compatible', protocol: 'openai-images', baseURL: '', model: 'gpt-image-2' },
      'google-gemini': { name: 'Google Gemini', protocol: 'gemini-interactions', baseURL: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-3.1-flash-image' },
    }

    const zh = {
      nav: '图片工具', services: '服务列表', cardDesc: '按优先级配置 OpenAI Images 与 Gemini 图片服务',
      loading: '正在读取配置...', loadFailed: '读取失败', refresh: '刷新', save: '保存', saving: '保存中...', saved: '已保存',
      addProfile: '添加服务', editProfile: '编辑服务', deleteProfile: '删除服务', profileName: '服务名称', protocol: 'API 协议', serviceType: '服务类型', baseURL: '接口地址',
      apiKey: 'API Key', model: '模型名', configured: '已配置', missing: '未配置', clearKey: '清除密钥',
      test: '测试连接', testing: '测试中...', unsaved: '有未保存修改', saveBeforeTest: '请先保存配置和 API Key 再测试',
      noProfiles: '尚未配置图片服务', noWritable: '当前设置为只读', conflict: '配置已在其他页面更新，请刷新后重试',
      first: '优先', moveUp: '上移', moveDown: '下移', backToList: '返回服务列表', cancel: '取消', saveOrder: '保存排序',
      addTitle: '添加图片服务', editTitle: '编辑图片服务', openaiOfficial: 'OpenAI 官方（Images API）', openaiCompatible: 'OpenAI 兼容（Images API）', googleGemini: 'Google Gemini（Interactions API）',
      confirmDelete: '删除服务并清除对应 API Key', profileDeleted: '服务已删除', deleteKeyFailed: '服务已删除，但 API Key 清除失败',
      retryClear: '重试清除 Key', cleanupDone: '遗留 API Key 已清除', saveBeforeDelete: '请先保存或撤销其他修改再删除服务',
      invalidId: '服务 ID 不合法', requiredName: '请填写服务名称', invalidProtocol: '协议不受支持', invalidURL: '请填写合法的 http(s) URL',
      requiredModel: '请填写模型名', tooManyProfiles: '图片服务最多 32 个', connectionVerified: '连接成功，已验证模型',
    }
    const en = {
      nav: 'Image Tools', services: 'Services', cardDesc: 'Configure prioritized OpenAI Images and Gemini services',
      loading: 'Loading settings...', loadFailed: 'Load failed', refresh: 'Refresh', save: 'Save', saving: 'Saving...', saved: 'Saved',
      addProfile: 'Add service', editProfile: 'Edit service', deleteProfile: 'Delete service', profileName: 'Service name', protocol: 'API protocol', serviceType: 'Service type', baseURL: 'Endpoint',
      apiKey: 'API Key', model: 'Model', configured: 'Configured', missing: 'Missing', clearKey: 'Clear key',
      test: 'Test connection', testing: 'Testing...', unsaved: 'Unsaved changes', saveBeforeTest: 'Save the settings and API key before testing',
      noProfiles: 'No image services configured', noWritable: 'Settings are read-only', conflict: 'Settings changed elsewhere; refresh and retry',
      first: 'First', moveUp: 'Move up', moveDown: 'Move down', backToList: 'Back to services', cancel: 'Cancel', saveOrder: 'Save order',
      addTitle: 'Add image service', editTitle: 'Edit image service', openaiOfficial: 'OpenAI official (Images API)', openaiCompatible: 'OpenAI compatible (Images API)', googleGemini: 'Google Gemini (Interactions API)',
      confirmDelete: 'Delete service and clear its API key', profileDeleted: 'Service deleted', deleteKeyFailed: 'Service deleted, but its API key could not be cleared',
      retryClear: 'Retry key cleanup', cleanupDone: 'Orphaned API key cleared', saveBeforeDelete: 'Save or discard other changes before deleting a service',
      invalidId: 'Invalid service ID', requiredName: 'Service name is required', invalidProtocol: 'Unsupported protocol', invalidURL: 'Endpoint must be an http(s) URL',
      requiredModel: 'Model is required', tooManyProfiles: 'At most 32 image services are allowed', connectionVerified: 'Connected and model verified',
    }

    function objectOf(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {} }
    function messageOf(error) { return error instanceof Error ? error.message : String(error) }
    function keyRefOf(profile) { return String(profile?.credentialRef ?? '') }
    function credentialRefFor(id) { return `DSH_IMAGE_TOOLS_${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY` }
    function randomId() {
      const random = typeof window.crypto?.getRandomValues === 'function'
        ? [...window.crypto.getRandomValues(new Uint8Array(4))].map(value => value.toString(16).padStart(2, '0')).join('')
        : Math.random().toString(16).slice(2, 10).padEnd(8, '0')
      return `profile_${random}`
    }
    function createPresetProfile(presetId, id = randomId()) {
      const preset = PRESETS[presetId]
      if (!preset) throw new Error(`Unknown preset ${presetId}`)
      return { id, name: preset.name, protocol: preset.protocol, baseURL: preset.baseURL, credentialRef: credentialRefFor(id), model: preset.model }
    }
    function profileTypeOf(profile) {
      if (profile?.protocol === 'gemini-interactions') return 'google-gemini'
      const baseURL = String(profile?.baseURL ?? '').replace(/\/+$/, '')
      return baseURL === PRESETS['openai-official'].baseURL ? 'openai-official' : 'openai-compatible'
    }
    function applyServiceType(profile, currentType, nextType) {
      const currentPreset = PRESETS[currentType]
      const nextPreset = PRESETS[nextType]
      if (!nextPreset) throw new Error(`Unknown preset ${nextType}`)
      const followsPresetName = !profile.name || profile.name === currentPreset?.name
      return {
        ...profile,
        name: followsPresetName ? nextPreset.name : profile.name,
        protocol: nextPreset.protocol,
        baseURL: nextPreset.baseURL,
        model: nextPreset.model,
      }
    }
    function normalizedProfile(value) {
      const profile = objectOf(value)
      const id = String(profile.id ?? '')
      const legacyModels = Array.isArray(profile.models) ? profile.models : []
      const legacyModel = legacyModels.find(item => item?.enabled !== false && item?.id)?.id ?? legacyModels.find(item => item?.id)?.id ?? ''
      return {
        id,
        name: String(profile.name ?? ''),
        protocol: String(profile.protocol ?? ''),
        baseURL: String(profile.baseURL ?? ''),
        credentialRef: String(profile.credentialRef ?? credentialRefFor(id)),
        model: String(profile.model ?? profile.defaultModel ?? legacyModel),
      }
    }
    function normalizedState(value) {
      const source = objectOf(value)
      return { version: 2, profiles: (Array.isArray(source.profiles) ? source.profiles : []).map(normalizedProfile) }
    }
    function isValidUrl(text) {
      try { const url = new URL(String(text)); return url.protocol === 'http:' || url.protocol === 'https:' } catch { return false }
    }
    function validateProfileDraft(profile, t = key => key) {
      if (!/^[a-z][a-z0-9_-]{0,63}$/.test(String(profile.id))) return t('invalidId')
      if (String(profile.name ?? '').trim() === '') return t('requiredName')
      if (!['openai-images', 'gemini-interactions'].includes(profile.protocol)) return t('invalidProtocol')
      if (!isValidUrl(profile.baseURL)) return t('invalidURL')
      if (String(profile.model ?? '').trim() === '') return t('requiredModel')
      return ''
    }
    function opsForState(state) {
      return [
        { op: 'set', path: ['version'], value: 2 },
        { op: 'set', path: ['profiles'], value: state.profiles.map(normalizedProfile) },
      ]
    }
    function moveProfiles(profiles, index, delta) {
      const target = index + delta
      if (index < 0 || index >= profiles.length || target < 0 || target >= profiles.length) return profiles
      const next = profiles.slice()
      const [profile] = next.splice(index, 1)
      next.splice(target, 0, profile)
      return next
    }
    function toolArgsOf(block) {
      const raw = block?.call?.argsRaw ?? block?.argsRaw
      if (typeof raw !== 'string' || raw === '') return {}
      try { return objectOf(JSON.parse(raw)) } catch { return {} }
    }
    function imageAssetsOf(block) {
      const assets = []
      for (const content of Array.isArray(block?.content) ? block.content : []) {
        if (content?.type !== 'text' || typeof content.text !== 'string') continue
        for (const match of content.text.matchAll(/<!-- image-tools-assets-base64:([A-Za-z0-9+/=]+) -->/g)) {
          try {
            const binary = atob(match[1])
            const bytes = Uint8Array.from(binary, character => character.charCodeAt(0))
            const parsed = JSON.parse(new TextDecoder().decode(bytes))
            if (Array.isArray(parsed)) assets.push(...parsed.filter(item => typeof item?.attachmentId === 'string'))
          } catch {}
        }
      }
      return [...new Map(assets.map(item => [item.assetId || item.attachmentId, item])).values()]
    }
    function attachmentUrlOf(asset) {
      const query = new URLSearchParams({
        id: String(asset.attachmentId ?? ''), mediaType: String(asset.mediaType ?? ''), bytes: String(asset.bytes ?? ''),
        width: String(asset.width ?? ''), height: String(asset.height ?? ''),
      })
      return `/image-tools/attachment?${query.toString()}`
    }
    async function fetchJson(path, body) {
      const response = await fetch(path, body === undefined ? undefined : {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      })
      let payload
      try { payload = await response.json() } catch { throw new Error(`Image Tools HTTP ${response.status}`) }
      if (response.status !== 200 || payload?.ok !== true) {
        const failure = new Error(payload?.error?.message ?? `Image Tools HTTP ${response.status}`)
        failure.code = payload?.error?.code ?? 'unknown'
        throw failure
      }
      return payload.value
    }
    function credentialResult(response) {
      if (!response?.result?.ok) throw new Error(response?.result?.error?.message ?? 'Credential operation failed')
      return response.result.value
    }

    function Field(props) {
      return h('label', { className: `dsh-it-field${props.wide ? ' dsh-it-field-wide' : ''}` },
        h('span', { className: 'dsh-it-label' }, props.label),
        h('input', {
          className: `dsh-it-input${props.invalid ? ' dsh-it-input-invalid' : ''}`, type: props.type ?? 'text', value: props.value ?? '',
          placeholder: props.placeholder ?? '', disabled: props.disabled, autoComplete: props.autoComplete,
          onChange: event => props.onChange(event.target.value),
        }))
    }
    function SelectField(props) {
      return h('label', { className: 'dsh-it-field' }, h('span', { className: 'dsh-it-label' }, props.label),
        h('select', { className: 'dsh-it-input', value: props.value, disabled: props.disabled, onChange: event => props.onChange(event.target.value) },
          ...props.options.map(option => h('option', { key: option.value, value: option.value }, option.label))))
    }

    function SettingsForm(props) {
      const { api, remote, t, onDirtyChange } = props
      const [status, setStatus] = useState('loading')
      const [writable, setWritable] = useState(false)
      const [revision, setRevision] = useState(0)
      const [draft, setDraft] = useState({ version: 2, profiles: [] })
      const [baseline, setBaseline] = useState('')
      const [editor, setEditor] = useState(null)
      const [editorKey, setEditorKey] = useState('')
      const [busy, setBusy] = useState('')
      const [failure, setFailure] = useState('')
      const [notice, setNotice] = useState('')
      const [keyStates, setKeyStates] = useState({})
      const [pendingCleanup, setPendingCleanup] = useState(null)
      const listDirty = baseline !== JSON.stringify(draft)
      const editorDirty = editor !== null && (editor.mode === 'add' || JSON.stringify(editor.profile) !== JSON.stringify(editor.openedProfile) || editorKey.trim() !== '')
      const dirty = listDirty || editorDirty
      const dirtyRef = useRef(dirty)
      dirtyRef.current = dirty
      useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])

      const loadCredentialStates = useCallback(async (profiles) => {
        const refs = profiles.map(keyRefOf).filter(Boolean)
        if (refs.length === 0) { setKeyStates({}); return }
        try {
          const value = credentialResult(await api.credentials.describe({ refs }))
          setKeyStates(value.credentials ?? {})
        } catch { setKeyStates({}) }
      }, [api.credentials])

      const load = useCallback(async () => {
        setStatus('loading'); setFailure('')
        try {
          const state = await fetchJson('/image-tools/state')
          const next = normalizedState(state.value)
          setWritable(state.writable === true); setRevision(state.revision ?? 0); setDraft(next); setBaseline(JSON.stringify(next)); setEditor(null); setEditorKey('')
          await loadCredentialStates(next.profiles)
          setStatus('ready')
        } catch (error) { setFailure(messageOf(error)); setStatus('error') }
      }, [loadCredentialStates])

      useEffect(() => {
        void load()
        const dispose = remote.$on('settings/document-updated', ns => { if (ns === NS && !dirtyRef.current) void load() })
        return () => dispose()
      }, [load, remote])

      const clearMessages = () => { setNotice(''); setFailure('') }
      const openAdd = () => {
        if (draft.profiles.length >= 32) { setFailure(t('tooManyProfiles')); return }
        const profile = createPresetProfile('openai-official')
        setEditor({ mode: 'add', serviceType: 'openai-official', profile, openedProfile: null })
        setEditorKey('')
        clearMessages()
      }
      const openEdit = profile => {
        setEditor({ mode: 'edit', serviceType: profileTypeOf(profile), profile: { ...profile }, openedProfile: { ...profile } })
        setEditorKey('')
        clearMessages()
      }
      const closeEditor = () => {
        setEditor(null)
        setEditorKey('')
        clearMessages()
      }
      const updateEditor = updater => {
        setEditor(current => current === null ? current : { ...current, profile: updater({ ...current.profile }) })
        setNotice(''); setFailure('')
      }
      const changeServiceType = nextType => {
        setEditor(current => current === null ? current : {
          ...current,
          serviceType: nextType,
          profile: applyServiceType(current.profile, current.serviceType, nextType),
        })
        clearMessages()
      }
      const moveProfile = (index, delta) => {
        setDraft(current => ({ ...current, profiles: moveProfiles(current.profiles, index, delta) }))
        clearMessages()
      }

      const saveProfiles = async (profiles) => {
        for (const item of profiles) {
          const invalid = validateProfileDraft(item, t)
          if (invalid) throw new Error(`${item.name || item.id}: ${invalid}`)
        }
        const state = await fetchJson('/image-tools/mutate', { ops: opsForState({ version: 2, profiles }), expectedRevision: revision })
        const accepted = normalizedState(state.value)
        setRevision(state.revision ?? revision + 1)
        setDraft(accepted)
        setBaseline(JSON.stringify(accepted))
        return accepted
      }

      const saveOrder = async () => {
        if (!writable || busy || !listDirty) return
        setBusy('save-order'); clearMessages()
        try {
          const accepted = await saveProfiles(draft.profiles)
          await loadCredentialStates(accepted.profiles)
          setNotice(t('saved'))
        } catch (error) { setFailure(error.code === 'settings_conflict' ? t('conflict') : messageOf(error)) }
        finally { setBusy('') }
      }

      const saveEditor = async () => {
        if (!writable || busy || editor === null) return
        const invalid = validateProfileDraft(editor.profile, t)
        if (invalid) { setFailure(invalid); return }
        const profiles = editor.mode === 'add'
          ? [...draft.profiles, editor.profile]
          : draft.profiles.map(item => item.id === editor.profile.id ? editor.profile : item)
        setBusy('save-editor'); clearMessages()
        try {
          const accepted = await saveProfiles(profiles)
          const acceptedProfile = accepted.profiles.find(item => item.id === editor.profile.id) ?? editor.profile
          if (editor.mode === 'add') {
            setEditor(current => current === null ? current : { ...current, mode: 'edit', profile: acceptedProfile, openedProfile: acceptedProfile })
          }
          const key = editorKey.trim()
          if (key) credentialResult(await api.credentials.set({ ref: keyRefOf(acceptedProfile), value: key }))
          setEditorKey('')
          await loadCredentialStates(accepted.profiles)
          setEditor(null)
          setNotice(t('saved'))
        } catch (error) { setFailure(error.code === 'settings_conflict' ? t('conflict') : messageOf(error)) }
        finally { setBusy('') }
      }

      const deleteProfile = async profile => {
        if (dirty) { setFailure(t('saveBeforeDelete')); return }
        if (!window.confirm(`${t('confirmDelete')}: ${profile.name}?`)) return
        setBusy(`delete:${profile.id}`); setFailure(''); setNotice('')
        const profiles = draft.profiles.filter(item => item.id !== profile.id)
        try {
          const state = await fetchJson('/image-tools/mutate', { ops: opsForState({ version: 2, profiles }), expectedRevision: revision })
          const accepted = normalizedState(state.value)
          setRevision(state.revision ?? revision + 1); setDraft(accepted); setBaseline(JSON.stringify(accepted))
          try {
            credentialResult(await api.credentials.unset({ ref: keyRefOf(profile) }))
            setPendingCleanup(null); setNotice(t('profileDeleted'))
          } catch {
            setPendingCleanup({ ref: keyRefOf(profile), name: profile.name }); setNotice(t('profileDeleted')); setFailure(t('deleteKeyFailed'))
          }
          await loadCredentialStates(accepted.profiles)
        } catch (error) { setFailure(error.code === 'settings_conflict' ? t('conflict') : messageOf(error)) }
        finally { setBusy('') }
      }

      const retryCleanup = async () => {
        if (!pendingCleanup) return
        setBusy('cleanup'); setFailure('')
        try { credentialResult(await api.credentials.unset({ ref: pendingCleanup.ref })); setPendingCleanup(null); setNotice(t('cleanupDone')) }
        catch (error) { setFailure(`${t('deleteKeyFailed')}: ${messageOf(error)}`) }
        finally { setBusy('') }
      }

      const clearKey = async profile => {
        if (!window.confirm(`${t('clearKey')}: ${profile.name}?`)) return
        setBusy(`key:${profile.id}`); setFailure(''); setNotice('')
        try {
          credentialResult(await api.credentials.unset({ ref: keyRefOf(profile) }))
          setEditorKey(''); await loadCredentialStates(draft.profiles)
        } catch (error) { setFailure(messageOf(error)) }
        finally { setBusy('') }
      }

      const testConnection = async profile => {
        if (dirty) { setFailure(t('saveBeforeTest')); return }
        setBusy(`test:${profile.id}`); setFailure(''); setNotice('')
        try { const result = await fetchJson('/image-tools/profiles/test', { profileId: profile.id }); setNotice(`${profile.name}: ${result.message || t('connectionVerified')}`) }
        catch (error) { setFailure(`${profile.name}: ${messageOf(error)}`) }
        finally { setBusy('') }
      }

      if (status === 'loading') return h('p', { className: 'dsh-it-muted' }, t('loading'))
      if (status === 'error') return h('div', null, h('p', { className: 'dsh-it-error' }, `${t('loadFailed')}: ${failure}`), h('button', { className: 'dsh-it-button', onClick: () => void load() }, t('refresh')))

      const messages = [
        failure ? h('div', { className: 'dsh-it-message-row' }, h('p', { className: 'dsh-it-error', role: 'alert' }, failure), pendingCleanup ? h('button', { type: 'button', className: 'dsh-it-link', disabled: !!busy, onClick: () => void retryCleanup() }, t('retryClear')) : null) : null,
        notice ? h('p', { className: 'dsh-it-success', role: 'status' }, notice) : null,
        !writable ? h('p', { className: 'dsh-it-muted' }, t('noWritable')) : null,
      ]

      if (editor !== null) {
        const profile = editor.profile
        const keyConfigured = keyStates[keyRefOf(profile)]?.configured === true
        return h('div', { className: 'dsh-it-form dsh-it-editor-view' },
          ...messages,
          h('div', { className: 'dsh-it-editor-head' },
            h('button', { type: 'button', className: 'dsh-it-back', title: t('backToList'), 'aria-label': t('backToList'), disabled: !!busy, onClick: closeEditor }, '←'),
            h('strong', null, editor.mode === 'add' ? t('addTitle') : t('editTitle'))),
          h('div', { className: 'dsh-it-editor' },
            h(SelectField, { label: t('serviceType'), value: editor.serviceType, disabled: !writable || !!busy, onChange: changeServiceType, options: [
              { value: 'openai-official', label: t('openaiOfficial') },
              { value: 'openai-compatible', label: t('openaiCompatible') },
              { value: 'google-gemini', label: t('googleGemini') },
            ] }),
            h(Field, { label: t('profileName'), value: profile.name, disabled: !writable || !!busy, onChange: value => updateEditor(current => ({ ...current, name: value })) }),
            h(Field, { wide: true, label: t('baseURL'), value: profile.baseURL, invalid: profile.baseURL !== '' && !isValidUrl(profile.baseURL), disabled: !writable || !!busy, placeholder: profile.protocol === 'openai-images' ? 'https://example.com/v1' : 'https://generativelanguage.googleapis.com/v1beta', onChange: value => updateEditor(current => ({ ...current, baseURL: value })) }),
            h(Field, { label: t('model'), value: profile.model, disabled: !writable || !!busy, placeholder: profile.protocol === 'openai-images' ? 'gpt-image-2' : 'gemini-3.1-flash-image', onChange: value => updateEditor(current => ({ ...current, model: value })) }),
            h('label', { className: 'dsh-it-field' },
              h('span', { className: 'dsh-it-label-row' }, h('span', null, t('apiKey')), h('span', { className: keyConfigured ? 'dsh-it-badge dsh-it-badge-ok' : 'dsh-it-badge' }, keyConfigured ? t('configured') : t('missing'))),
              h('input', { className: 'dsh-it-input', type: 'password', 'aria-label': t('apiKey'), autoComplete: 'new-password', value: editorKey, disabled: !writable || !!busy, onChange: event => { setEditorKey(event.target.value); clearMessages() } })),
            editor.mode === 'edit' ? h('div', { className: 'dsh-it-editor-tools' },
              h('button', { type: 'button', className: 'dsh-it-button', disabled: !!busy || dirty || !keyConfigured, onClick: () => void testConnection(profile) }, busy === `test:${profile.id}` ? t('testing') : t('test')),
              h('button', { type: 'button', className: 'dsh-it-button dsh-it-danger', disabled: !writable || !!busy || editorDirty || !keyConfigured, onClick: () => void clearKey(profile) }, t('clearKey'))) : null),
          h('div', { className: 'dsh-it-editor-actions' },
            h('button', { type: 'button', className: 'dsh-it-button', disabled: !!busy, onClick: closeEditor }, t('cancel')),
            h('button', { type: 'button', className: 'dsh-it-primary', disabled: !writable || !!busy, onClick: () => void saveEditor() }, busy === 'save-editor' ? t('saving') : t('save'))))
      }

      return h('div', { className: 'dsh-it-form' },
        ...messages,
        h('div', { className: 'dsh-it-list-head' }, h('strong', null, t('services'))),
        draft.profiles.length === 0 ? h('p', { className: 'dsh-it-empty' }, t('noProfiles')) : null,
        draft.profiles.length > 0 ? h('ol', { className: 'dsh-it-service-list' }, ...draft.profiles.map((profile, index) => {
          const keyConfigured = keyStates[keyRefOf(profile)]?.configured === true
          const serviceType = profileTypeOf(profile)
          return h('li', { className: 'dsh-it-service-row', key: profile.id },
            h('div', { className: 'dsh-it-service-main' },
              h('span', { className: 'dsh-it-order' }, String(index + 1)),
              h('span', { className: 'dsh-it-service-copy' },
                h('span', { className: 'dsh-it-service-title' }, h('strong', null, profile.name), index === 0 ? h('span', { className: 'dsh-it-badge' }, t('first')) : null, h('span', { className: keyConfigured ? 'dsh-it-key-dot dsh-it-key-dot-ok' : 'dsh-it-key-dot', title: keyConfigured ? t('configured') : t('missing'), role: 'img', 'aria-label': keyConfigured ? t('configured') : t('missing') })),
                h('span', { className: 'dsh-it-service-meta' }, `${t(serviceType === 'openai-official' ? 'openaiOfficial' : serviceType === 'google-gemini' ? 'googleGemini' : 'openaiCompatible')} · ${profile.model}`))),
            h('div', { className: 'dsh-it-service-actions' },
              h('button', { type: 'button', className: 'dsh-it-icon', title: t('moveUp'), 'aria-label': `${t('moveUp')} ${profile.name}`, disabled: !writable || !!busy || index === 0, onClick: () => moveProfile(index, -1) }, '↑'),
              h('button', { type: 'button', className: 'dsh-it-icon', title: t('moveDown'), 'aria-label': `${t('moveDown')} ${profile.name}`, disabled: !writable || !!busy || index === draft.profiles.length - 1, onClick: () => moveProfile(index, 1) }, '↓'),
              h('button', { type: 'button', className: 'dsh-it-button dsh-it-row-command', 'aria-label': `${t('editProfile')} ${profile.name}`, disabled: !!busy, onClick: () => openEdit(profile) }, t('editProfile')),
              h('button', { type: 'button', className: 'dsh-it-button dsh-it-row-command dsh-it-danger', 'aria-label': `${t('deleteProfile')} ${profile.name}`, disabled: !writable || !!busy, onClick: () => void deleteProfile(profile) }, t('deleteProfile')))
          )
        })) : null,
        h('button', { type: 'button', className: 'dsh-it-add-button', disabled: !writable || !!busy || draft.profiles.length >= 32, onClick: openAdd }, h('span', { 'aria-hidden': true }, '+'), t('addProfile')),
        listDirty ? h('div', { className: 'dsh-it-footer' },
          h('span', { className: 'dsh-it-muted' }, t('unsaved')),
          h('button', { type: 'button', className: 'dsh-it-primary', disabled: !writable || !!busy, onClick: () => void saveOrder() }, busy === 'save-order' ? t('saving') : t('saveOrder'))) : null)
    }

    function ImageToolsCard(props) {
      const [open, setOpen] = useState(false)
      const [dirty, setDirty] = useState(false)
      return h('li', { className: `dsh-it-card${open ? ' dsh-it-card-open' : ''}` },
        h('button', { type: 'button', className: 'dsh-it-card-head', 'aria-expanded': open, onClick: () => setOpen(!open) },
          h('span', { className: 'dsh-it-card-title' }, h('strong', null, props.t('nav')), h('span', null, props.t('cardDesc'))),
          dirty ? h('span', { className: 'dsh-it-badge' }, props.t('unsaved')) : null,
          h('span', { className: `dsh-it-chevron${open ? ' dsh-it-chevron-open' : ''}`, 'aria-hidden': true }, '▾')),
        h('div', { className: 'dsh-it-card-body', hidden: !open }, h(SettingsForm, { ...props, onDirtyChange: setDirty })))
    }

    function ImageToolView(props) {
      const { block, resolveImage, toolName } = props
      const done = block?.kind !== undefined
      const assets = imageAssetsOf(block)
      const args = toolArgsOf(block)
      const [cells, setCells] = useState([])
      const [lightbox, setLightbox] = useState(null)
      useEffect(() => {
        if (!done) return undefined
        setCells(assets.map(() => ({})))
        let cancelled = false
        assets.forEach((asset, index) => Promise.resolve(resolveImage(asset)).then(url => {
          if (!cancelled) setCells(previous => { const next = previous.slice(); next[index] = { url }; return next })
        }).catch(error => {
          if (!cancelled) setCells(previous => { const next = previous.slice(); next[index] = { error: messageOf(error) }; return next })
        }))
        return () => { cancelled = true }
      }, [done, block, resolveImage])
      useEffect(() => {
        if (lightbox === null) return undefined
        const close = event => { if (event.key === 'Escape') setLightbox(null) }
        window.addEventListener('keydown', close); return () => window.removeEventListener('keydown', close)
      }, [lightbox])
      const title = toolName === 'image-edit' ? '图片编辑' : '图片生成'
      if (!done) return h('div', { className: 'dsh-it-result' }, h('div', { className: 'dsh-it-result-head' }, h('strong', null, title), h('span', null, '生成中')), h('p', null, args.prompt ?? ''), h('div', { className: 'dsh-it-running' }, h('span', { className: 'dsh-it-spinner' }), '正在等待图片服务'))
      const text = (block.content ?? []).filter(item => item?.type === 'text').map(item => item.text).join('\n')
      if (assets.length === 0) return h('div', { className: 'dsh-it-result' }, h('div', { className: 'dsh-it-result-head' }, h('strong', null, title), h('span', null, block?.isError ? '失败' : '无图片')), h('p', { className: 'dsh-it-error' }, text || '没有可显示的图片'))
      const partial = text.includes('部分完成')
      const active = lightbox === null ? undefined : cells[lightbox]
      return h('div', { className: 'dsh-it-result' },
        h('div', { className: 'dsh-it-result-head' }, h('strong', null, title), h('span', { className: partial ? 'dsh-it-status-warn' : '' }, `${partial ? '部分完成 · ' : ''}${assets.length} 张`)),
        args.prompt ? h('p', { className: 'dsh-it-result-prompt' }, args.prompt) : null,
        h('div', { className: 'dsh-it-result-grid' }, ...assets.map((asset, index) => h('div', { className: 'dsh-it-result-item', key: asset.assetId || asset.attachmentId },
          cells[index]?.url ? h('button', { type: 'button', className: 'dsh-it-result-image', title: '查看大图', onClick: () => setLightbox(index) }, h('img', { src: cells[index].url, alt: args.prompt || asset.assetId })) : h('div', { className: 'dsh-it-result-image dsh-it-loading' }, cells[index]?.error ? '预览失败' : '加载中'),
          h('div', { className: 'dsh-it-result-actions' }, h('code', { title: asset.assetId }, asset.assetId),
            h('button', { type: 'button', className: 'dsh-it-link', onClick: () => void navigator.clipboard.writeText(asset.assetId) }, '复制引用'),
            cells[index]?.url ? h('a', { className: 'dsh-it-link', href: cells[index].url, download: asset.filename || asset.name }, '下载') : null)))),
        active?.url ? h('div', { className: 'dsh-it-overlay', role: 'dialog', 'aria-modal': true, onClick: () => setLightbox(null) }, h('button', { type: 'button', className: 'dsh-it-close', onClick: event => { event.stopPropagation(); setLightbox(null) } }, '×'), h('img', { src: active.url, alt: args.prompt || title })) : null)
    }

    function registerToolViews(ctx) {
      for (const key of ['image-generate', 'image-edit']) ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
        name: 'tool.call.toolview', key, inject: () => ({ resolveImage: asset => Promise.resolve(attachmentUrlOf(asset)) }),
      }, props => h(ImageToolView, { ...props, toolName: key })))
    }

    const css = `
      .dsh-it-card{list-style:none;min-width:0;max-width:100%;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-3)}
      .dsh-it-card-open{background:var(--dsw-alias-bg-layer-2)}.dsh-it-card-head{width:100%;border:0;background:none;color:inherit;font:inherit;display:flex;align-items:center;gap:12px;padding:14px 16px;text-align:left;cursor:pointer}
      .dsh-it-card-title{display:flex;flex:1;min-width:0;flex-direction:column;gap:3px}.dsh-it-card-title strong{font-size:15px}.dsh-it-card-title span{font-size:13px;color:var(--dsw-alias-label-tertiary)}
      .dsh-it-chevron{transition:transform .16s}.dsh-it-chevron-open{transform:rotate(180deg)}.dsh-it-card-body{border-top:1px solid var(--dsw-alias-border-l2);padding:14px 16px}.dsh-it-card-body[hidden]{display:none}
      .dsh-it-form{display:flex;min-width:0;max-width:100%;flex-direction:column;gap:12px}.dsh-it-footer,.dsh-it-label-row,.dsh-it-result-head,.dsh-it-result-actions,.dsh-it-message-row,.dsh-it-editor-head,.dsh-it-editor-actions,.dsh-it-editor-tools{display:flex;align-items:center;gap:8px}.dsh-it-footer,.dsh-it-result-head{justify-content:space-between}
      .dsh-it-list-head{display:flex;align-items:center;min-height:24px}.dsh-it-list-head strong{font-size:14px;font-weight:500}.dsh-it-service-list{list-style:none;display:flex;flex-direction:column;gap:8px;margin:0;padding:0}.dsh-it-service-row{display:flex;align-items:center;gap:12px;min-width:0;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:11px 12px;background:var(--dsw-alias-bg-layer-3)}.dsh-it-service-main{display:flex;align-items:center;gap:10px;min-width:0;flex:1}.dsh-it-order{display:inline-flex;flex:none;width:24px;height:24px;align-items:center;justify-content:center;border-radius:50%;background:var(--dsw-alias-bg-module-platform);font-size:12px}.dsh-it-service-copy{display:flex;min-width:0;flex-direction:column;gap:2px}.dsh-it-service-title{display:flex;align-items:center;gap:6px;min-width:0}.dsh-it-service-title strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;font-weight:500}.dsh-it-service-meta{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--dsw-alias-label-tertiary)}.dsh-it-key-dot{box-sizing:border-box;display:inline-block;flex:none;width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-state-error-primary)}.dsh-it-key-dot-ok{background:var(--dsw-alias-state-success-primary)}.dsh-it-service-actions{display:flex;align-items:center;justify-content:flex-end;gap:4px;flex:none}
      .dsh-it-editor-view{max-width:720px}.dsh-it-editor-head{min-height:32px}.dsh-it-editor-head strong{font-size:14px;font-weight:500}.dsh-it-back{box-sizing:border-box;display:inline-flex;width:32px;height:32px;align-items:center;justify-content:center;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:19px;cursor:pointer}.dsh-it-back:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.dsh-it-editor{display:flex;flex-direction:column;gap:14px;border-radius:8px;padding:14px 16px;background:var(--dsw-alias-bg-module-platform)}.dsh-it-editor-actions{justify-content:flex-end}.dsh-it-editor-tools{justify-content:flex-start;border-top:1px solid var(--dsw-alias-border-l2);padding-top:12px}
      .dsh-it-field{display:flex;min-width:0;max-width:100%;flex-direction:column;gap:5px}.dsh-it-label,.dsh-it-label-row{min-width:0;overflow-wrap:anywhere;font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary)}.dsh-it-label-row{justify-content:space-between}.dsh-it-input{box-sizing:border-box;width:100%;min-width:0;max-width:100%;height:36px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:0 10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;letter-spacing:0}.dsh-it-input:focus{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-1px}.dsh-it-input-invalid{border-color:var(--dsw-alias-label-error)}
      .dsh-it-button,.dsh-it-primary,.dsh-it-icon,.dsh-it-add-button{box-sizing:border-box;min-width:0;max-width:100%;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;font-size:13px;cursor:pointer}.dsh-it-button,.dsh-it-primary{min-height:32px;padding:5px 12px;overflow-wrap:anywhere}.dsh-it-primary{background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-3)}button:disabled{opacity:.45;cursor:default}.dsh-it-link{min-width:0;border:0;background:none;padding:3px;color:var(--dsw-alias-brand-primary);font:inherit;font-size:12px;cursor:pointer;text-decoration:none;overflow-wrap:anywhere}.dsh-it-danger{color:var(--dsw-alias-label-error)}.dsh-it-icon{width:28px;height:28px;padding:0;font-size:16px}.dsh-it-row-command{min-height:28px;padding:3px 9px;font-size:12px}.dsh-it-add-button{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;height:44px;border-style:dashed;background:transparent}.dsh-it-add-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.dsh-it-add-button span{font-size:18px;line-height:1}.dsh-it-badge{border-radius:999px;padding:1px 8px;font-size:11px;background:var(--dsw-alias-bg-module-platform);white-space:nowrap}.dsh-it-badge-ok{background:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-label-primary-foreground)}
      .dsh-it-empty{margin:0;padding:24px 8px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:13px}.dsh-it-footer{border-top:1px solid var(--dsw-alias-border-l2);padding-top:12px}.dsh-it-muted,.dsh-it-error,.dsh-it-success{margin:0;overflow-wrap:anywhere;font-size:12px;line-height:18px}.dsh-it-muted{color:var(--dsw-alias-label-tertiary)}.dsh-it-error{color:var(--dsw-alias-label-error)}.dsh-it-success{color:var(--dsw-alias-state-success-primary)}
      .dsh-it-result{box-sizing:border-box;max-width:760px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:12px 14px;background:var(--dsw-alias-bg-module-platform);display:flex;flex-direction:column;gap:10px}.dsh-it-result-head{font-size:14px}.dsh-it-result-head span{font-size:12px;color:var(--dsw-alias-label-tertiary)}.dsh-it-status-warn{color:#a76b00!important}.dsh-it-result-prompt{margin:0;max-height:54px;overflow:hidden;font-size:12px;color:var(--dsw-alias-label-secondary)}.dsh-it-result-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px}.dsh-it-result-item{min-width:0;display:flex;flex-direction:column;gap:6px}.dsh-it-result-image{box-sizing:border-box;width:100%;aspect-ratio:1;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;overflow:hidden;padding:0;background:var(--dsw-alias-bg-layer-1);cursor:zoom-in}.dsh-it-result-image img{display:block;width:100%;height:100%;object-fit:cover}.dsh-it-loading{display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary);font-size:12px}.dsh-it-result-actions{min-width:0}.dsh-it-result-actions code{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px}.dsh-it-running{display:flex;align-items:center;gap:7px;font-size:12px;color:var(--dsw-alias-label-tertiary)}.dsh-it-spinner{width:12px;height:12px;border:2px solid var(--dsw-alias-border-l3);border-top-color:var(--dsw-alias-brand-primary);border-radius:50%;animation:dsh-it-spin .9s linear infinite}@keyframes dsh-it-spin{to{transform:rotate(360deg)}}
      .dsh-it-overlay{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:32px;background:rgba(10,12,16,.84)}.dsh-it-overlay img{display:block;max-width:92vw;max-height:86vh;border-radius:8px}.dsh-it-close{position:absolute;top:16px;right:20px;width:34px;height:34px;border:0;border-radius:50%;background:rgba(255,255,255,.16);color:#fff;font-size:22px;cursor:pointer}
      @media(max-width:640px){.dsh-it-service-row{align-items:flex-start;flex-wrap:wrap;padding:9px 6px}.dsh-it-service-main{width:100%;flex-basis:100%;gap:6px}.dsh-it-service-actions{width:100%;flex-wrap:wrap}.dsh-it-editor{gap:10px;padding:8px 6px}.dsh-it-editor-head{gap:4px}.dsh-it-editor-head strong{font-size:12px;line-height:18px;overflow-wrap:anywhere}.dsh-it-back{flex:none;width:24px;height:28px}.dsh-it-label-row{align-items:flex-start;flex-direction:column;gap:2px}.dsh-it-input{padding:0 6px;font-size:12px}.dsh-it-editor-actions{align-items:stretch;flex-direction:column-reverse}.dsh-it-editor-actions>.dsh-it-button,.dsh-it-editor-actions>.dsh-it-primary{width:100%}.dsh-it-result-grid{grid-template-columns:minmax(0,1fr)}.dsh-it-card-body{padding:8px 4px}.dsh-it-card-head{gap:4px;padding:10px 6px}.dsh-it-card-title>span,.dsh-it-card-head>.dsh-it-badge{display:none}}
    `
    if (typeof document !== 'undefined') {
      const style = document.createElement('style'); style.textContent = css; style.dataset.plugin = 'dsh-image-tools'; document.head.appendChild(style)
    }

    const inject = ['slots', 'locale', 'connection', 'remote']
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register('settings.imageTools', { zh, en }), 'image-tools: locale')
      const connection = ctx.get('connection')
      const t = ctx.locale.bind('settings.imageTools')
      ctx.slots.inject('settings.plugin.item', () => ctx.slots.register({
        name: 'settings.plugin.item', id: 'image-tools', order: 30, locale: 'settings.imageTools',
        inject: () => ({ api: connection.api, remote: ctx.remote, t }),
      }, ImageToolsCard))
      registerToolViews(ctx)
    }
    exports.apply = apply
    exports.inject = inject
    exports.__test = { applyServiceType, attachmentUrlOf, createPresetProfile, imageAssetsOf, isValidUrl, keyRefOf, moveProfiles, normalizedState, opsForState, profileTypeOf, toolArgsOf, validateProfileDraft }
    return module.exports
  },
})
