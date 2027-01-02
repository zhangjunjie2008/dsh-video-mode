import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

globalThis.window = {
  __ModuleLoader__: {
    load(definition) {
      globalThis.__videoModeDefinition = definition
    },
  },
}
await import(`${pathToFileURL(join(import.meta.dirname, '..', 'client.js')).href}?test=client`)
const plugin = globalThis.__videoModeDefinition.factory((name) => {
  if (name === '@deepseek-ai/dsh-client-ui-primitives/client') return { Menu: () => null }
  if (name !== 'react') throw new Error(`unexpected module: ${name}`)
  return {
    createElement: () => null,
    useState: () => [],
    useEffect: () => {},
    useRef: () => ({}),
    Fragment: Symbol('fragment'),
  }
})
const { describeVideoUrl, douyinShareCaption, findVideoLink, insertVideoLink, normalizeParseLevel, PARSE_LEVEL_OPTIONS } = plugin.__test

test('the composer parse level offers auto, standard, dense and efficient', () => {
  assert.deepEqual(PARSE_LEVEL_OPTIONS.map((option) => option.value), ['auto', 'standard', 'dense', 'efficient'])
  assert.equal(normalizeParseLevel('dense'), 'dense')
  assert.equal(normalizeParseLevel('efficient'), 'efficient')
  assert.equal(normalizeParseLevel('ultra'), 'auto')
  assert.equal(normalizeParseLevel(undefined), 'auto')
  assert.equal(plugin.__test.uiLocales.zh.parseLevelDense, '精细')
  assert.equal(plugin.__test.uiLocales.en.parseLevelDense, 'Dense')
  assert.equal(plugin.__test.uiLocales.zh.parseLevelEfficient, '高效')
  assert.equal(plugin.__test.uiLocales.en.parseLevelEfficient, 'Efficient')
})

test('the login window settings have paired zh/en copy and close-the-window sign-in hints', () => {
  const { zh, en } = plugin.__test.uiLocales
  for (const key of [
    'loginWindowTitle', 'loginWindowDesc', 'loginBrowser', 'loginBrowserDesc',
    'loginBrowserEdge', 'loginBrowserChrome', 'loginProfileDir', 'loginProfileDirPlaceholder',
    'loginProfileDirHint', 'loginProfileDirSave', 'loginProfileDirSaved', 'loginProfileDirSame',
  ]) {
    assert.equal(typeof zh[key], 'string', `zh.${key}`)
    assert.ok(zh[key].length > 0, `zh.${key} is not empty`)
    assert.equal(typeof en[key], 'string', `en.${key}`)
    assert.ok(en[key].length > 0, `en.${key} is not empty`)
  }
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  assert.equal(zh.loginBrowser, '登录窗口浏览器')
  assert.equal(en.loginBrowser, 'Login window browser')
  assert.equal(zh.loginProfileDir, '登录 profile 目录')
  assert.equal(en.loginProfileDir, 'Login profile directory')
  assert.ok(zh.loginProfileDirHint.includes('留空 = 使用默认持久目录'))
  assert.ok(en.loginProfileDirHint.toLowerCase().includes('leave empty'))
  for (const key of ['xLoginHint', 'igLoginHint']) {
    assert.ok(zh[key].includes('会打开一个独立的浏览器窗口'))
    assert.ok(zh[key].includes('登录完成后关闭这个窗口'))
    assert.ok(zh[key].includes('显示 Cookie 明文'))
    assert.ok(en[key].includes('close the window'))
    assert.ok(en[key].toLowerCase().includes('never shown'))
    assert.ok(!/[\u4e00-\u9fff]/u.test(en[key]), `${key} en has no Chinese text`)
  }
  assert.equal(zh.loginBrowserEdge, 'Microsoft Edge')
  assert.equal(zh.loginBrowserChrome, 'Google Chrome')
})

test('the sign-in progress hints are paired zh/en and do not repeat the status line or the card copy', () => {
  const { zh, en } = plugin.__test.uiLocales
  for (const key of ['socialLoginActiveHint', 'douyinQrActiveHint']) {
    assert.equal(typeof zh[key], 'string', `zh.${key}`)
    assert.ok(zh[key].length > 0, `zh.${key} is not empty`)
    assert.equal(typeof en[key], 'string', `en.${key}`)
    assert.ok(en[key].length > 0, `en.${key} is not empty`)
    assert.ok(!/[\u4e00-\u9fff]/u.test(en[key]), `${key} en has no Chinese text`)
  }
  // While signing in, the status line says "close the window and the login is
  // read automatically"; the hint under it must not say that again.
  for (const key of ['xLoginWaiting', 'igLoginWaiting']) {
    assert.ok(zh[key].includes('关闭该窗口'), `${key} explains the close-the-window step`)
  }
  assert.ok(!zh.socialLoginActiveHint.includes('关闭'))
  assert.ok(!zh.socialLoginActiveHint.includes('自动读取'))
  assert.ok(!en.socialLoginActiveHint.toLowerCase().includes('close the window'))
  assert.ok(zh.socialLoginActiveHint.includes('验证码') && zh.socialLoginActiveHint.includes('Cookie'))
  // The Douyin QR window is already open while signing in, so the hint must
  // not talk about a window that "will open".
  assert.ok(!zh.douyinQrActiveHint.includes('会打开'))
  assert.ok(!en.douyinQrActiveHint.toLowerCase().includes('opens'))
  // The profile directory hint no longer repeats the "profile is kept so the
  // site remembers this device" sentence that the card description carries.
  assert.ok(zh.loginWindowDesc.includes('记住这台设备'))
  assert.ok(!zh.loginProfileDirHint.includes('记住这台设备'))
  assert.ok(en.loginWindowDesc.toLowerCase().includes('remembers this device'))
  assert.ok(!en.loginProfileDirHint.toLowerCase().includes('remembers this device'))
})

class FakeElement {}
globalThis.Element = FakeElement

test('the client module uses the public package identity', () => {
  assert.equal(globalThis.__videoModeDefinition.id, 'dsh-video-mode')
  const descriptors = plugin.__test.remoteDescriptors()
  assert.equal(descriptors.length, 29)
  assert.ok(descriptors.every((item) => item.id.startsWith('dsh-video-mode#videoMode/')))
  assert.ok(descriptors.some((item) => item.method === 'listDirectory'))
  assert.ok(descriptors.some((item) => item.method === 'openInFileManager'))
  for (const method of ['xLoginStart', 'xLoginPoll', 'xLoginCancel', 'xTest', 'xLogout', 'igLoginStart', 'igLoginPoll', 'igLoginCancel', 'igTest', 'igLogout']) {
    const descriptor = descriptors.find((item) => item.method === method)
    assert.ok(descriptor, `${method} is mounted`)
    assert.equal(descriptor.parameters.length, 0, `${method} takes no arguments`)
  }
  assert.ok(plugin.inject.includes('uiWorkspace'))
})

test('the folder picker uses DSH built-ins: desktop bridge first, then uiWorkspace.pickDirectory', async () => {
  const { pickHostDirectory } = plugin.__test
  const calls = []
  const fakeHost = {
    __DSH_DIRECTORY_PICKER__: {
      pick: async () => {
        calls.push('desktop')
        return 'D:\\picked'
      },
    },
  }
  const ctx = {
    uiWorkspace: {
      pickDirectory: async () => {
        calls.push('workspace')
        return 'C:\\ws'
      },
    },
    get: () => undefined,
  }
  assert.equal(await pickHostDirectory(ctx, fakeHost), 'D:\\picked')
  assert.deepEqual(calls, ['desktop'])

  const calls2 = []
  const ctx2 = {
    get: (name) => name === 'uiWorkspace'
      ? {
          pickDirectory: async () => {
            calls2.push('workspace')
            return null
          },
        }
      : undefined,
  }
  assert.equal(await pickHostDirectory(ctx2, {}), null)
  assert.deepEqual(calls2, ['workspace'])

  await assert.rejects(() => pickHostDirectory({ get: () => undefined }, {}), /directory picker unavailable/u)
})

test('the client previews DeepSeek preset rates without waiting for a probe', () => {
  const { formatRate, modelPricePreview, speechPricePreview } = plugin.__test
  assert.equal(formatRate(0.0065), '0.0065')
  assert.equal(formatRate(2), '2')
  assert.equal(formatRate(4.5), '4.5')
  const peak = modelPricePreview(
    { modelPricingPreset: 'deepseek-flash-auto' },
    new Date('2026-12-28T02:00:00Z'),
  )
  assert.equal(peak.price, 2)
  assert.equal(peak.peak, true)
  const offpeak = modelPricePreview(
    { modelPricingPreset: 'deepseek-flash-auto' },
    new Date('2026-12-28T12:00:00Z'),
  )
  assert.equal(offpeak.price, 1)
  assert.equal(offpeak.peak, false)

  const deepseek = speechPricePreview(
    { speechPricingPreset: 'auto' },
    { available: true, selection: { providerId: 'deepseek-asr' }, providers: [] },
  )
  assert.equal(deepseek.price, 0.0065)
  assert.equal(deepseek.labelKey, 'priceSpeechDeepSeekPromo')
  const local = speechPricePreview(
    { speechPricingPreset: 'auto' },
    { available: true, selection: { providerId: 'sensevoice-local' }, providers: [] },
  )
  assert.equal(local.price, 0)
  assert.equal(local.labelKey, 'priceSpeechLocalFree')
})

function makeEvent(text) {
  const target = new FakeElement()
  target.closest = (selector) =>
    selector === '[data-composer-input]'
      ? {
          closest: (next) => (next === '[data-composer-session]' ? { getAttribute: () => 's1' } : null),
        }
      : null
  return {
    defaultPrevented: false,
    isComposing: false,
    target,
    stopped: false,
    clipboardData: {
      files: [],
      items: [{ kind: 'string' }],
      getData: (type) => (type === 'text/plain' ? text : ''),
    },
    preventDefault() {
      this.defaultPrevented = true
    },
    stopPropagation() {
      this.stopped = true
    },
  }
}

function createShell({ initial = '', quoteSupported = true } = {}) {
  let text = initial
  let selection = initial === '' ? null : { start: initial.length, end: initial.length }
  let rev = 0
  const calls = []
  const shell = {
    snapshot: { phase: 'plain' },
    get projection() {
      return { detectText: text, selection }
    },
    canInsertReferences: () => true,
    get rev() {
      return rev
    },
    insertQuote(quote, summary) {
      calls.push({ type: 'quote', quote, summary })
      if (!quoteSupported) return false
      const at = selection?.end ?? text.length
      text = `${text.slice(0, at)}> ${quote} ${text.slice(at)}`
      selection = { start: at + quote.length + 3, end: at + quote.length + 3 }
      rev += 1
      return true
    },
    paste(chunk) {
      calls.push({ type: 'paste', text: chunk })
      const at = selection?.end ?? text.length
      text = text.slice(0, at) + chunk + text.slice(at)
      selection = { start: at + chunk.length, end: at + chunk.length }
      rev += 1
    },
    insertReference(reference, span) {
      calls.push({ type: 'reference', reference, span })
      if (span.draftRev !== rev) return false
      if (text.slice(span.start, span.end) !== reference.clipboardText) return false
      const chip = `[${reference.label}]`
      text = text.slice(0, span.start) + chip + text.slice(span.end)
      selection = { start: span.start + chip.length, end: span.start + chip.length }
      rev += 1
      return true
    },
    focus() {
      calls.push({ type: 'focus' })
    },
    get text() {
      return text
    },
    calls,
  }
  return shell
}

function createContext(shell, preset = 'video') {
  return {
    sessions: {
      binding(id) {
        assert.equal(id, 's1')
        return {
          session: {
            projections: {
              faceOf(name) {
                assert.equal(name, 'agentPreset')
                return { getSnapshot: () => preset }
              },
            },
          },
        }
      },
    },
    conversation: { input: { shell: () => shell } },
  }
}

test('video URLs are described without converting arbitrary page links', () => {
  assert.equal(describeVideoUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=2').platform, 'bilibili')
  assert.equal(describeVideoUrl('https://v.douyin.com/iVxKNYeE1lo/').platform, 'douyin')
  assert.equal(describeVideoUrl('https://www.douyin.com/note/1234567890123456789'), undefined)
  assert.equal(describeVideoUrl('https://example.com/article'), undefined)
  assert.equal(findVideoLink('看看这个 https://v.douyin.com/iVxKNYeE1lo/。').id, 'iVxKNYeE1lo')
})

test('only Douyin share copy becomes a quote; plain links and manual comments do not', () => {
  const sample =
    '5.69 一个月前，我还被 AI 使得团团转。 https://v.douyin.com/iVxKNYeE1lo/ 复制此链接，打开 Dou音搜索，直接观看视频！'
  const caption = douyinShareCaption(sample, findVideoLink(sample))
  assert.ok(caption)
  assert.equal(caption.summary.label, '抖音文案')
  assert.ok(!caption.text.includes('v.douyin.com'))
  assert.equal(douyinShareCaption('https://v.douyin.com/iVxKNYeE1lo/', findVideoLink('https://v.douyin.com/iVxKNYeE1lo/')), undefined)
  const manual = '这是我自己写的说明 https://v.douyin.com/iVxKNYeE1lo/'
  assert.equal(douyinShareCaption(manual, findVideoLink(manual)), undefined)
})

test('Douyin share paste inserts a native quote followed by the video chip', () => {
  const sample =
    '5.69 一个月前，我还被 AI 使得团团转。 https://v.douyin.com/iVxKNYeE1lo/ 复制此链接，打开 Dou音搜索，直接观看视频！'
  const link = findVideoLink(sample)
  const caption = douyinShareCaption(sample, link)
  const shell = createShell()
  const event = makeEvent(sample)
  insertVideoLink(createContext(shell), event)
  assert.equal(event.defaultPrevented, true)
  assert.equal(event.stopped, true)
  assert.deepEqual(shell.calls.map((call) => call.type), ['quote', 'paste', 'reference', 'focus'])
  assert.equal(shell.calls[0].quote, caption.text)
  assert.equal(shell.calls[0].summary.label, '抖音文案')
  assert.equal(shell.calls[1].text, link.raw)
  assert.equal(shell.calls[2].reference.source, 'video-link')
  assert.equal(shell.text, `> ${caption.text} [抖音短链 · ${link.id}]`)
})

test('plain URL paste and the fallback path keep the original chip conversion', () => {
  const plain = 'https://v.douyin.com/iVxKNYeE1lo/'
  const shell = createShell()
  insertVideoLink(createContext(shell), makeEvent(plain))
  assert.deepEqual(shell.calls.map((call) => call.type), ['paste', 'reference', 'focus'])
  assert.equal(shell.calls[0].text, plain)
  assert.ok(!shell.text.startsWith('> '))

  const sample =
    '5.69 一个月前，我还被 AI 使得团团转。 https://v.douyin.com/iVxKNYeE1lo/ 复制此链接，打开 Dou音搜索，直接观看视频！'
  const fallbackShell = createShell({ quoteSupported: false })
  insertVideoLink(createContext(fallbackShell), makeEvent(sample))
  assert.deepEqual(fallbackShell.calls.map((call) => call.type), ['quote', 'paste', 'reference', 'focus'])
  assert.equal(fallbackShell.calls[1].text, sample)
  assert.match(fallbackShell.text, /复制此链接/u)
})

test('standard mode does not intercept paste', () => {
  const standardShell = createShell()
  const event = makeEvent('https://v.douyin.com/iVxKNYeE1lo/')
  insertVideoLink(createContext(standardShell, 'standard'), event)
  assert.deepEqual(standardShell.calls, [])
  assert.equal(event.defaultPrevented, false)
})
