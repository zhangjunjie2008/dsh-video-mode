import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

// A minimal React stand-in so the settings component can be rendered and
// driven in Node: elements are plain { type, props } trees, hooks are stored
// per mounted instance, and state setters mark the instance for a re-render.
function createReactMock() {
  const Fragment = Symbol('fragment')
  let current = null
  const hooks = {
    useState(initial) {
      if (current === null) throw new Error('hook used outside of a mounted component')
      const instance = current
      const index = instance.index++
      if (!(index in instance.hooks)) {
        instance.hooks[index] = typeof initial === 'function' ? initial() : initial
      }
      const set = (value) => {
        const next = typeof value === 'function' ? value(instance.hooks[index]) : value
        if (!Object.is(next, instance.hooks[index])) {
          instance.hooks[index] = next
          instance.dirty = true
        }
      }
      return [instance.hooks[index], set]
    },
    useRef(initial) {
      if (current === null) throw new Error('hook used outside of a mounted component')
      const instance = current
      const index = instance.index++
      if (!(index in instance.hooks)) instance.hooks[index] = { current: initial }
      return instance.hooks[index]
    },
    useEffect(effect, deps) {
      if (current === null) throw new Error('hook used outside of a mounted component')
      const instance = current
      const index = instance.index++
      const previous = instance.hooks[index]
      const changed = previous === undefined
        || deps === undefined
        || deps.some((value, position) => !Object.is(value, previous.deps[position]))
      instance.hooks[index] = { deps, cleanup: previous?.cleanup }
      if (changed) {
        instance.effects.push(() => {
          previous?.cleanup?.()
          instance.hooks[index].cleanup = effect()
        })
      }
    },
  }
  return {
    Fragment,
    ...hooks,
    createElement(type, props, ...children) {
      return { type, props: { ...(props ?? {}), children } }
    },
    mount(Component, props) {
      const instance = { hooks: [], index: 0, effects: [], dirty: false, tree: null }
      instance.render = () => {
        instance.index = 0
        instance.effects = []
        current = instance
        instance.tree = Component(props)
        current = null
        for (const effect of instance.effects) effect()
        instance.dirty = false
        return instance.tree
      }
      instance.settle = async () => {
        instance.render()
        for (let round = 0; round < 50; round += 1) {
          await new Promise((resolve) => setImmediate(resolve))
          if (!instance.dirty) return instance.tree
          instance.render()
        }
        throw new Error('component did not settle')
      }
      instance.unmount = () => {
        for (const hook of instance.hooks) hook?.cleanup?.()
      }
      return instance
    },
  }
}

function nodes(React, node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (Array.isArray(node)) {
    for (const child of node) nodes(React, child, out)
    return out
  }
  if (typeof node !== 'object') return out
  if (typeof node.type === 'function') return nodes(React, node.type(node.props), out)
  if (node.type === React.Fragment) return nodes(React, node.props.children, out)
  out.push(node)
  return nodes(React, node.props.children, out)
}

function text(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (Array.isArray(node)) return node.map(text).join('')
  if (typeof node !== 'object') return String(node)
  return text(node.props?.children)
}

function mountSettings(React, plugin, api) {
  const zh = plugin.__test.uiLocales.zh
  const t = (key) => zh[key] ?? key
  const instance = React.mount(plugin.__test.VideoSettingsSection, { api, t, pickDirectory: () => null })
  const dom = () => nodes(React, instance.tree)
  const cards = () => dom().filter((node) => node.props.className === 'dsh-vm-account')
  const card = (title) => cards().find((node) => text(node).startsWith(title))
  const badge = (title) => text(nodes(React, card(title)).find((node) => typeof node.props.className === 'string' && node.props.className.startsWith('dsh-vm-badge')))
  const buttons = (title) => nodes(React, card(title)).filter((node) => node.type === 'button')
  const button = (title, label) => buttons(title).find((node) => text(node) === label)
  const metaValue = (title, label) => {
    const row = nodes(React, card(title)).find((node) => node.props.className === 'dsh-vm-account-meta-row' && text(node).startsWith(label))
    return row === undefined ? undefined : text(nodes(React, row).find((node) => node.props.className === 'dsh-vm-account-meta-value'))
  }
  const click = async (label, title = 'X (Twitter)') => {
    const target = button(title, label)
    assert.ok(target, `button "${label}" is rendered on the ${title} card`)
    await target.props.onClick()
    await instance.settle()
  }
  const banners = () => dom().filter((node) => /^dsh-vm-banner( |$)/.test(node.props.className ?? ''))
  // Action feedback banners carry a dismiss button; the static ASR hint in the
  // viewing section uses the same styles without one and is not feedback.
  const feedbackBanners = () => banners().filter((node) => nodes(React, node).some((child) => child.type === 'button'))
  const sections = () => dom().filter((node) => node.type === 'section')
  const accountsSection = () => sections().find((node) => text(nodes(React, node.props.children)[0]).startsWith(zh.accountsTitle))
  // Feedback banners render under the "Platform accounts" heading: the one
  // matching banner lives inside the accounts section, after the section head
  // and before the first account card, and it is the only banner on the page.
  const bannerUnderAccountsHeading = (kind, fragment) => {
    const matches = banners().filter((node) => node.props.className === `dsh-vm-banner ${kind}` && text(node).includes(fragment))
    assert.equal(matches.length, 1, `exactly one ${kind} banner mentioning "${fragment}" is rendered`)
    assert.equal(feedbackBanners().length, 1, 'the banner is not duplicated elsewhere on the page')
    const section = accountsSection()
    assert.ok(section, 'the accounts section is rendered')
    const inside = nodes(React, section)
    const bannerIndex = inside.indexOf(matches[0])
    const headIndex = inside.findIndex((node) => node.props.className === 'dsh-vm-section-head')
    const cardIndex = inside.findIndex((node) => node.props.className === 'dsh-vm-account')
    assert.ok(headIndex >= 0 && bannerIndex > headIndex, 'the banner comes after the accounts section head')
    assert.ok(cardIndex > bannerIndex, 'the banner comes before the first account card')
    return matches[0]
  }
  const occurrences = (haystack, needle) => haystack.split(needle).length - 1
  return { instance, dom, card, badge, buttons, button, metaValue, click, banners, feedbackBanners, sections, accountsSection, bannerUnderAccountsHeading, occurrences }
}

globalThis.window = {
  __ModuleLoader__: {
    load(definition) {
      globalThis.__videoModeAccountDefinition = definition
    },
  },
}
globalThis.Element = class {}
await import(`${pathToFileURL(join(import.meta.dirname, '..', 'client.js')).href}?test=client-accounts`)
const React = createReactMock()
const plugin = globalThis.__videoModeAccountDefinition.factory((name) => {
  if (name === '@deepseek-ai/dsh-client-ui-primitives/client') return { Menu: () => null }
  if (name !== 'react') throw new Error(`unexpected module: ${name}`)
  return React
})
const { socialAccountView, VideoSettingsSection } = plugin.__test

function snapshotWith(accounts = {}, settings = {}) {
  return {
    settings: {
      parseLevel: 'auto', framesPerBatch: 12, density: 'auto', transcribeMode: 'auto',
      comments: false, danmaku: false, downloadDir: 'D:\\downloads',
      loginBrowser: 'edge', loginProfileDir: 'D:\\default-profile',
      ...settings,
    },
    accounts: {
      bilibili: { configured: false, account: { name: '', uid: '' }, cookieFields: 0, updatedAt: '' },
      douyin: { configured: false, account: { name: '', uid: '' }, cookieFields: 0, updatedAt: '' },
      ...accounts,
    },
    library: { dir: 'D:\\library', count: 0, notesCount: 0, bytes: 0, videos: [] },
    speech: { available: false, providers: [], selection: null },
    desktop: { enabled: false },
    files: { settings: 'settings.json', library: 'D:\\library' },
  }
}

function createApi(overrides = {}) {
  const calls = []
  const record = (name) => (...args) => {
    calls.push({ name, args })
    const handler = overrides[name]
    return typeof handler === 'function' ? handler(...args) : Promise.resolve({ ok: true })
  }
  const api = {}
  for (const method of ['snapshot', 'bilibiliQrStart', 'bilibiliQrPoll', 'bilibiliTest', 'bilibiliLogout', 'douyinQrStart', 'douyinQrPoll', 'douyinQrCancel', 'douyinTest', 'douyinLogout', 'xLoginStart', 'xLoginPoll', 'xLoginCancel', 'xTest', 'xLogout', 'igLoginStart', 'igLoginPoll', 'igLoginCancel', 'igTest', 'igLogout', 'updateSettings', 'diagnoseLink', 'clearCache', 'exportNotes', 'listDirectory', 'openInFileManager', 'desktopTest', 'setAsrProvider', 'migrateLibrary']) {
    api[method] = record(method)
  }
  return { api, calls }
}

test('socialAccountView merges the Host snapshot with session results', () => {
  const snapshot = { configured: true, account: { name: 'alice', uid: '1' }, cookieFields: 3, updatedAt: '2026-01-01T00:00:00.000Z' }
  assert.deepEqual(socialAccountView(snapshot, undefined), {
    configured: true, account: { name: 'alice', uid: '1' }, cookieFields: 3, updatedAt: '2026-01-01T00:00:00.000Z',
  })
  assert.deepEqual(socialAccountView(undefined, undefined), {
    configured: false, account: { name: '', uid: '' }, cookieFields: 0, updatedAt: '',
  })
  assert.deepEqual(socialAccountView('garbage', 42), {
    configured: false, account: { name: '', uid: '' }, cookieFields: 0, updatedAt: '',
  })
  // A session result (confirmed poll, test, logout) is more recent than the snapshot and wins.
  assert.deepEqual(socialAccountView(snapshot, { configured: false, account: { name: '', uid: '' }, cookieFields: 0, updatedAt: '' }), {
    configured: false, account: { name: '', uid: '' }, cookieFields: 0, updatedAt: '',
  })
  assert.deepEqual(socialAccountView(undefined, { configured: true, account: { name: 'bob', uid: '2' }, cookieFields: 5 }), {
    configured: true, account: { name: 'bob', uid: '2' }, cookieFields: 5, updatedAt: '',
  })
})

test('the X card walks from not signed in through signing in to signed in, then back on sign-out', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const polls = [
    { ok: true, status: 'waiting', browser: 'edge' },
    { ok: true, status: 'verifying', message: '已检测到登录，正在等待 X 账号接口确认…' },
    { ok: true, status: 'confirmed', verified: true, message: 'X 登录成功', account: { name: 'alice', uid: '42' }, cookieFields: 5 },
  ]
  const { api, calls } = createApi({
    snapshot: () => Promise.resolve(snapshotWith()),
    xLoginStart: () => Promise.resolve({ ok: true, status: 'waiting', browser: 'edge' }),
    xLoginPoll: () => Promise.resolve(polls.shift() ?? { ok: false, status: 'idle', message: 'idle' }),
    xLogout: () => Promise.resolve({ ok: true, message: '已清除 X Cookie' }),
  })
  const view = mountSettings(React, plugin, api)
  await view.instance.settle()

  // Not signed in: badge, sign-in button, hint. No account rows or test / sign-out actions.
  assert.equal(view.badge('X (Twitter)'), '还没有登录')
  assert.ok(view.button('X (Twitter)', '登录'))
  assert.equal(view.button('X (Twitter)', '退出登录'), undefined)
  assert.equal(view.metaValue('X (Twitter)', '账号'), undefined)
  assert.ok(text(view.card('X (Twitter)')).includes('会打开一个独立的浏览器窗口'))
  // Instagram card sits next to it with its own copy.
  assert.equal(view.badge('Instagram'), '还没有登录')
  assert.ok(text(view.card('Instagram')).includes('Instagram 自己的登录页'))

  // Sign in: the Host opens the login window and the card enters the signing-in state.
  await view.click('登录')
  assert.deepEqual(calls.filter((call) => call.name === 'xLoginStart').length, 1)
  assert.equal(view.badge('X (Twitter)'), '登录中…')
  const signingIn = text(view.card('X (Twitter)'))
  assert.ok(signingIn.includes('登录窗口已打开，请在窗口中登录 X'))
  // The long "a separate window will open / close it to save" paragraph is
  // not repeated under the status box; only the captcha / Cookie note stays.
  assert.ok(!signingIn.includes('会打开一个独立的浏览器窗口'))
  assert.ok(!signingIn.includes('登录完成后关闭这个窗口'))
  assert.equal(view.occurrences(signingIn, '自动读取'), 1)
  assert.ok(signingIn.includes('不会绕过验证码'))
  assert.equal(view.button('X (Twitter)', '登录'), undefined)
  assert.ok(view.button('X (Twitter)', '取消登录'))
  // The Instagram card is unaffected.
  assert.equal(view.badge('Instagram'), '还没有登录')

  // Polling: waiting keeps the signing-in state, verifying shows the Host message.
  t.mock.timers.tick(2000)
  await view.instance.settle()
  assert.equal(calls.filter((call) => call.name === 'xLoginPoll').length, 1)
  assert.equal(view.badge('X (Twitter)'), '登录中…')
  t.mock.timers.tick(2000)
  await view.instance.settle()
  assert.ok(text(view.card('X (Twitter)')).includes('正在等待 X 账号接口确认'))

  // Confirmed: the card shows the account name, cookie field count and test / sign-out actions.
  t.mock.timers.tick(2000)
  await view.instance.settle()
  assert.equal(view.badge('X (Twitter)'), '已登录')
  assert.equal(view.metaValue('X (Twitter)', '账号'), 'alice')
  assert.equal(view.metaValue('X (Twitter)', 'UID'), '42')
  assert.equal(view.metaValue('X (Twitter)', 'Cookie 字段数'), '5')
  assert.ok(view.metaValue('X (Twitter)', '更新时间'))
  assert.equal(view.button('X (Twitter)', '取消登录'), undefined)
  assert.ok(view.button('X (Twitter)', '重新登录'))
  assert.ok(view.button('X (Twitter)', '测试连接'))
  assert.ok(view.button('X (Twitter)', '退出登录'))
  view.bannerUnderAccountsHeading('ok', 'X 登录成功')
  // Back to not signed in, the full sign-in explanation is shown again.
  assert.equal(view.occurrences(text(view.card('X (Twitter)')), '会打开一个独立的浏览器窗口'), 1)
  // The poll loop stops once the login is confirmed.
  t.mock.timers.tick(6000)
  await view.instance.settle()
  assert.equal(calls.filter((call) => call.name === 'xLoginPoll').length, 3)

  // Sign-out: the Host credential is removed and the card resets to not signed in.
  await view.click('退出登录')
  assert.deepEqual(calls.filter((call) => call.name === 'xLogout').length, 1)
  assert.equal(view.badge('X (Twitter)'), '还没有登录')
  assert.equal(view.metaValue('X (Twitter)', '账号'), undefined)
  assert.equal(view.button('X (Twitter)', '测试连接'), undefined)
  assert.equal(view.button('X (Twitter)', '退出登录'), undefined)
  assert.ok(view.button('X (Twitter)', '登录'))
  view.instance.unmount()
})

test('a test connection after signing in keeps the cookie field count and refreshes the account name', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { api, calls } = createApi({
    snapshot: () => Promise.resolve(snapshotWith()),
    xLoginStart: () => Promise.resolve({ ok: true, status: 'waiting', browser: 'edge' }),
    xLoginPoll: () => Promise.resolve({ ok: true, status: 'confirmed', verified: true, message: 'X 登录成功', account: { name: 'alice', uid: '42' }, cookieFields: 5 }),
    xTest: () => Promise.resolve({ ok: true, message: 'X Cookie 可用', account: { name: 'alice_renamed', uid: '42' } }),
  })
  const view = mountSettings(React, plugin, api)
  await view.instance.settle()
  await view.click('登录')
  t.mock.timers.tick(2000)
  await view.instance.settle()
  assert.equal(view.metaValue('X (Twitter)', 'Cookie 字段数'), '5')

  await view.click('测试连接')
  assert.equal(calls.filter((call) => call.name === 'xTest').length, 1)
  assert.equal(view.badge('X (Twitter)'), '已登录')
  assert.equal(view.metaValue('X (Twitter)', '账号'), 'alice_renamed')
  assert.equal(view.metaValue('X (Twitter)', 'Cookie 字段数'), '5')
  view.bannerUnderAccountsHeading('ok', 'X Cookie 可用')
  view.instance.unmount()
})

test('cancelling the login, a failed start and a failed poll all return the card to not signed in', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let pollResult = { ok: true, status: 'waiting' }
  const { api, calls } = createApi({
    snapshot: () => Promise.resolve(snapshotWith()),
    igLoginStart: () => Promise.resolve({ ok: true, status: 'waiting', browser: 'edge' }),
    igLoginPoll: () => Promise.resolve(pollResult),
    igLoginCancel: () => Promise.resolve({ ok: true, status: 'cancelled', message: '已取消 Instagram 登录' }),
  })
  const view = mountSettings(React, plugin, api)
  await view.instance.settle()

  // Cancel from the signing-in state.
  await view.click('登录', 'Instagram')
  assert.equal(view.badge('Instagram'), '登录中…')
  t.mock.timers.tick(2000)
  await view.instance.settle()
  assert.equal(view.badge('Instagram'), '登录中…')
  await view.click('取消登录', 'Instagram')
  assert.equal(view.badge('Instagram'), '还没有登录')
  assert.ok(view.button('Instagram', '登录'))
  t.mock.timers.tick(6000)
  await view.instance.settle()
  assert.equal(calls.filter((call) => call.name === 'igLoginPoll').length, 1)

  // A poll error (for example the Host restarted and lost the login window) ends the flow with the Host message.
  pollResult = { ok: false, status: 'idle', message: '当前没有正在进行的 Instagram 登录' }
  await view.click('登录', 'Instagram')
  t.mock.timers.tick(2000)
  await view.instance.settle()
  assert.equal(view.badge('Instagram'), '还没有登录')
  view.bannerUnderAccountsHeading('error', '当前没有正在进行的 Instagram 登录')
  view.instance.unmount()
})

test('the settings page reports a failed login start and cancels login windows on unmount', async () => {
  const { api, calls } = createApi({
    snapshot: () => Promise.resolve(snapshotWith()),
    xLoginStart: () => Promise.resolve({ ok: false, message: '未找到可用的浏览器' }),
  })
  const view = mountSettings(React, plugin, api)
  await view.instance.settle()
  await view.click('登录')
  assert.equal(view.badge('X (Twitter)'), '还没有登录')
  view.bannerUnderAccountsHeading('error', '未找到可用的浏览器')
  assert.equal(calls.filter((call) => call.name === 'xLoginPoll').length, 0)

  view.instance.unmount()
  const unmountNames = calls.map((call) => call.name)
  assert.ok(unmountNames.includes('xLoginCancel'))
  assert.ok(unmountNames.includes('igLoginCancel'))
  assert.ok(unmountNames.includes('douyinQrCancel'))
})

test('the login window card edits loginBrowser and loginProfileDir through updateSettings', async () => {
  const defaultProfileDir = 'C:\\Users\\demo\\AppData\\Local\\dsh-video-mode\\login-profile'
  let currentSettings = {
    parseLevel: 'auto', framesPerBatch: 12, density: 'auto', transcribeMode: 'auto',
    comments: false, danmaku: false, downloadDir: 'D:\\downloads',
    loginBrowser: 'chrome', loginProfileDir: 'D:\\profiles\\x',
  }
  const baseSnapshot = snapshotWith({}, currentSettings)
  const patches = []
  const { api } = createApi({
    snapshot: () => Promise.resolve({ ...baseSnapshot, settings: currentSettings }),
    updateSettings: (patch) => {
      patches.push(patch)
      currentSettings = { ...currentSettings, ...patch }
      if (currentSettings.loginProfileDir === '' || currentSettings.loginProfileDir === null) {
        currentSettings = { ...currentSettings, loginProfileDir: defaultProfileDir }
      }
      return Promise.resolve(currentSettings)
    },
  })
  const view = mountSettings(React, plugin, api)
  await view.instance.settle()

  const select = view.dom().find((node) => node.type === 'select' && node.props['aria-label'] === '登录窗口浏览器')
  assert.ok(select, 'the login window browser dropdown is rendered')
  assert.equal(select.props.value, 'chrome')
  const optionLabels = nodes(React, select).filter((node) => node.type === 'option').map((node) => text(node))
  assert.deepEqual(optionLabels, ['Microsoft Edge', 'Google Chrome'])

  select.props.onChange({ target: { value: 'edge' } })
  await view.instance.settle()
  assert.deepEqual(patches.at(-1), { loginBrowser: 'edge' })

  const inputFinder = () => view.dom().find((node) => node.type === 'input' && node.props.id === 'dsh-vm-login-profile-dir')
  let input = inputFinder()
  assert.ok(input, 'the login profile directory input is rendered')
  assert.equal(input.props.value, 'D:\\profiles\\x')
  assert.ok(text(view.dom().find((node) => node.props?.className === 'dsh-vm-hint' && text(node).includes('留空 = 使用默认持久目录'))))

  input.props.onChange({ target: { value: 'D:\\profiles\\custom' } })
  await view.instance.settle()
  const saveFinder = () => view.dom().find((node) => node.type === 'button' && text(node) === '保存 profile 目录')
  assert.equal(saveFinder().props.disabled, false)
  await saveFinder().props.onClick()
  await view.instance.settle()
  assert.deepEqual(patches.at(-1), { loginProfileDir: 'D:\\profiles\\custom' })
  assert.equal(inputFinder().props.value, 'D:\\profiles\\custom')

  // Leaving the field empty saves '' so the Host falls back to the default persistent directory.
  input = inputFinder()
  input.props.onChange({ target: { value: '' } })
  await view.instance.settle()
  await saveFinder().props.onClick()
  await view.instance.settle()
  assert.deepEqual(patches.at(-1), { loginProfileDir: '' })
  assert.equal(inputFinder().props.value, defaultProfileDir)
  view.bannerUnderAccountsHeading('ok', '登录 profile 目录已更新')
  view.instance.unmount()
})

test('the Douyin card swaps the "a window will open" hint for a short note while the QR window is open', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { api } = createApi({ snapshot: () => Promise.resolve(snapshotWith()) })
  const view = mountSettings(React, plugin, api)
  await view.instance.settle()
  assert.ok(text(view.card('抖音')).includes('会打开一个独立的 Edge 扫码窗口'))

  await view.click('抖音扫码登录', '抖音')
  assert.equal(view.badge('抖音'), '登录中…')
  const scanning = text(view.card('抖音'))
  assert.ok(scanning.includes(plugin.__test.uiLocales.zh.douyinQrWaiting))
  assert.ok(!scanning.includes('会打开一个独立的 Edge 扫码窗口'))
  assert.ok(scanning.includes('若窗口要求二次验证'))
  view.instance.unmount()
})

test('feedback from other sections and from a failed load is still visible', async () => {
  // A non-account action (exporting notes) fails: the error banner is still
  // rendered, once, under the accounts heading.
  const { api } = createApi({
    snapshot: () => Promise.resolve(snapshotWith()),
    exportNotes: () => Promise.reject(new Error('disk full')),
  })
  const view = mountSettings(React, plugin, api)
  await view.instance.settle()
  const exportButton = view.dom().find((node) => node.type === 'button' && text(node) === '导出笔记')
  assert.ok(exportButton, 'the export button is rendered')
  await exportButton.props.onClick()
  await view.instance.settle()
  assert.ok(view.sections().length > 1, 'the settings sections are rendered')
  view.bannerUnderAccountsHeading('error', '导出失败：disk full')
  view.instance.unmount()

  // Before the snapshot loads there is no accounts section, so a load error
  // stays at the top of the page instead of disappearing.
  const broken = createApi({ snapshot: () => Promise.reject(new Error('offline')) })
  const fallback = mountSettings(React, plugin, broken.api)
  await fallback.instance.settle()
  assert.equal(fallback.sections().length, 0)
  assert.equal(fallback.feedbackBanners().length, 1)
  assert.ok(text(fallback.feedbackBanners()[0]).includes('设置加载失败：offline'))
  const page = fallback.dom()
  const bannerIndex = page.indexOf(fallback.feedbackBanners()[0])
  const headIndex = page.findIndex((node) => node.props.className === 'dsh-vm-head')
  const cardIndex = page.findIndex((node) => typeof node.props.className === 'string' && node.props.className.includes('dsh-vm-card'))
  assert.ok(headIndex >= 0 && bannerIndex > headIndex && cardIndex > bannerIndex, 'the load error sits between the header and the retry card')
  fallback.instance.unmount()
})
