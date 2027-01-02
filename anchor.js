/**
 * Video mode Host service and Client-module anchor.
 *
 * The actual watch_video/video_notes tools stay inside the video preset. This
 * top-level row exposes the settings/account operations used by the Web
 * settings page and makes the package discoverable as a Client module.
 */
import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BILIBILI_CREDENTIAL,
  DOUYIN_CREDENTIAL,
  INSTAGRAM_CREDENTIAL,
  X_CREDENTIAL,
  bilibiliQrPoll,
  bilibiliQrStart,
  cookieHeaderFrom,
  fetchBilibiliAccount,
  fetchDouyinAccount,
  fetchInstagramAccount,
  fetchXAccount,
  validateDouyinCookie,
  validateInstagramCookie,
  validateXCookie,
} from './accounts.js'
import { agentDesktopStatus, probeAgentDesktop } from './desktop.js'
import { listHostDirectory, openDirectoryOnHost } from './dir-browser.js'
import { DouyinBrowserLogin, createSocialBrowserLogin, readLoginWindowSettings } from './douyin-login.js'
import { migrateLibraryData, normalizeLibraryDir, prepareDownloadDirectory, prepareLibraryDirectory } from './library-dir.js'
import { exportNotesFile } from './notes-export.js'
import { SETTINGS_FILE, VideoSettingsStore, validateSettingsPatch } from './settings-store.js'
import { LIBRARY_ROOT, diagnoseVideoLink, listVideoLibrary, setLibraryRoot } from './watch-core.js?v=1.22.1'

export const inject = ['credentials']

const EMPTY_ACCOUNT = Object.freeze({ name: '', uid: '' })

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function accountOf(value) {
  if (!isObject(value)) return { ...EMPTY_ACCOUNT }
  return {
    name: typeof value.name === 'string' ? value.name : '',
    uid: typeof value.uid === 'string' ? value.uid : String(value.uid ?? ''),
  }
}

async function readRecord(credentials, key) {
  try {
    return await credentials.readRecord(key)
  } catch {
    return undefined
  }
}

function recordPayload(record) {
  return isObject(record?.payload) ? record.payload : {}
}

function bilibiliRecordState(record) {
  const payload = recordPayload(record)
  const cookies = isObject(payload.cookies) ? payload.cookies : {}
  return {
    configured: typeof cookies.SESSDATA === 'string' && cookies.SESSDATA !== '',
    account: accountOf(payload.account),
    updatedAt: typeof payload.updatedAt === 'string' ? payload.updatedAt : '',
    cookieFields: Object.keys(cookies).length,
  }
}

function douyinRecordState(record) {
  const payload = recordPayload(record)
  const cookie = typeof payload.cookie === 'string' ? payload.cookie : ''
  const names = Array.isArray(payload.cookieNames)
    ? payload.cookieNames.filter((name) => typeof name === 'string')
    : []
  return {
    configured: cookie !== '',
    account: accountOf(payload.account),
    updatedAt: typeof payload.updatedAt === 'string' ? payload.updatedAt : '',
    cookieFields: names.length,
  }
}

function socialRecordState(record) {
  const payload = recordPayload(record)
  const cookie = typeof payload.cookie === 'string' ? payload.cookie : ''
  const names = Array.isArray(payload.cookieNames)
    ? payload.cookieNames.filter((name) => typeof name === 'string')
    : []
  return {
    configured: cookie !== '',
    account: accountOf(payload.account),
    updatedAt: typeof payload.updatedAt === 'string' ? payload.updatedAt : '',
    cookieFields: names.length,
  }
}

async function directoryBytes(path) {
  let total = 0
  let entries
  try {
    entries = await readdir(path, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    const full = join(path, entry.name)
    if (entry.isDirectory()) {
      total += await directoryBytes(full)
      continue
    }
    if (!entry.isFile()) continue
    try {
      total += (await stat(full)).size
    } catch {
      /* a file can disappear while the user clears the cache */
    }
  }
  return total
}

async function clearLibraryCache(scope) {
  const entries = await readdir(LIBRARY_ROOT, { withFileTypes: true }).catch(() => [])
  let touched = 0
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = join(LIBRARY_ROOT, entry.name)
    let changed = false
    if (scope === 'frames' || scope === 'all') {
      await rm(join(dir, 'frames'), { recursive: true, force: true })
      try {
        const metaPath = join(dir, 'meta.json')
        const meta = JSON.parse(await readFile(metaPath, 'utf8'))
        if (Array.isArray(meta.frames) && meta.frames.length > 0) {
          meta.frames = []
          await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
        }
      } catch {
        /* no metadata or an unreadable record is left untouched */
      }
      changed = true
    }
    if (scope === 'transcripts' || scope === 'all') {
      await rm(join(dir, 'transcript.json'), { force: true })
      changed = true
    }
    if (changed) touched += 1
  }
  return touched
}

export function apply(ctx, config = {}) {
  const credentials = ctx.credentials
  const settingsStore = new VideoSettingsStore()
  const douyinBrowserLogin = new DouyinBrowserLogin()
  let douyinCandidateSince = 0
  setLibraryRoot(settingsStore.get().libraryDir)
  const socialLoginFactory = config.createSocialBrowserLogin ?? createSocialBrowserLogin

  function resetDouyinCandidate() {
    douyinCandidateSince = 0
  }

  const socialLoginCancels = []

  function makeSocialLoginRpc({ platform, credentialKey, validate, fetchAccount, label }) {
    let browserLogin
    let candidateSince = 0

    function resetCandidate() {
      candidateSince = 0
    }

    async function cancelActive() {
      resetCandidate()
      if (browserLogin !== undefined) await browserLogin.cancel()
    }

    socialLoginCancels.push(cancelActive)

    async function start() {
      resetCandidate()
      const options = readLoginWindowSettings(settingsStore.get())
      browserLogin = socialLoginFactory(platform, options)
      return browserLogin.start()
    }

    async function poll() {
      if (browserLogin === undefined) {
        return { ok: false, status: 'idle', message: `当前没有正在进行的 ${label} 登录` }
      }
      let state
      try {
        state = await browserLogin.poll()
      } catch (error) {
        resetCandidate()
        return { ok: false, status: 'error', message: `检查 ${label} 登录状态失败：${String(error?.message ?? error)}` }
      }
      if (!state || state.ok !== true) {
        resetCandidate()
        return {
          ok: false,
          status: state?.status ?? 'error',
          message: state?.message ?? `${label} 登录失败`,
        }
      }
      if (state.status === 'waiting') {
        resetCandidate()
        return { ok: true, status: 'waiting', browser: state.browser }
      }
      if (state.status !== 'candidate') return { ok: true, status: String(state.status) }

      let normalized
      try {
        normalized = validate(state.cookie)
      } catch (error) {
        resetCandidate()
        return { ok: false, status: 'error', message: `浏览器里的 ${label} 登录态不完整：${String(error?.message ?? error)}` }
      }
      if (candidateSince === 0) candidateSince = Date.now()
      const verification = await fetchAccount(normalized.cookie)
      if (!verification.ok && Date.now() - candidateSince < 8000) {
        return { ok: true, status: 'verifying', message: `已检测到登录，正在等待 ${label} 账号接口确认…` }
      }
      try {
        await rememberSocialCredential(
          credentialKey,
          verification.ok ? verification.account : undefined,
          normalized.cookie,
          normalized.cookieNames,
        )
      } catch (error) {
        await browserLogin.complete()
        resetCandidate()
        return { ok: false, status: 'error', message: `登录成功，但保存 Cookie 失败：${String(error?.message ?? error)}` }
      }
      await browserLogin.complete()
      resetCandidate()
      return {
        ok: true,
        status: 'confirmed',
        verified: verification.ok,
        message: verification.ok
          ? `${label} 登录成功`
          : `登录已完成，Cookie 已保存，但未能验证账号状态：${verification.message}`,
        account: verification.ok ? verification.account : null,
        cookieFields: normalized.cookieNames.length,
      }
    }

    async function cancel() {
      resetCandidate()
      if (browserLogin === undefined) return { ok: true, status: 'cancelled', message: `没有正在进行的 ${label} 登录` }
      return browserLogin.cancel()
    }

    async function test() {
      const record = await readRecord(credentials, credentialKey)
      const payload = recordPayload(record)
      const cookie = typeof payload.cookie === 'string' ? payload.cookie : ''
      const result = await fetchAccount(cookie)
      if (result.ok) {
        try {
          await rememberSocialCredential(credentialKey, result.account)
        } catch {
          /* verification succeeded even when metadata could not be refreshed */
        }
        return { ok: true, message: `${label} Cookie 可用`, account: result.account }
      }
      return result
    }

    async function logout() {
      if (browserLogin !== undefined) await browserLogin.cancel()
      resetCandidate()
      await credentials.deleteRecord(credentialKey)
      return { ok: true, message: `已清除 ${label} Cookie` }
    }

    return { start, poll, cancel, test, logout }
  }

  const xLogin = makeSocialLoginRpc({
    platform: 'x',
    credentialKey: X_CREDENTIAL,
    validate: validateXCookie,
    fetchAccount: fetchXAccount,
    label: 'X',
  })

  const igLogin = makeSocialLoginRpc({
    platform: 'instagram',
    credentialKey: INSTAGRAM_CREDENTIAL,
    validate: validateInstagramCookie,
    fetchAccount: fetchInstagramAccount,
    label: 'Instagram',
  })

  ctx.effect(
    () => () => {
      resetDouyinCandidate()
      return Promise.all([douyinBrowserLogin.cancel(), ...socialLoginCancels.map((cancel) => cancel())])
    },
    'video-mode: browser login cleanup',
  )

  async function bilibiliState() {
    return bilibiliRecordState(await readRecord(credentials, BILIBILI_CREDENTIAL))
  }

  async function douyinState() {
    return douyinRecordState(await readRecord(credentials, DOUYIN_CREDENTIAL))
  }

  async function bilibiliCookie() {
    const record = await readRecord(credentials, BILIBILI_CREDENTIAL)
    const payload = recordPayload(record)
    return cookieHeaderFrom(isObject(payload.cookies) ? payload.cookies : {})
  }

  async function douyinCookie() {
    const record = await readRecord(credentials, DOUYIN_CREDENTIAL)
    const payload = recordPayload(record)
    return typeof payload.cookie === 'string' ? payload.cookie : ''
  }

  async function socialCookie(key) {
    const record = await readRecord(credentials, key)
    const payload = recordPayload(record)
    return typeof payload.cookie === 'string' ? payload.cookie : ''
  }

  async function cookieHeaders() {
    const [bilibili, douyin, x, instagram] = await Promise.all([
      bilibiliCookie(),
      douyinCookie(),
      socialCookie(X_CREDENTIAL),
      socialCookie(INSTAGRAM_CREDENTIAL),
    ])
    return {
      bilibili: bilibili === '' ? undefined : bilibili,
      douyin: douyin === '' ? undefined : douyin,
      x: x === '' ? undefined : x,
      instagram: instagram === '' ? undefined : instagram,
    }
  }

  async function rememberBilibili(account, cookies) {
    if (cookies === undefined && account === undefined) return
    await credentials.modifyRecord(BILIBILI_CREDENTIAL, async (current) => {
      const previous = recordPayload(current)
      const nextCookies = cookies ?? (isObject(previous.cookies) ? previous.cookies : undefined)
      if (nextCookies === undefined) return undefined
      return {
        kind: 'grant',
        payload: {
          ...previous,
          cookies: nextCookies,
          ...(account === undefined ? {} : { account }),
          updatedAt: new Date().toISOString(),
        },
      }
    })
  }

  async function rememberDouyin(account, cookie, cookieNames) {
    await credentials.modifyRecord(DOUYIN_CREDENTIAL, async (current) => {
      const previous = recordPayload(current)
      const nextCookie = cookie ?? (typeof previous.cookie === 'string' ? previous.cookie : undefined)
      if (nextCookie === undefined) return undefined
      return {
        kind: 'grant',
        payload: {
          ...previous,
          cookie: nextCookie,
          ...(cookieNames === undefined ? {} : { cookieNames }),
          ...(account === undefined ? {} : { account }),
          updatedAt: new Date().toISOString(),
        },
      }
    })
  }

  async function rememberSocialCredential(key, account, cookie, cookieNames) {
    await credentials.modifyRecord(key, async (current) => {
      const previous = recordPayload(current)
      const nextCookie = cookie ?? (typeof previous.cookie === 'string' ? previous.cookie : undefined)
      if (nextCookie === undefined) return undefined
      return {
        kind: 'grant',
        payload: {
          ...previous,
          cookie: nextCookie,
          ...(cookieNames === undefined ? {} : { cookieNames }),
          ...(account === undefined ? {} : { account }),
          updatedAt: new Date().toISOString(),
        },
      }
    })
  }

  function speechView() {
    const speech = ctx.get('speechToText')
    if (speech === undefined) return { available: false, providers: [], selection: null }
    try {
      const snapshot = speech.snapshot()
      return {
        available: true,
        providers: (snapshot.providers ?? []).map((provider) => ({
          id: String(provider.id ?? ''),
          name: String(provider.name ?? provider.id ?? ''),
          location: String(provider.location ?? ''),
          phase: String(provider.preparation?.phase ?? 'ready'),
        })),
        selection: snapshot.selection === undefined ? null : {
          mode: String(snapshot.selection.mode ?? 'auto'),
          providerId: String(snapshot.selection.providerId ?? ''),
          language: String(snapshot.selection.language ?? 'auto'),
        },
      }
    } catch (error) {
      return { available: false, providers: [], selection: null, message: String(error?.message ?? error) }
    }
  }

  const service = {
    getSettings() {
      return settingsStore.get()
    },
    getSettingsFile() {
      return SETTINGS_FILE
    },
    async getCookieHeaders() {
      return cookieHeaders()
    },
    onSettingsChange(listener) {
      return settingsStore.subscribe(listener)
    },

    async snapshot() {
      const [bilibiliRecord, douyinRecord, xRecord, instagramRecord, videos, bytes, desktop] = await Promise.all([
        readRecord(credentials, BILIBILI_CREDENTIAL),
        readRecord(credentials, DOUYIN_CREDENTIAL),
        readRecord(credentials, X_CREDENTIAL),
        readRecord(credentials, INSTAGRAM_CREDENTIAL),
        listVideoLibrary(),
        directoryBytes(LIBRARY_ROOT),
        agentDesktopStatus(),
      ])
      return {
        settings: settingsStore.get(),
        accounts: {
          bilibili: bilibiliRecordState(bilibiliRecord),
          douyin: douyinRecordState(douyinRecord),
          x: socialRecordState(xRecord),
          instagram: socialRecordState(instagramRecord),
        },
        library: {
          dir: LIBRARY_ROOT,
          count: videos.length,
          notesCount: videos.filter((video) => video.hasNotes).length,
          bytes,
          videos: videos.slice(0, 16).map((video) => ({
            id: video.id,
            platform: video.platform,
            type: video.type ?? 'video',
            title: video.title,
            duration: video.duration,
            frames: video.frames,
            hasNotes: video.hasNotes,
            updatedAt: video.updatedAt,
            url: video.url,
          })),
        },
        speech: speechView(),
        desktop: {
          enabled: settingsStore.get().desktopEnabled,
          ...desktop,
          toolLoading: 'on-demand',
        },
        files: {
          settings: SETTINGS_FILE,
          library: LIBRARY_ROOT,
        },
      }
    },

    async updateSettings(patch) {
      const accepted = validateSettingsPatch(patch)
      if (accepted.libraryDir !== undefined) {
        try {
          accepted.libraryDir = await prepareLibraryDirectory(accepted.libraryDir)
        } catch (error) {
          throw new Error(`视频库目录不可用：${String(error?.message ?? error)}`)
        }
      }
      if (accepted.downloadDir !== undefined) {
        try {
          accepted.downloadDir = await prepareDownloadDirectory(accepted.downloadDir)
        } catch (error) {
          throw new Error(`下载目录不可用：${String(error?.message ?? error)}`)
        }
      }
      const settings = await settingsStore.update(accepted)
      setLibraryRoot(settings.libraryDir)
      return settings
    },

    async migrateLibrary(targetDir) {
      let target
      try {
        target = normalizeLibraryDir(targetDir)
      } catch (error) {
        return { ok: false, message: String(error?.message ?? error) }
      }
      const source = LIBRARY_ROOT
      if (source === target) return { ok: false, message: '新目录和当前视频库是同一个目录' }
      try {
        const moved = await migrateLibraryData(source, target)
        try {
          await settingsStore.update({ libraryDir: target })
        } catch (error) {
          return {
            ok: false,
            message: `文件已复制到 ${target}，但保存路径设置失败：${String(error?.message ?? error)}`,
          }
        }
        setLibraryRoot(target)
        return {
          ok: true,
          path: target,
          previous: source,
          entries: moved.entries,
          files: moved.files,
          bytes: moved.bytes,
          message: '已迁移现有视频库并切换；旧目录保留，确认无误后可以手动删除。',
        }
      } catch (error) {
        return { ok: false, message: `迁移视频库失败：${String(error?.message ?? error)}` }
      }
    },

    async bilibiliQrStart() {
      return bilibiliQrStart()
    },

    async bilibiliQrPoll(qrcodeKey) {
      const result = await bilibiliQrPoll(qrcodeKey)
      if (!result.ok || result.status !== 'confirmed') return result
      try {
        await rememberBilibili(result.account, result.cookies)
        return {
          ok: true,
          status: 'confirmed',
          message: '登录成功',
          account: result.account ?? null,
        }
      } catch (error) {
        return {
          ok: false,
          status: 'error',
          message: `B站登录成功，但保存凭据失败：${String(error?.message ?? error)}`,
        }
      }
    },

    async bilibiliTest() {
      const record = await readRecord(credentials, BILIBILI_CREDENTIAL)
      const payload = recordPayload(record)
      const cookies = isObject(payload.cookies) ? payload.cookies : {}
      const header = cookieHeaderFrom(cookies)
      if (header === '') return { ok: false, message: '还没有登录 B 站' }
      const result = await fetchBilibiliAccount(header)
      if (result.ok) {
        try {
          await rememberBilibili(result.account, cookies)
        } catch {
          /* verification succeeded even when metadata could not be refreshed */
        }
        return { ok: true, message: 'B站连接正常', account: result.account }
      }
      return result
    },

    async bilibiliLogout() {
      await credentials.deleteRecord(BILIBILI_CREDENTIAL)
      return { ok: true, message: '已退出 B 站登录' }
    },

    async douyinQrStart() {
      resetDouyinCandidate()
      return douyinBrowserLogin.start()
    },

    async douyinQrPoll() {
      let state
      try {
        state = await douyinBrowserLogin.poll()
      } catch (error) {
        resetDouyinCandidate()
        return { ok: false, status: 'error', message: `检查抖音扫码状态失败：${String(error?.message ?? error)}` }
      }
      if (!state || state.ok !== true) {
        resetDouyinCandidate()
        return {
          ok: false,
          status: state?.status ?? 'error',
          message: state?.message ?? '抖音扫码登录失败',
        }
      }
      if (state.status === 'waiting') {
        resetDouyinCandidate()
        return { ok: true, status: 'waiting', browser: state.browser }
      }
      if (state.status !== 'candidate') return { ok: true, status: String(state.status) }

      let normalized
      try {
        normalized = validateDouyinCookie(state.cookie)
      } catch (error) {
        resetDouyinCandidate()
        return { ok: false, status: 'error', message: `浏览器里的抖音登录态不完整：${String(error?.message ?? error)}` }
      }
      if (douyinCandidateSince === 0) douyinCandidateSince = Date.now()
      const verification = await fetchDouyinAccount(normalized.cookie, state.userAgent)
      if (!verification.ok && Date.now() - douyinCandidateSince < 8000) {
        return { ok: true, status: 'verifying', message: '已检测到登录，正在等待抖音账号接口确认…' }
      }
      try {
        await rememberDouyin(
          verification.ok ? verification.account : undefined,
          normalized.cookie,
          normalized.cookieNames,
        )
      } catch (error) {
        await douyinBrowserLogin.complete()
        resetDouyinCandidate()
        return { ok: false, status: 'error', message: `扫码成功，但保存 Cookie 失败：${String(error?.message ?? error)}` }
      }
      await douyinBrowserLogin.complete()
      resetDouyinCandidate()
      return {
        ok: true,
        status: 'confirmed',
        verified: verification.ok,
        message: verification.ok
          ? '抖音扫码登录成功'
          : `扫码登录已完成，Cookie 已保存，但未能验证账号状态：${verification.message}`,
        account: verification.ok ? verification.account : null,
        cookieFields: normalized.cookieNames.length,
      }
    },

    async douyinQrCancel() {
      resetDouyinCandidate()
      return douyinBrowserLogin.cancel()
    },

    async douyinCookieSave(cookie) {
      await douyinBrowserLogin.cancel()
      resetDouyinCandidate()
      let normalized
      try {
        normalized = validateDouyinCookie(cookie)
      } catch (error) {
        return { ok: false, message: String(error?.message ?? error) }
      }
      const verification = await fetchDouyinAccount(normalized.cookie)
      try {
        await rememberDouyin(
          verification.ok ? verification.account : undefined,
          normalized.cookie,
          normalized.cookieNames,
        )
      } catch (error) {
        return { ok: false, message: `保存抖音 Cookie 失败：${String(error?.message ?? error)}` }
      }
      return {
        ok: true,
        verified: verification.ok,
        message: verification.ok
          ? 'Cookie 已保存并验证登录'
          : `Cookie 已保存，但未能验证登录状态：${verification.message}`,
        account: verification.ok ? verification.account : null,
        cookieFields: normalized.cookieNames.length,
      }
    },

    async douyinTest() {
      const record = await readRecord(credentials, DOUYIN_CREDENTIAL)
      const payload = recordPayload(record)
      const cookie = typeof payload.cookie === 'string' ? payload.cookie : ''
      if (cookie === '') return { ok: false, message: '还没有配置抖音 Cookie' }
      const result = await fetchDouyinAccount(cookie)
      if (result.ok) {
        try {
          await rememberDouyin(result.account)
        } catch {
          /* verification succeeded even when metadata could not be refreshed */
        }
        return { ok: true, message: '抖音 Cookie 可用', account: result.account }
      }
      return result
    },

    async douyinLogout() {
      await douyinBrowserLogin.cancel()
      resetDouyinCandidate()
      await credentials.deleteRecord(DOUYIN_CREDENTIAL)
      return { ok: true, message: '已清除抖音 Cookie' }
    },

    async xLoginStart() {
      return xLogin.start()
    },

    async xLoginPoll() {
      return xLogin.poll()
    },

    async xLoginCancel() {
      return xLogin.cancel()
    },

    async xTest() {
      return xLogin.test()
    },

    async xLogout() {
      return xLogin.logout()
    },

    async igLoginStart() {
      return igLogin.start()
    },

    async igLoginPoll() {
      return igLogin.poll()
    },

    async igLoginCancel() {
      return igLogin.cancel()
    },

    async igTest() {
      return igLogin.test()
    },

    async igLogout() {
      return igLogin.logout()
    },

    async diagnoseLink(url) {
      const cookies = await cookieHeaders()
      const result = await diagnoseVideoLink(url, { cookies })
      return {
        ...result,
        login: {
          bilibili: cookies.bilibili !== undefined,
          douyin: cookies.douyin !== undefined,
        },
      }
    },

    async clearCache(scope) {
      if (!['frames', 'transcripts', 'all'].includes(scope)) {
        return { ok: false, message: '未知的清理范围' }
      }
      try {
        const touched = await clearLibraryCache(scope)
        return { ok: true, scope, entries: touched }
      } catch (error) {
        return { ok: false, message: String(error?.message ?? error) }
      }
    },

    async exportNotes() {
      try {
        return await exportNotesFile(LIBRARY_ROOT)
      } catch (error) {
        return { ok: false, message: String(error?.message ?? error) }
      }
    },

    async listDirectory(path) {
      return listHostDirectory(path)
    },

    async openInFileManager(path) {
      try {
        return await openDirectoryOnHost(path)
      } catch (error) {
        return { ok: false, message: String(error?.message ?? error) }
      }
    },

    async desktopTest() {
      return probeAgentDesktop()
    },

    async setAsrProvider(providerId) {
      if (typeof providerId !== 'string' || providerId === '') return { ok: false, message: 'provider 无效' }
      const speech = ctx.get('speechToText')
      if (speech === undefined) return { ok: false, message: '语音识别服务未启用' }
      try {
        await speech.configure({ providerId })
        return { ok: true, message: '已更新语音识别 provider', providerId }
      } catch (error) {
        return { ok: false, message: String(error?.message ?? error) }
      }
    },
  }

  // The strict Typert gateway verifies this marker before calling a generated
  // Remote method. Keeping it on the plain service makes hand-written manifests
  // work without importing the Cordis decorator runtime.
  service.typertRemote = { service, serviceKey: 'videoMode', namespace: 'videoMode' }

  ctx.provide('videoMode', service)
}
