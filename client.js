window.__ModuleLoader__.load({
  id: 'dsh-video-mode',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React
    let HostMenu
    try {
      HostMenu = require('@deepseek-ai/dsh-client-ui-primitives/client').Menu
    } catch (error) {
      console.warn('[video-mode] host Menu primitive is unavailable; the parse-level control will use a fallback select', error)
    }

    const VIDEO_REFERENCE_SOURCE = 'video-link'
    const VIDEO_MODE_PACKAGE = 'dsh-video-mode'
    const VIDEO_MODE_REMOTE_NAMESPACE = 'videoMode'
    const VIDEO_MODE_SETTINGS_ID = 'video-mode'
    const VIDEO_MODE_LOCALE_NS = 'dsh-video-mode'
    const VIDEO_MODE_REMOTE_METHODS = [
      ['snapshot', []],
      ['updateSettings', [['patch', 'object']]],
      ['migrateLibrary', [['targetDir', 'string']]],
      ['bilibiliQrStart', []],
      ['bilibiliQrPoll', [['qrcodeKey', 'string']]],
      ['bilibiliTest', []],
      ['bilibiliLogout', []],
      ['douyinQrStart', []],
      ['douyinQrPoll', []],
      ['douyinQrCancel', []],
      ['douyinTest', []],
      ['douyinLogout', []],
      ['xLoginStart', []],
      ['xLoginPoll', []],
      ['xLoginCancel', []],
      ['xTest', []],
      ['xLogout', []],
      ['igLoginStart', []],
      ['igLoginPoll', []],
      ['igLoginCancel', []],
      ['igTest', []],
      ['igLogout', []],
      ['diagnoseLink', [['url', 'string']]],
      ['clearCache', [['scope', 'string']]],
      ['exportNotes', []],
      ['listDirectory', [['path', 'string']]],
      ['openInFileManager', [['path', 'string']]],
      ['desktopTest', []],
      ['setAsrProvider', [['providerId', 'string']]],
    ]
    // X (Twitter) / Instagram share one browser-assisted login flow on the Host:
    // start opens a dedicated login window, poll reports waiting, verifying or
    // confirmed, cancel closes it, test verifies the stored login, logout removes it.
    const SOCIAL_LOGIN_PLATFORMS = Object.freeze([
      {
        id: 'x',
        titleKey: 'x',
        descKey: 'xDesc',
        hintKey: 'xLoginHint',
        waitingKey: 'xLoginWaiting',
        startMethod: 'xLoginStart',
        pollMethod: 'xLoginPoll',
        cancelMethod: 'xLoginCancel',
        testMethod: 'xTest',
        logoutMethod: 'xLogout',
      },
      {
        id: 'instagram',
        titleKey: 'instagram',
        descKey: 'igDesc',
        hintKey: 'igLoginHint',
        waitingKey: 'igLoginWaiting',
        startMethod: 'igLoginStart',
        pollMethod: 'igLoginPoll',
        cancelMethod: 'igLoginCancel',
        testMethod: 'igTest',
        logoutMethod: 'igLogout',
      },
    ])
    const SOCIAL_LOGIN_POLL_MS = 2000
    const EMPTY_SOCIAL_ACCOUNT = Object.freeze({
      configured: false,
      account: Object.freeze({ name: '', uid: '' }),
      cookieFields: 0,
      updatedAt: '',
    })

    function accountOf(value) {
      if (value === null || typeof value !== 'object') return { name: '', uid: '' }
      return { name: String(value.name ?? ''), uid: String(value.uid ?? '') }
    }

    /**
     * Merge what the Host snapshot knows about an X / Instagram login with what
     * this settings session learned from RPC results (confirmed poll, test,
     * logout). Session results win because they are the most recent actions;
     * the snapshot is refreshed right after each action anyway.
     */
    function socialAccountView(snapshotEntry, sessionEntry) {
      const base = snapshotEntry !== null && typeof snapshotEntry === 'object' ? snapshotEntry : EMPTY_SOCIAL_ACCOUNT
      const local = sessionEntry !== null && typeof sessionEntry === 'object' ? sessionEntry : null
      return {
        configured: (local?.configured ?? base.configured) === true,
        account: accountOf(local?.account ?? base.account),
        cookieFields: Number(local?.cookieFields ?? base.cookieFields) || 0,
        updatedAt: String(local?.updatedAt ?? base.updatedAt ?? ''),
      }
    }
    const URL_CANDIDATE = /https?:\/\/[^\s<>"'`，。！？、；：）】》」』】]+/giu
    const URL_TRAILING = /[.,;:!?)\]}"']+$/u
    const DIRECT_VIDEO = /\.(?:mp4|m4v|webm|mov|mkv|avi|flv|m3u8)$/iu
    const DOUYIN_SHARE_TEXT = /(?:复制此链接|直接观看视频|dou音搜索|抖音搜索|打开\s*【?(?:dou音|抖音)】?)/iu
    const SPEECH_PRICE_DEEPSEEK_PROMO = 0.0065
    const SPEECH_PRICE_DEEPSEEK_LIST = 0.013
    const MODEL_PRICE_PRESETS = Object.freeze([
      { value: 'deepseek-flash-auto', labelKey: 'priceModelFlashAuto', mode: 'auto', peak: 2, offPeak: 1 },
      { value: 'deepseek-flash-peak', labelKey: 'priceModelFlashPeak', mode: 'peak', peak: 2, offPeak: 1 },
      { value: 'deepseek-flash-offpeak', labelKey: 'priceModelFlashOffPeak', mode: 'offpeak', peak: 2, offPeak: 1 },
      { value: 'deepseek-v4-pro-auto', labelKey: 'priceModelProAuto', mode: 'auto', peak: 9, offPeak: 4.5 },
      { value: 'deepseek-v4-pro-peak', labelKey: 'priceModelProPeak', mode: 'peak', peak: 9, offPeak: 4.5 },
      { value: 'deepseek-v4-pro-offpeak', labelKey: 'priceModelProOffPeak', mode: 'offpeak', peak: 9, offPeak: 4.5 },
      { value: 'custom', labelKey: 'priceCustom', mode: 'custom' },
      { value: 'none', labelKey: 'priceNone', mode: 'none' },
    ])
    const SPEECH_PRICE_PRESETS = Object.freeze([
      { value: 'auto', labelKey: 'priceSpeechAuto', mode: 'auto' },
      { value: 'deepseek-asr-promo', labelKey: 'priceSpeechDeepSeekPromo', mode: 'fixed', price: SPEECH_PRICE_DEEPSEEK_PROMO },
      { value: 'deepseek-asr-list', labelKey: 'priceSpeechDeepSeekList', mode: 'fixed', price: SPEECH_PRICE_DEEPSEEK_LIST },
      { value: 'local-free', labelKey: 'priceSpeechLocalFree', mode: 'fixed', price: 0 },
      { value: 'custom', labelKey: 'priceCustom', mode: 'custom' },
      { value: 'none', labelKey: 'priceNone', mode: 'none' },
    ])
    const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
    const PEAK_WINDOWS = [[9 * 60, 12 * 60], [14 * 60, 18 * 60]]

    function isBeijingPeak(now = new Date()) {
      const date = now instanceof Date ? now : new Date(now)
      if (Number.isNaN(date.getTime())) return false
      const beijing = new Date(date.getTime() + BEIJING_OFFSET_MS)
      const weekday = beijing.getUTCDay()
      if (weekday === 0 || weekday === 6) return false
      const minutes = beijing.getUTCHours() * 60 + beijing.getUTCMinutes()
      return PEAK_WINDOWS.some(([start, end]) => minutes >= start && minutes < end)
    }

    function formatRate(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return ''
      const text = number.toFixed(4)
      return text.includes('.') ? text.replace(/0+$/u, '').replace(/\.$/u, '') : text
    }

    function modelPricePreview(settings, now = new Date()) {
      const preset = MODEL_PRICE_PRESETS.find((item) => item.value === settings?.modelPricingPreset) ?? MODEL_PRICE_PRESETS[0]
      if (preset.mode === 'custom') {
        const number = Number(settings?.inputPricePerMillion)
        return { price: Number.isFinite(number) && number >= 0 ? number : null, peak: null, mode: 'custom', preset }
      }
      if (preset.mode === 'none') return { price: null, peak: null, mode: 'none', preset }
      const peak = preset.mode === 'auto' ? isBeijingPeak(now) : preset.mode === 'peak'
      return { price: peak ? preset.peak : preset.offPeak, peak, mode: 'preset', preset }
    }

    function speechPricePreview(settings, speech) {
      const preset = SPEECH_PRICE_PRESETS.find((item) => item.value === settings?.speechPricingPreset) ?? SPEECH_PRICE_PRESETS[0]
      if (preset.mode === 'custom') {
        const number = Number(settings?.speechPricePerMinute)
        return { price: Number.isFinite(number) && number >= 0 ? number : null, mode: 'custom', labelKey: null, preset }
      }
      if (preset.mode === 'none') return { price: null, mode: 'none', labelKey: null, preset }
      if (preset.mode === 'fixed') return { price: preset.price, mode: 'preset', labelKey: preset.labelKey, preset }
      if (speech?.available !== true) {
        return { price: null, mode: 'no-service', labelKey: null, preset }
      }
      const providerId = String(speech?.selection?.providerId ?? '')
      if (/deepseek/iu.test(providerId)) {
        return { price: SPEECH_PRICE_DEEPSEEK_PROMO, mode: 'auto', labelKey: 'priceSpeechDeepSeekPromo', preset }
      }
      if (/sensevoice/iu.test(providerId)) {
        return { price: 0, mode: 'auto', labelKey: 'priceSpeechLocalFree', preset }
      }
      const provider = (Array.isArray(speech?.providers) ? speech.providers : [])
        .find((item) => item?.id === providerId)
      if (provider?.location === 'host-local') {
        return { price: 0, mode: 'auto', labelKey: 'priceSpeechLocalFree', preset }
      }
      return { price: null, mode: 'unknown', labelKey: null, preset }
    }

    function remoteCodec(typeSymbol) {
      return {
        mode: 'strict',
        typeSymbol: `${VIDEO_MODE_PACKAGE}/types#${typeSymbol}`,
        create: () => ({ parse: (value) => value }),
      }
    }

    function buildRemoteDescriptors() {
      const stringCodec = remoteCodec('String')
      const objectCodec = remoteCodec('JsonObject')
      const resultCodec = remoteCodec('JsonValue')
      return VIDEO_MODE_REMOTE_METHODS.map(([method, parameters]) => ({
        id: `${VIDEO_MODE_PACKAGE}#${VIDEO_MODE_REMOTE_NAMESPACE}/${method}`,
        service: 'videoMode',
        namespace: VIDEO_MODE_REMOTE_NAMESPACE,
        method,
        invocation: { kind: 'direct' },
        parameters: parameters.map(([name, type]) => ({
          name,
          wire: name,
          source: 'json',
          codec: type === 'object' ? objectCodec : stringCodec,
        })),
        result: resultCodec,
      }))
    }

    function shortenMiddle(value, max) {
      if (value.length <= max) return value
      const head = Math.ceil((max - 1) * 0.6)
      const tail = max - 1 - head
      return `${value.slice(0, head)}…${value.slice(-tail)}`
    }

    function describeVideoUrl(raw) {
      let url
      try {
        url = new URL(raw)
      } catch {
        return undefined
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined

      const host = url.hostname.toLowerCase().replace(/^(?:www|m)\./u, '')
      const path = url.pathname

      if (host === 'bilibili.com' || host.endsWith('.bilibili.com')) {
        let match = path.match(/^\/video\/(BV[0-9A-Za-z]{10})(?:\/|$)/u)
        if (match !== null) {
          return { platform: 'bilibili', id: match[1], label: `B站 · ${match[1]}` }
        }
        match = path.match(/^\/video\/av(\d{1,12})(?:\/|$)/iu)
        if (match !== null) {
          return { platform: 'bilibili', id: `av${match[1]}`, label: `B站 · av${match[1]}` }
        }
        return undefined
      }

      if (host === 'b23.tv') {
        const code = path.split('/').filter(Boolean)[0]
        if (code === undefined) return undefined
        return {
          platform: 'bilibili',
          id: code,
          kind: 'short',
          label: `B站短链 · ${shortenMiddle(code, 18)}`,
        }
      }

      if (host === 'douyin.com' || host.endsWith('.douyin.com') || host === 'iesdouyin.com' || host.endsWith('.iesdouyin.com')) {
        let match = path.match(/^\/(?:share\/)?video\/(\d{15,20})(?:\/|$)/u)
        if (match !== null) {
          return { platform: 'douyin', id: match[1], label: `抖音 · ${shortenMiddle(match[1], 13)}` }
        }
        // /note/ links are Douyin image/text posts, not videos. Leave them as text.
        if (/^\/(?:share\/)?note\//iu.test(path)) return undefined
        if (host === 'v.douyin.com') {
          const code = path.split('/').filter(Boolean)[0]
          if (code === undefined) return undefined
          return {
            platform: 'douyin',
            id: code,
            kind: 'short',
            label: `抖音短链 · ${shortenMiddle(code, 16)}`,
          }
        }
        const modalId = url.searchParams.get('modal_id')
        if (modalId !== null && /^\d{15,20}$/u.test(modalId)) {
          return { platform: 'douyin', id: modalId, label: `抖音 · ${shortenMiddle(modalId, 13)}` }
        }
        return undefined
      }

      if (host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtube-nocookie.com') {
        let id
        if (host === 'youtu.be') {
          id = path.split('/').filter(Boolean)[0]
        } else if (path === '/watch') {
          id = url.searchParams.get('v') ?? undefined
        } else {
          id = path.match(/^\/(?:shorts|live|embed)\/([0-9A-Za-z_-]{6,})(?:\/|$)/u)?.[1]
        }
        if (id === undefined || !/^[0-9A-Za-z_-]{6,}$/u.test(id)) return undefined
        return { platform: 'youtube', id, label: `YouTube · ${id}` }
      }

      if (host === 'vimeo.com' || host.endsWith('.vimeo.com')) {
        const id = path.match(/^\/(?:video\/)?(\d+)(?:\/|$)/u)?.[1]
          ?? path.match(/\/channels\/[^/]+\/(\d+)(?:\/|$)/u)?.[1]
        if (id === undefined) return undefined
        return { platform: 'vimeo', id, label: `Vimeo · ${id}` }
      }

      // X (Twitter): a status URL is a video / image post. The t.co and
      // pic.twitter.com shorteners are recognised best-effort; the backend
      // resolves their final target with a crawler UA before downloading.
      if (host === 't.co' || host === 'pic.twitter.com') {
        const code = path.split('/').filter(Boolean)[0]
        if (code === undefined) return undefined
        return {
          platform: 'x',
          id: code,
          kind: 'short',
          label: `X 短链 · ${shortenMiddle(code, 18)}`,
        }
      }

      if (host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com')) {
        const match = path.match(/^\/([^/]+)\/status\/(\d+)(?:\/|$)/u)
        if (match === null) return undefined
        return { platform: 'x', id: match[2], label: `X · @${match[1]}/${match[2]}` }
      }

      // Instagram: /p/, /reel/, /reels/ and /tv/ are post URLs (video or
      // image). Profiles and other pages stay plain text.
      if (host === 'instagram.com' || host.endsWith('.instagram.com')) {
        const match = path.match(/^\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)(?:\/|$)/u)
        if (match === null) return undefined
        return { platform: 'instagram', id: match[1], label: `Instagram · ${match[1]}` }
      }

      if (DIRECT_VIDEO.test(path)) {
        const filename = path.split('/').filter(Boolean).at(-1) ?? '视频'
        let decoded = filename
        try {
          decoded = decodeURIComponent(filename)
        } catch {
          // Keep the raw filename when the URL is not valid percent-encoding.
        }
        return {
          platform: 'direct',
          id: decoded,
          kind: 'file',
          label: `视频文件 · ${shortenMiddle(decoded, 22)}`,
        }
      }

      return undefined
    }

    function findVideoLink(text) {
      for (const match of text.matchAll(URL_CANDIDATE)) {
        let raw = match[0]
        while (URL_TRAILING.test(raw)) raw = raw.replace(URL_TRAILING, '')
        if (raw === '') continue
        const info = describeVideoUrl(raw)
        if (info === undefined) continue
        return { ...info, raw, start: match.index, end: match.index + raw.length }
      }
      return undefined
    }

    /**
     * Pull the copy of a Douyin share message out of the pasted text. Only
     * the link is turned into a video chip; the caption is kept verbatim and
     * shown as a native composer quote.
     */
    function douyinShareCaption(text, link) {
      if (link.platform !== 'douyin' || !DOUYIN_SHARE_TEXT.test(text)) return undefined
      const before = text.slice(0, link.start).trim()
      const after = text.slice(link.end).trim()
      const caption = [before, after].filter(Boolean).join(' ').replace(/\s+/gu, ' ').trim()
      if (caption === '') return undefined
      return {
        text: caption,
        summary: {
          label: '抖音文案',
          title: link.label,
          detail: `分享文案 · ${caption.length} 字`,
          body: caption,
        },
      }
    }

    function VideoReferenceIcon({ size = 14, className }) {
      return h('svg', {
        viewBox: '0 0 16 16',
        width: size,
        height: size,
        className,
        'aria-hidden': true,
        focusable: 'false',
        style: { display: 'block', flex: 'none' },
      },
      h('rect', {
        x: 1.5, y: 2.5, width: 13, height: 11, rx: 2,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.4,
      }),
      h('path', { d: 'M6.4 5.3v5.4l4.3-2.7-4.3-2.7Z', fill: 'currentColor' }))
    }

    const source = {
      // A sentinel trigger keeps this codec-only source out of the `@` launcher.
      trigger: '§',
      name: VIDEO_REFERENCE_SOURCE,
      showGroupTitle: false,
      async candidates() {
        return []
      },
      openReference(_session, reference) {
        const url = reference?.ref
        if (typeof url !== 'string' || !/^https?:\/\//iu.test(url)) return false
        window.open(url, '_blank', 'noopener,noreferrer')
        return true
      },
      codec: {
        clipboardText: ref => ref,
        serialize: ref => Promise.resolve(ref),
      },
    }

    function composerPaste(event) {
      if (event.defaultPrevented || event.isComposing) return undefined
      const target = event.target
      const element = target instanceof Element ? target : target?.parentElement
      const input = element?.closest?.('[data-composer-input]')
      const card = input?.closest?.('[data-composer-session]')
      const sessionId = card?.getAttribute('data-composer-session')
      if (input === undefined || input === null || !sessionId) return undefined

      const clipboard = event.clipboardData
      if (clipboard === undefined || clipboard === null) return undefined
      if ((clipboard.files?.length ?? 0) > 0) return undefined
      if (clipboard.items !== undefined && clipboard.items !== null) {
        for (const item of clipboard.items) {
          if (item.kind === 'file') return undefined
        }
      }
      const text = clipboard.getData('text/plain')
      if (text === '') return undefined
      return { sessionId, text }
    }

    function insertVideoLink(ctx, event) {
      const paste = composerPaste(event)
      if (paste === undefined) return
      const link = findVideoLink(paste.text)
      if (link === undefined) return

      const binding = ctx.sessions.binding(paste.sessionId)
      if (binding === undefined) return
      const preset = binding.session.projections.faceOf('agentPreset').getSnapshot()
      if (preset !== 'video') return

      let shell
      try {
        shell = ctx.conversation.input.shell(paste.sessionId)
      } catch {
        return
      }
      if (shell.snapshot.phase !== 'plain' || !shell.canInsertReferences()) return

      const before = shell.projection
      const selection = before.selection
      const at = selection === null ? before.detectText.length : selection.start
      const share = douyinShareCaption(paste.text, link)
      const hasSelection = selection !== null && selection.start !== selection.end
      const reference = {
        source: VIDEO_REFERENCE_SOURCE,
        ref: link.raw,
        label: link.label,
        appearance: 'file',
        clipboardText: link.raw,
      }

      event.preventDefault()
      event.stopPropagation()
      let pasted = false
      let quoted = false
      try {
        if (share !== undefined && !hasSelection && typeof shell.insertQuote === 'function') {
          if (shell.insertQuote(share.text, share.summary)) {
            quoted = true
            const afterQuote = shell.projection.detectText
            const start = at + (afterQuote.length - before.detectText.length)
            shell.paste(link.raw)
            const end = start + link.raw.length
            if (shell.projection.detectText.slice(start, end) !== link.raw) {
              console.warn('[video-mode] quoted share link shifted; left it as plain text')
              return
            }
            if (!shell.insertReference(reference, { start, end, draftRev: shell.rev })) {
              console.warn('[video-mode] could not insert the video reference after quoting the share text')
            }
            return
          }
        }
        shell.paste(paste.text)
        pasted = true
        const start = at + link.start
        const end = at + link.end
        if (shell.projection.detectText.slice(start, end) !== link.raw) {
          console.warn('[video-mode] pasted URL shifted; left it as plain text')
          return
        }
        if (!shell.insertReference(reference, { start, end, draftRev: shell.rev })) {
          console.warn('[video-mode] could not insert the video reference')
        }
      } catch (error) {
        console.error('[video-mode] video link paste conversion failed', error)
        if (!pasted && !quoted) {
          try {
            shell.paste(paste.text)
          } catch {
            // The original paste is already prevented at this point.
          }
        }
      } finally {
        shell.focus()
      }
    }

    function formatBytes(bytes) {
      const value = Number(bytes)
      if (!Number.isFinite(value) || value <= 0) return '0 B'
      const units = ['B', 'KB', 'MB', 'GB']
      let size = value
      let unit = 0
      while (size >= 1024 && unit < units.length - 1) {
        size /= 1024
        unit += 1
      }
      return `${unit === 0 ? Math.round(size) : size.toFixed(size >= 10 ? 1 : 2)} ${units[unit]}`
    }

    function formatClock(seconds) {
      const total = Math.max(0, Math.round(Number(seconds) || 0))
      const hours = Math.floor(total / 3600)
      const minutes = Math.floor((total % 3600) / 60)
      const secs = total % 60
      return hours > 0
        ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
        : `${minutes}:${String(secs).padStart(2, '0')}`
    }

    function formatDateTime(value) {
      if (typeof value !== 'string' || value === '') return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return value
      return date.toLocaleString()
    }

    function videoSettingsStyles() {
      return `
        .dsh-vm-page{display:flex;flex-direction:column;gap:22px;max-width:780px;padding:0 0 28px;color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family);}
        .dsh-vm-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;}
        .dsh-vm-head h2{margin:0 0 6px;font-size:18px;line-height:26px;font-weight:600;letter-spacing:-.01em;}
        .dsh-vm-subtitle{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.65;}
        .dsh-vm-section{display:flex;flex-direction:column;gap:10px;}
        .dsh-vm-section-head h3{margin:0 0 4px;font-size:14px;line-height:20px;font-weight:600;}
        .dsh-vm-section-head p{margin:0;font-size:12px;line-height:1.65;color:var(--dsw-alias-label-tertiary);}
        .dsh-vm-card{background:var(--dsw-alias-settings-card-fill);border:1px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-lg);}
        .dsh-vm-card-pad{padding:4px 16px;}
        .dsh-vm-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:13px 0;border-top:1px solid var(--dsw-alias-border-l3);}
        .dsh-vm-row:first-child{border-top:0;}
        .dsh-vm-block{display:flex;flex-direction:column;gap:10px;padding:12px 0;border-top:1px solid var(--dsw-alias-border-l3);}
        .dsh-vm-block-first{border-top:0;padding-top:0;}
        .dsh-vm-row-main{flex:1;min-width:0;}
        .dsh-vm-label{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);font-weight:500;}
        .dsh-vm-desc{margin-top:2px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);word-break:break-word;}
        .dsh-vm-row-control{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;flex:none;}
        .dsh-vm-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:30px;padding:0 12px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:1;white-space:nowrap;cursor:pointer;transition:background .15s,border-color .15s,color .15s,opacity .15s;}
        .dsh-vm-btn:disabled{cursor:default;opacity:.5;}
        .dsh-vm-btn-small{height:26px;padding:0 10px;}
        .dsh-vm-btn-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);}
        .dsh-vm-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover);}
        .dsh-vm-btn-secondary{border-color:var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);}
        .dsh-vm-btn-secondary:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);}
        .dsh-vm-btn-ghost{border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary);}
        .dsh-vm-btn-ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}
        .dsh-vm-btn-danger{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 32%,transparent);background:transparent;color:var(--dsw-alias-state-error-primary);}
        .dsh-vm-btn-danger:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent);}
        .dsh-vm-btn:focus-visible,.dsh-vm-select:focus-visible,.dsh-vm-input:focus-visible,.dsh-vm-switch:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);outline-offset:2px;}
        .dsh-vm-select{height:30px;max-width:220px;padding:0 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:1;cursor:pointer;}
        .dsh-vm-select:disabled{cursor:default;opacity:.55;}
        .dsh-vm-input{box-sizing:border-box;width:100%;min-height:34px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;outline:none;resize:vertical;}
        .dsh-vm-input::placeholder{color:var(--dsw-alias-label-tertiary);}
        .dsh-vm-path-row{display:flex;align-items:stretch;gap:8px;}
        .dsh-vm-path-row .dsh-vm-input{flex:1;min-width:0;}
        .dsh-vm-folder-btn{display:inline-flex;align-items:center;justify-content:center;flex:none;width:40px;min-height:34px;padding:0;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);cursor:pointer;transition:background .15s,border-color .15s,color .15s,opacity .15s;}
        .dsh-vm-folder-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}
        .dsh-vm-folder-btn:disabled{cursor:default;opacity:.5;}
        .dsh-vm-folder-btn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);outline-offset:2px;}
        .dsh-vm-dir-overlay{position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:24px;}
        .dsh-vm-dir-modal{width:min(580px,96vw);max-height:86vh;display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;box-shadow:0 16px 48px rgba(0,0,0,.28);overflow:hidden;}
        .dsh-vm-dir-head{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid var(--dsw-alias-border-l2);font-size:14px;font-weight:600;}
        .dsh-vm-dir-close{width:28px;height:28px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:20px;line-height:1;cursor:pointer;}
        .dsh-vm-dir-close:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}
        .dsh-vm-dir-toolbar{display:flex;align-items:center;gap:8px;padding:12px 16px 0;}
        .dsh-vm-dir-toolbar .dsh-vm-dir-path{flex:1;min-width:0;}
        .dsh-vm-dir-roots{display:flex;flex-wrap:wrap;gap:6px;padding:8px 16px 0;}
        .dsh-vm-dir-root{padding:2px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:12px;cursor:pointer;}
        .dsh-vm-dir-root:hover:not(:disabled),.dsh-vm-dir-root.active{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover);}
        .dsh-vm-dir-current{padding:8px 16px 0;font-size:12px;color:var(--dsw-alias-label-secondary);word-break:break-all;}
        .dsh-vm-dir-notice{padding:6px 16px 0;font-size:12px;color:var(--dsw-alias-label-tertiary);line-height:1.5;}
        .dsh-vm-dir-error{padding:6px 16px 0;font-size:12px;color:var(--dsw-alias-state-error,var(--dsw-alias-label-primary));line-height:1.5;}
        .dsh-vm-dir-list{margin:10px 16px 0;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;max-height:290px;min-height:120px;overflow-y:auto;background:var(--dsw-alias-bg-layer-2);}
        .dsh-vm-dir-item{display:flex;width:100%;align-items:center;gap:8px;padding:8px 12px;border:0;background:transparent;color:var(--dsw-alias-label-primary);font-size:13px;text-align:left;cursor:pointer;}
        .dsh-vm-dir-item:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);}
        .dsh-vm-dir-item:disabled{opacity:.6;cursor:default;}
        .dsh-vm-dir-empty{padding:24px 12px;text-align:center;font-size:12px;color:var(--dsw-alias-label-tertiary);}
        .dsh-vm-dir-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:14px 16px;}
        .dsh-vm-dir-foot-right{display:flex;align-items:center;gap:8px;}
        .dsh-vm-price{display:inline-flex;align-items:center;gap:6px;}
        .dsh-vm-price-input{width:104px;min-height:30px;padding:4px 8px;text-align:right;}
        .dsh-vm-price-unit{font-size:12px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;}
        .dsh-vm-switch{position:relative;flex:none;width:36px;height:20px;padding:0;border:0;border-radius:999px;background:var(--dsw-alias-border-l3);cursor:pointer;transition:background .15s;}
        .dsh-vm-switch[aria-checked="true"]{background:var(--dsw-alias-button-primary-fill);}
        .dsh-vm-switch:disabled{cursor:default;opacity:.5;}
        .dsh-vm-switch::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-primary-foreground);box-shadow:0 1px 2px rgba(0,0,0,.18);transition:transform .15s;}
        .dsh-vm-switch[aria-checked="true"]::after{transform:translateX(16px);}
        .dsh-vm-badge{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-primary) 6%,transparent);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1;font-weight:500;white-space:nowrap;}
        .dsh-vm-badge.ok{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent);color:var(--dsw-alias-state-success-primary);}
        .dsh-vm-badge.warn{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 12%,transparent);color:var(--dsw-alias-state-warn-primary);}
        .dsh-vm-badge.error{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent);color:var(--dsw-alias-state-error-primary);}
        .dsh-vm-banner{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:9px 12px;border:1px solid transparent;border-radius:var(--dsw-radius-md);font-size:12px;line-height:1.6;}
        .dsh-vm-banner.ok{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 25%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 8%,transparent);color:var(--dsw-alias-label-primary);}
        .dsh-vm-banner.error{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 25%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 7%,transparent);color:var(--dsw-alias-state-error-primary);}
        .dsh-vm-banner.warn{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 25%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 8%,transparent);color:var(--dsw-alias-label-primary);}
        .dsh-vm-banner-text{flex:1;min-width:0;word-break:break-word;white-space:pre-wrap;}
        .dsh-vm-loading{display:flex;align-items:center;gap:8px;padding:28px 0;color:var(--dsw-alias-label-tertiary);font-size:13px;}
        .dsh-vm-spinner{display:inline-block;flex:none;width:14px;height:14px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:dsh-vm-spin .8s linear infinite;}
        @keyframes dsh-vm-spin{to{transform:rotate(360deg);}}
        .dsh-vm-platforms{display:flex;flex-direction:column;gap:10px;padding:12px 14px;background:var(--dsw-alias-settings-card-fill);border:1px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-lg);}
        .dsh-vm-platform-tags{display:flex;flex-wrap:wrap;gap:8px;}
        .dsh-vm-platform-tag{display:inline-flex;align-items:center;min-height:24px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;font-weight:500;white-space:nowrap;}
        .dsh-vm-platforms .dsh-vm-hint{margin:0;}
        .dsh-vm-accounts{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;align-items:stretch;}
        .dsh-vm-account{display:flex;flex-direction:column;gap:10px;padding:14px 16px;background:var(--dsw-alias-settings-card-fill);border:1px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-lg);min-width:0;box-sizing:border-box;height:100%;}
        .dsh-vm-account-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:24px;}
        .dsh-vm-account-title{margin:0;font-size:14px;font-weight:600;}
        .dsh-vm-account-desc{margin:0;font-size:12px;line-height:1.65;color:var(--dsw-alias-label-tertiary);min-height:4.95em;}
        .dsh-vm-account-meta{display:flex;flex-direction:column;gap:5px;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);}
        .dsh-vm-account-meta-row{display:flex;justify-content:space-between;gap:12px;}
        .dsh-vm-account-meta-key{flex:none;white-space:nowrap;color:var(--dsw-alias-label-tertiary);}
        .dsh-vm-account-meta-value{min-width:0;text-align:right;word-break:break-word;}
        .dsh-vm-account-body{display:flex;flex-direction:column;gap:10px;flex:1 1 auto;min-height:0;}
        .dsh-vm-account-body .dsh-vm-hint{margin:0;}
        .dsh-vm-account-actions{display:flex;flex-wrap:wrap;gap:8px;}
        .dsh-vm-account-actions-bottom{margin-top:auto;padding-top:2px;}
        .dsh-vm-account .dsh-vm-btn{min-width:84px;}
        .dsh-vm-qr{display:flex;flex-direction:column;align-items:center;gap:8px;padding:12px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);}
        .dsh-vm-browser-qr{align-items:flex-start;padding:14px 16px;background:var(--dsw-alias-bg-layer-2);}
        .dsh-vm-browser-qr .dsh-vm-qr-text{text-align:left;}
        .dsh-vm-qr-image{display:block;width:176px;height:176px;padding:6px;box-sizing:border-box;border-radius:8px;background:#fff;}
        .dsh-vm-qr-text{margin:0;text-align:center;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);}
        .dsh-vm-qr-error{color:var(--dsw-alias-state-error-primary);}
        .dsh-vm-code{display:block;margin-top:6px;padding:8px 10px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-label-primary) 4%,transparent);color:var(--dsw-alias-label-secondary);font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Consolas,monospace);font-size:11px;line-height:1.55;word-break:break-all;white-space:normal;}
        .dsh-vm-list{display:flex;flex-direction:column;}
        .dsh-vm-list-row{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:11px 0;border-top:1px solid var(--dsw-alias-border-l3);}
        .dsh-vm-list-row:first-child{border-top:0;}
        .dsh-vm-list-main{flex:1;min-width:0;}
        .dsh-vm-list-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);font-weight:500;}
        .dsh-vm-list-meta{display:flex;flex-wrap:wrap;gap:6px 10px;margin-top:3px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);}
        .dsh-vm-list-side{display:flex;flex-direction:column;align-items:flex-end;gap:5px;flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;}
        .dsh-vm-empty{padding:16px 0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.6;}
        .dsh-vm-actions{display:flex;flex-wrap:wrap;gap:8px;}
        .dsh-vm-stack{display:flex;flex-direction:column;gap:8px;}
        .dsh-vm-inline{display:flex;align-items:center;flex-wrap:wrap;gap:8px;}
        .dsh-vm-hint{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.65;}
        .dsh-vm-price-note{margin:6px 0 2px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.65;}
        .dsh-vm-result{margin-top:4px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:color-mix(in srgb,var(--dsw-alias-label-primary) 2.5%,transparent);font-size:12px;line-height:1.65;color:var(--dsw-alias-label-secondary);}
        .dsh-vm-result.ok{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 25%,transparent);}
        .dsh-vm-result.error{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 25%,transparent);}
        .dsh-vm-kv{display:grid;grid-template-columns:88px minmax(0,1fr);gap:5px 10px;margin:0;}
        .dsh-vm-kv dt{color:var(--dsw-alias-label-tertiary);}
        .dsh-vm-kv dd{margin:0;min-width:0;color:var(--dsw-alias-label-secondary);word-break:break-word;}
        .dsh-vm-pre{margin:0;white-space:pre-wrap;word-break:break-word;font:inherit;}
        .dsh-vm-detail{margin-top:4px;padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l3);font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);}
        .dsh-vm-button-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;}
        .dsh-vm-clear-confirm{padding:10px 12px;border-radius:var(--dsw-radius-md);border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 25%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 7%,transparent);display:flex;flex-direction:column;gap:8px;font-size:12px;color:var(--dsw-alias-label-primary);}
        .dsh-vm-nowrap{white-space:nowrap;}
        @media (max-width:640px){
          .dsh-vm-head{flex-wrap:wrap;}
          .dsh-vm-row{flex-wrap:wrap;align-items:flex-start;}
          .dsh-vm-row-control{width:100%;justify-content:flex-start;}
          .dsh-vm-accounts{grid-template-columns:1fr;}
          .dsh-vm-select{max-width:100%;}
        }
      `
    }

    function SettingsSpinner({ label }) {
      return h('div', { className: 'dsh-vm-loading' },
        h('span', { className: 'dsh-vm-spinner', 'aria-hidden': true }),
        h('span', null, label))
    }

    function VideoSettingsIcon({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': true,
        style: { display: 'block', flex: 'none' },
      },
      h('rect', {
        x: 1.5, y: 2.5, width: 13, height: 11, rx: 2,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.4,
      }),
      h('path', { d: 'M6.2 5.2v5.6l4.5-2.8-4.5-2.8Z', fill: 'currentColor' }))
    }

    function SettingsBadge({ tone, children }) {
      return h('span', { className: `dsh-vm-badge${tone === undefined ? '' : ` ${tone}`}` }, children)
    }

    function FolderGlyph({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        'aria-hidden': true,
        focusable: 'false',
      },
      h('path', {
        d: 'M1.75 4.1c0-.5.4-.9.9-.9h3.1l1.3 1.4h6.35c.5 0 .9.4.9.9v6.4c0 .5-.4.9-.9.9H2.65c-.5 0-.9-.4-.9-.9V4.1Z',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinejoin: 'round',
      }))
    }

    /**
     * In-app directory browser dialog. Opens at the currently selected directory,
     * lets the user browse into subfolders / parent / drives and pick a folder,
     * and also offers opening that folder in the OS file manager.
     */
    function DirectoryPickerDialog({
      kind, api, t, initialPath, onSelect, onClose, onFallbackPicker,
    }) {
      const [listing, setListing] = useState(null)
      const [busy, setBusy] = useState(true)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [pathDraft, setPathDraft] = useState(initialPath || '')
      const [backendOld, setBackendOld] = useState(false)
      const aliveRef = useRef(true)
      const closeRef = useRef(onClose)
      closeRef.current = onClose

      useEffect(() => {
        aliveRef.current = true
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            closeRef.current()
          }
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => {
          aliveRef.current = false
          window.removeEventListener('keydown', onKeyDown, true)
        }
      }, [])

      async function goTo(target, isInitial = false) {
        if (busy && !isInitial) return
        setBusy(true)
        setError('')
        try {
          const result = await api.listDirectory(target || '')
          if (!aliveRef.current) return
          if (result === null || result === undefined || result.ok === false || typeof result.path !== 'string') {
            throw new Error(result?.message ?? t('folderPickerFailed'))
          }
          setListing(result)
          setPathDraft(result.path)
          setNotice(result.missing ? t('dirBrowserMissing') : '')
        } catch (problem) {
          if (!aliveRef.current) return
          if (isInitial) {
            // Host has not been restarted into a version with listDirectory yet.
            setBackendOld(true)
            return
          }
          setError(safeErrorText(problem) || t('folderPickerFailed'))
        } finally {
          if (aliveRef.current) setBusy(false)
        }
      }

      useEffect(() => {
        void goTo(initialPath, true)
      }, [])

      const currentPath = typeof listing?.path === 'string' ? listing.path : ''
      const folders = Array.isArray(listing?.directories) ? listing.directories : []
      const roots = Array.isArray(listing?.roots) ? listing.roots : []
      const parent = typeof listing?.parent === 'string' ? listing.parent : ''
      const home = typeof listing?.home === 'string' ? listing.home : ''
      const title = kind === 'download' ? t('dirBrowserTitleDownload') : t('dirBrowserTitleLibrary')

      const bodyNodes = backendOld
        ? [
          h('div', { className: 'dsh-vm-dir-empty', style: { padding: '24px 20px', lineHeight: 1.7, textAlign: 'left', fontSize: '13px' } },
            t('dirBrowserBackendOld')),
        ]
        : [
          h('div', { className: 'dsh-vm-dir-toolbar' },
            h(SettingsButton, {
              variant: 'secondary', small: true,
              disabled: busy || parent === '',
              onClick: () => void goTo(parent),
            }, t('dirBrowserUp')),
            h(SettingsButton, {
              variant: 'secondary', small: true,
              disabled: busy || home === '',
              onClick: () => void goTo(home),
            }, t('dirBrowserHome')),
            h('input', {
              type: 'text',
              className: 'dsh-vm-input dsh-vm-dir-path',
              spellCheck: false,
              placeholder: t('dirBrowserPathPlaceholder'),
              'aria-label': t('dirBrowserPathPlaceholder'),
              value: pathDraft,
              onChange: (event) => setPathDraft(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter' && pathDraft.trim() !== '') {
                  event.preventDefault()
                  void goTo(pathDraft.trim())
                }
              },
            }),
            h(SettingsButton, {
              variant: 'secondary', small: true,
              disabled: busy || pathDraft.trim() === '',
              onClick: () => void goTo(pathDraft.trim()),
            }, t('dirBrowserGo'))),
          roots.length > 0
            ? h('div', { className: 'dsh-vm-dir-roots' },
              roots.map((root) => h('button', {
                key: root,
                type: 'button',
                className: `dsh-vm-dir-root${currentPath.startsWith(root.replace(/[\\/]+$/u, '')) ? ' active' : ''}`,
                disabled: busy,
                onClick: () => void goTo(root),
              }, root)))
            : null,
          h('div', { className: 'dsh-vm-dir-current' }, `${t('dirBrowserCurrentLabel')}${currentPath || pathDraft}`),
          notice !== '' ? h('div', { className: 'dsh-vm-dir-notice' }, notice) : null,
          error !== '' ? h('div', { className: 'dsh-vm-dir-error' }, error) : null,
          h('div', { className: 'dsh-vm-dir-list', role: 'listbox', 'aria-label': t('dirBrowserFoldersLabel') },
            busy && listing === null
              ? h('div', { className: 'dsh-vm-dir-empty' }, t('dirBrowserLoading'))
              : folders.length === 0
                ? h('div', { className: 'dsh-vm-dir-empty' }, t('dirBrowserEmpty'))
                : folders.map((folder) => h('button', {
                  key: folder.path,
                  type: 'button',
                  className: 'dsh-vm-dir-item',
                  disabled: busy,
                  title: folder.path,
                  onClick: () => void goTo(folder.path),
                }, h(FolderGlyph, { size: 14 }), h('span', null, folder.name)))),
          listing?.truncated ? h('div', { className: 'dsh-vm-dir-current' }, t('dirBrowserTruncated')) : null,
        ]

      const footerNode = backendOld
        ? h('div', { className: 'dsh-vm-dir-foot' },
          h(SettingsButton, { variant: 'secondary', onClick: onFallbackPicker }, t('dirBrowserUseSystemPicker')),
          h('div', { className: 'dsh-vm-dir-foot-right' },
            h(SettingsButton, { variant: 'primary', onClick: onClose }, t('dirBrowserClose'))))
        : h('div', { className: 'dsh-vm-dir-foot' },
          h(SettingsButton, {
            variant: 'secondary',
            disabled: currentPath === '',
            onClick: () => void (async () => {
              setError('')
              try {
                const result = await api.openInFileManager(currentPath)
                if (!result || result.ok !== true) {
                  setError(typeof result?.message === 'string' && result.message !== '' ? result.message : t('openFolderFailed'))
                }
              } catch (problem) {
                setError(`${t('openFolderFailed')}：${safeErrorText(problem)}`)
              }
            })(),
          }, t('dirBrowserOpenExplorer')),
          h('div', { className: 'dsh-vm-dir-foot-right' },
            h(SettingsButton, { variant: 'secondary', onClick: onClose }, t('dirBrowserCancel')),
            h(SettingsButton, {
              variant: 'primary',
              disabled: busy || currentPath === '',
              onClick: () => onSelect(currentPath),
            }, t('dirBrowserChooseThis'))))

      return h('div', {
        className: 'dsh-vm-dir-overlay',
        role: 'presentation',
        onMouseDown: (event) => {
          if (event.target === event.currentTarget) onClose()
        },
      },
      h('div', {
        className: 'dsh-vm-dir-modal',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': title,
      },
      h('div', { className: 'dsh-vm-dir-head' },
        h('span', null, title),
        h('button', {
          type: 'button',
          className: 'dsh-vm-dir-close',
          title: t('dirBrowserClose'),
          'aria-label': t('dirBrowserClose'),
          onClick: onClose,
        }, '×')),
        ...bodyNodes,
        footerNode))
    }


    function SettingsSwitch({ checked, onChange, disabled, label }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked,
        'aria-label': label,
        className: 'dsh-vm-switch',
        disabled,
        onClick: () => onChange(!checked),
      })
    }

    function SettingsSelect({ value, onChange, options, disabled, label }) {
      return h('select', {
        className: 'dsh-vm-select',
        value,
        disabled,
        'aria-label': label,
        onChange: (event) => onChange(event.target.value),
      }, options.map((option) => h('option', { key: option.value, value: option.value }, option.label)))
    }

    function SettingsButton({
      children, onClick, variant = 'secondary', disabled = false, small = false, title, busy = false,
    }) {
      const className = `dsh-vm-btn dsh-vm-btn-${variant}${small ? ' dsh-vm-btn-small' : ''}`
      return h('button', {
        type: 'button',
        className,
        onClick,
        disabled,
        title,
        'aria-busy': busy ? 'true' : undefined,
      }, busy ? h('span', { className: 'dsh-vm-spinner', 'aria-hidden': true }) : null, children)
    }

    function SettingsInfoRow({ label, description, children }) {
      return h('div', { className: 'dsh-vm-row' },
        h('div', { className: 'dsh-vm-row-main' },
          h('div', { className: 'dsh-vm-label' }, label),
          description === undefined || description === null || description === ''
            ? null
            : h('div', { className: 'dsh-vm-desc' }, description)),
        h('div', { className: 'dsh-vm-row-control' }, children))
    }

    /**
     * A local text field for a nullable non-negative price. It commits on blur
     * or Enter so each keystroke does not save (and redraw) the settings page.
     */
    function SettingsPriceInput({ value, onCommit, disabled = false, label, unit, placeholder }) {
      const shown = value === null || value === undefined ? '' : String(value)
      const [text, setText] = useState(shown)
      const [invalid, setInvalid] = useState(false)
      useEffect(() => {
        setText(shown)
        setInvalid(false)
      }, [shown])

      const commit = () => {
        const trimmed = text.trim().replace(',', '.')
        if (trimmed === '') {
          setInvalid(false)
          if (value !== null && value !== undefined) onCommit(null)
          return
        }
        const number = Number(trimmed)
        if (!Number.isFinite(number) || number < 0) {
          setInvalid(true)
          return
        }
        setInvalid(false)
        const rounded = Math.round(number * 10000) / 10000
        if (value !== null && value !== undefined && Math.abs(Number(value) - rounded) < 1e-9) return
        onCommit(rounded)
      }

      return h('div', { className: 'dsh-vm-price' },
        h('span', { className: 'dsh-vm-price-unit', 'aria-hidden': true }, '¥'),
        h('input', {
          type: 'text',
          inputMode: 'decimal',
          className: 'dsh-vm-input dsh-vm-price-input',
          value: text,
          placeholder,
          disabled,
          'aria-label': label,
          'aria-invalid': invalid ? 'true' : undefined,
          style: invalid ? { borderColor: 'var(--dsw-alias-state-error-primary)' } : undefined,
          onChange: (event) => {
            setText(event.target.value)
            if (invalid) setInvalid(false)
          },
          onBlur: commit,
          onKeyDown: (event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              event.currentTarget.blur()
            }
          },
        }),
        h('span', { className: 'dsh-vm-price-unit' }, unit))
    }

    function SettingsSectionHead({ title, description }) {
      return h('div', { className: 'dsh-vm-section-head' },
        h('h3', null, title),
        description === undefined || description === null || description === ''
          ? null
          : h('p', null, description))
    }

    const VIDEO_MODE_UI_ZH = {
      nav: '视频模式',
      title: '视频模式',
      subtitle: '设置视频读取、账号、缓存和电脑操作的默认行为。',
      platformsTitle: '支持平台',
      platformsDesc: '可直接粘贴视频链接、BV 号、抖音分享文案、YouTube / X / Instagram 链接，或本地视频 / 音频文件的绝对路径。',
      platformTagBilibili: '哔哩哔哩',
      platformTagDouyin: '抖音 · 视频 / 图文',
      platformTagYoutube: 'YouTube',
      platformTagX: 'X (Twitter) · 视频 / 图片',
      platformTagInstagram: 'Instagram · 视频 / 图片',
      platformTagLocal: '本地视频 / 音频文件',
      platformTagDirect: '直链视频 / 音频',
      platformsNote: 'YouTube 由插件内置的 yt-dlp 解析，无需在这里登录；B 站 / 抖音登录可提高需要登录的字幕和受限内容的成功率。本地文件请粘贴绝对路径（支持 mp4 / mkv / mov / webm / mp3 / wav / m4a 等），探测和抽帧在本机完成，原文件不会被移动或上传。其它网页目前只读取标题与简介。',
      platformsProxyNote: 'X 与 Instagram 仅支持「视频 + 图片」下载（走 download_video 纯下载，不解析内容），且需代理访问：请配置环境变量 DSH_VIDEO_MODE_PROXY=http://127.0.0.1:端口，或启用系统代理；无代理时会提示「网络不可达」，登录也解决不了代理问题。公开内容匿名即可下载；私密账号、年龄限制、登录墙等受限内容需先在下方「平台账号」登录 X / Instagram。图片为原图无水印（X 为原画质原图；IG 轮播帖仅首图、最高 1080px）。',
      refresh: '刷新',
      refreshing: '刷新中…',
      loading: '正在加载视频模式设置…',
      retry: '重试',
      dismiss: '关闭',
      saved: '设置已保存',
      loadFailed: '设置加载失败',
      saveFailed: '保存失败',
      actionFailed: '操作失败',
      hostUnavailable: '视频模式设置接口未加载：请完整重启 DSH。',
      accountsTitle: '平台账号',
      accountsDesc: '哔哩哔哩、抖音、X 与 Instagram 可在此登录，YouTube 与本地文件无需登录；X / Instagram 的公开内容无需登录，受限内容登录后才能下载。登录后，受限视频、字幕和图文更容易读取；凭据只保存在本机 DSH 凭据库中，设置页不会显示明文。',
      bilibili: '哔哩哔哩',
      douyin: '抖音',
      x: 'X (Twitter)',
      instagram: 'Instagram',
      configured: '已配置',
      notConfigured: '未配置',
      loggedIn: '已登录',
      loggingIn: '登录中…',
      biliDesc: '扫码登录后可读取需要登录的字幕和部分受限内容。',
      douyinDesc: '推荐用抖音 App 扫码登录。不保证绕过验证码、私密作品或已删除内容。',
      xDesc: '在独立浏览器窗口里登录 X 后，可下载私密账号、年龄限制、登录墙等需要登录的内容；公开内容无需登录，代理仍需自行配置。',
      igDesc: '在独立浏览器窗口里登录 Instagram 后，可下载需要登录的内容；公开内容无需登录，代理仍需自行配置。',
      socialLogin: '登录',
      socialRelogin: '重新登录',
      socialCancel: '取消登录',
      socialLoginVerifying: '已检测到登录，正在确认账号…',
      socialLoginSuccess: '登录成功',
      socialLoginCancelled: '已取消登录',
      socialLoggedOut: '已退出登录',
      socialVerified: '登录态可用',
      xLoginWaiting: '登录窗口已打开，请在窗口中登录 X（需要代理）；登录完成后关闭该窗口，插件会自动读取并保存登录态…',
      igLoginWaiting: '登录窗口已打开，请在窗口中登录 Instagram（需要代理）；登录完成后关闭该窗口，插件会自动读取并保存登录态…',
      xLoginHint: '会打开一个独立的浏览器窗口（不开放调试端口）并显示 X 自己的登录页。请在该窗口里完成登录，登录完成后关闭这个窗口，插件会自动读取登录态并保存。若出现验证码或二次验证，请按提示完成；不会绕过验证码，也不会在这里显示 Cookie 明文。',
      igLoginHint: '会打开一个独立的浏览器窗口（不开放调试端口）并显示 Instagram 自己的登录页。请在该窗口里完成登录，登录完成后关闭这个窗口，插件会自动读取登录态并保存。若出现验证码或二次验证，请按提示完成；不会绕过验证码，也不会在这里显示 Cookie 明文。',
      // Shown under the status box while the login window is open; the status
      // text already says "close the window and the login is read", so this
      // only adds what the status does not.
      socialLoginActiveHint: '如遇验证码或二次验证，请在登录窗口中按提示完成；插件不会绕过验证码，也不会在这里显示 Cookie 明文。',
      loginWindowTitle: '登录窗口与 profile',
      loginWindowDesc: 'X / Instagram 登录使用独立浏览器窗口；每个平台的登录 profile 会一直保留，以便平台记住这台设备。',
      loginBrowser: '登录窗口浏览器',
      loginBrowserDesc: '打开登录窗口时优先使用的浏览器；需要本机已安装 Microsoft Edge 或 Google Chrome。',
      loginBrowserEdge: 'Microsoft Edge',
      loginBrowserChrome: 'Google Chrome',
      loginProfileDir: '登录 profile 目录',
      loginProfileDirPlaceholder: '留空使用默认持久目录',
      loginProfileDirHint: '留空 = 使用默认持久目录；自定义目录需为绝对路径，不能是磁盘根目录、主目录或系统目录。',
      loginProfileDirSave: '保存 profile 目录',
      loginProfileDirSaved: '登录 profile 目录已更新',
      loginProfileDirSame: '已经是当前的登录 profile 目录',
      qrLogin: '扫码登录',
      qrRelogin: '重新扫码',
      testConnection: '测试连接',
      logout: '退出登录',
      accountLabel: '账号',
      uidLabel: 'UID',
      cookieFields: 'Cookie 字段数',
      updatedAtLabel: '更新时间',
      qrTitle: '扫码登录哔哩哔哩',
      qrHint: '用哔哩哔哩手机客户端扫描二维码，并在手机上确认登录。',
      biliBodyHint: '扫码登录后会将登录状态保存在本机；可用“测试连接”检查当前凭据是否可用。',
      qrAlt: '哔哩哔哩登录二维码',
      qrWaiting: '等待扫码…',
      qrScanned: '已扫码，请在手机上确认',
      qrExpired: '二维码已过期，请重新生成',
      qrRegenerate: '重新生成',
      douyinQrLogin: '抖音扫码登录',
      douyinQrRelogin: '重新扫码',
      douyinQrWaiting: '请用抖音 App 扫描窗口中的二维码并确认。',
      douyinQrVerifying: '已扫码，正在确认账号…',
      douyinQrCancel: '取消扫码',
      douyinQrCancelled: '已取消抖音扫码',
      douyinQrSuccess: '抖音扫码登录成功',
      douyinQrBrowserHint: '会打开一个独立的 Edge 扫码窗口，二维码在窗口里显示。登录完成后会自动保存 Cookie 并关闭临时窗口；二维码加载可能需要几秒。若窗口要求二次验证，请按提示完成。',
      // Shown under the status box while the Douyin QR window is open (the
      // window is already open, so the "a window will open" wording is dropped).
      douyinQrActiveHint: '二维码在窗口里显示，加载可能需要几秒；登录完成后会自动保存 Cookie 并关闭临时窗口。若窗口要求二次验证，请按提示完成。',
      biliLoggedOut: '已退出 B 站登录',
      douyinCleared: '已清除抖音 Cookie',
      biliLoginSuccess: 'B 站登录成功',
      biliVerified: 'B 站连接正常',
      douyinVerified: '抖音 Cookie 可用',
      notLoggedIn: '还没有登录',
      viewingTitle: '观看与转写',
      viewingDesc: '这些是 watch_video 未显式传参时的默认值；Agent 仍可按次覆盖。',
      framesPerBatch: '每批画面数',
      framesDesc: '每次最多返回多少帧；越多看到的内容越多，token 也越多。',
      framesUnit: '张',
      density: '看片密度',
      densityDesc: '自动约 60 帧铺满全片，精细约 120 帧。',
      densityAuto: '自动',
      densityFine: '精细',
      parseLevel: '解析等级',
      parseLevelDesc: '在输入框左下角随时可改。决定 watch_video 默认怎样解析视频；Agent 仍可按次显式覆盖。',
      parseLevelAuto: '自动',
      parseLevelStandard: '标准',
      parseLevelDense: '精细',
      parseLevelAutoDesc: '先探测时长和预计消耗，短片按批看，教程类单次全片学习，超过 60 分钟先征求同意。',
      parseLevelStandardDesc: '单次调用覆盖全片，约 90–120 帧，默认每 6 帧拼成总览图（约 15–20 张）；单帧细节按需取证。',
      parseLevelDenseDesc: '分段高密度，目标约 300 帧、每段最多 20 帧，默认拼成总览图、多次调用直到覆盖全片；单帧细节按需取证。',
      parseLevelEfficient: '高效',
      parseLevelEfficientDesc: '最省 token：低分辨率按画面变化去重，有字幕/转写时以文本为主；细节再按需高清重看。',
      parseLevelSeatHint: '选择视频解析等级',
      parseLevelChanged: '解析等级已切换',
      priceTitle: '费用估算',
      priceDesc: '可直接选择 DeepSeek 官方价格预设，或改用自定义单价。探测按当前峰谷时段和语音服务给出“画面输入参考”估算，并附带整轮粗估区间；单价只保存在本机，不读取账户余额或平台账单。',
      priceModelPreset: '模型价格预设',
      priceModelPresetDesc: '内置 DeepSeek 官方 API 价格。视频画面按输入 token（缓存未命中）估算；「自动峰谷」按北京时间周一至周五 9:00–12:00、14:00–18:00 为高峰，其余为半价空闲时段（未内置法定节假日调整）。V4 Pro 不支持图像理解，需要看画面时请用 V4.1 Flash。',
      priceModelFlashAuto: 'DeepSeek V4.1 Flash · 自动峰谷',
      priceModelFlashPeak: 'DeepSeek V4.1 Flash · 高峰',
      priceModelFlashOffPeak: 'DeepSeek V4.1 Flash · 空闲',
      priceModelProAuto: 'DeepSeek V4 Pro · 自动峰谷',
      priceModelProPeak: 'DeepSeek V4 Pro · 高峰',
      priceModelProOffPeak: 'DeepSeek V4 Pro · 空闲',
      priceCustom: '自定义',
      priceNone: '不估算',
      priceInput: '模型输入单价',
      priceInputDesc: '仅在选择「自定义」时生效：当前模型每百万输入 token 的价格（包含图片视觉 token）。',
      priceInputUnit: '元 / 百万 token',
      priceSpeechPreset: '语音价格预设',
      priceSpeechPresetDesc: 'DeepSeek ASR 官方语音识别价：限时 5 折 ¥0.39/小时（约 ¥0.0065/分钟），刊例价 ¥0.78/小时（约 ¥0.013/分钟）；本地 SenseVoice 免费。「自动」按当前语音服务选择；优惠结束或使用其他服务时请改选或自定义。',
      priceSpeechAuto: '自动（按当前语音服务）',
      priceSpeechDeepSeekPromo: 'DeepSeek ASR · 限时 5 折',
      priceSpeechDeepSeekList: 'DeepSeek ASR · 刊例价',
      priceSpeechLocalFree: '本地 SenseVoice · 免费',
      priceSpeech: '语音转写单价',
      priceSpeechDesc: '仅在选择「自定义」时生效：所配置语音识别服务每转写 1 分钟音频的价格。',
      priceSpeechUnit: '元 / 分钟',
      priceUnset: '未设置',
      priceCurrent: '当前估算',
      pricePeak: '高峰时段',
      priceOffPeak: '空闲时段',
      priceCacheMiss: '缓存未命中',
      priceFree: '免费',
      priceNotEstimatedModel: '不估算模型费用',
      priceNotEstimatedSpeech: '不估算语音费用',
      priceSpeechNoService: '未检测到可用语音服务，暂不估算语音费用',
      priceSpeechUnknownProvider: '当前语音服务没有内置价格，请改选预设或自定义',
      priceHint: '口径说明：标准/精细默认每 6 帧拼成一张 2×3 总览图；画面按 DeepSeek 视觉 token 规则（14px patch、最多 1024 token/图）估算，640px 概览与拼图 token 可能不同。旁白文字约 200 token/分钟，每次调用另有 400 token 文本开销。“画面输入参考”只含解析调用的输入 token；整轮粗估约为参考的 2.5–6 倍并设最低区间，尝试覆盖系统提示、模型思考/回复、工具调用、笔记生成与多轮缓存输入，但受模型、推理等级、缓存命中与步骤数影响，误差可能很大。语音转写另计。价格来自 DeepSeek 官方定价页（2026-12-28）；峰谷时段、限时优惠和模型价格可能变化，实际以平台账单为准。',
      transcribe: '旁白转写',
      transcribeDesc: '想稳定转写旁白（教程、口播）请选「总是」；「自动兜底」只在没有可用画面时才转写。也可以在对话里明确让 Agent 转写。音频会交给所选语音服务，可能按时长计费；已转写片段会缓存。',
      transcribeOff: '关闭',
      transcribeAuto: '自动兜底',
      transcribeAlways: '总是',
      comments: '默认读取热评',
      commentsDesc: 'Agent 未显式指定时读取热评。',
      danmaku: '默认读取弹幕',
      danmakuDesc: '目前仅 B 站；数量很多时只取节选。',
      subtitles: '尝试读取字幕',
      subtitlesDesc: '优先读取中文字幕；需要登录时使用已配置账号。',
      asrProvider: '语音识别 Provider',
      asrProviderDesc: '「自动」会优先使用已就绪的识别服务；若不可用，请选择一个具体服务，并确认已登录 DeepSeek 账号或配置好 DEEPSEEK_API_KEY。',
      asrUnavailable: '未检测到语音识别服务',
      asrSetup: '开启方法：在左侧「插件」→ 实验性 →「语音输入」中启用插件，然后完整重启 DSH。DeepSeek 云端识别需要登录 DeepSeek 账号或配置 DEEPSEEK_API_KEY；本地 SenseVoice 需要先下载模型。启用后回到这里选择 Provider。',
      asrNotReady: '语音服务已加载，但还没有就绪的识别 Provider。请确认已登录 DeepSeek 账号或配置 DEEPSEEK_API_KEY；若使用本地 SenseVoice，请先下载模型。也可以选择具体的 Provider 后重试。',
      asrAuto: '自动',
      libraryTitle: '缓存与知识库',
      libraryDesc: '抽到的帧、图文图片、转写和笔记都保存在本地；可自定义视频库目录，清空缓存不会删除笔记。',
      libraryPath: '视频库路径',
      libraryPathPlaceholder: '例如 D:\\DSH\\video-library',
      libraryPathHint: '点右侧文件夹图标会打开目录选择窗口并定位到当前选择的目录，可继续浏览选择其它目录（也可在窗口里在文件管理器中打开）。“仅切换目录”不会移动旧数据；“迁移并切换”会复制现有内容到新目录，旧目录仍保留。',
      librarySavePath: '仅切换目录',
      libraryMigrate: '迁移并切换',
      libraryPathSaved: '视频库目录已更新',
      libraryPathSame: '新目录和当前视频库是同一个目录',
      libraryCount: '记录数量',
      libraryBytes: '占用空间',
      libraryNotes: '已有笔记',
      libraryEmpty: '还没有看过的视频或图文。',
      frameCountUnit: '帧',
      imageCountUnit: '图',
      notesYes: '有笔记',
      notesNo: '无笔记',
      clearFrames: '清空帧缓存',
      clearTranscripts: '清空转写',
      clearAll: '清空帧与转写',
      confirmFrames: '确定清空所有帧缓存吗？笔记会保留。',
      confirmTranscripts: '确定清空所有转写吗？笔记会保留。',
      confirmAll: '确定清空所有帧和转写吗？笔记会保留。',
      confirmClear: '确认清空',
      cleared: '缓存已清理',
      exportNotes: '导出笔记',
      exported: '笔记已导出',
      exportPath: '导出文件',
      exportNone: '还没有可导出的笔记',
      exportFailed: '导出失败',
      downloadTitle: '下载设置',
      downloadDesc: '「只下载」模式会把视频/音频保存到这里的下载目录；不读取内容、不抽帧、不转写，也不会写入视频库或知识库。只有你在对话里之后明确要求解析时，才会访问下载文件的内容。',
      downloadPath: '下载保存目录',
      downloadPathPlaceholder: '例如 D:\\Videos\\dsh-video-mode',
      downloadPathHint: '点右侧文件夹图标会打开目录选择窗口，直接定位在当前选择的目录（为空则定位在当前下载目录），可在窗口里继续选择目录或在文件管理器中打开；选定填入后点「保存下载目录」生效。YouTube / B 站 / 抖音下载使用内置 yt-dlp；视频下载需要本机 FFmpeg（合并音视频或提取 MP3）。',
      downloadPathSave: '保存下载目录',
      downloadPathSaved: '下载目录已更新',
      downloadPathSame: '已经是当前的下载目录',
      downloadCurrentDir: '当前下载目录',
      chooseFolder: '打开当前目录并选择文件夹',
      dirBrowserTitleDownload: '选择下载目录',
      dirBrowserTitleLibrary: '选择视频库目录',
      dirBrowserClose: '关闭',
      dirBrowserUp: '上一级',
      dirBrowserHome: '主目录',
      dirBrowserGo: '转到',
      dirBrowserPathPlaceholder: '输入目录绝对路径后按回车跳转',
      dirBrowserCurrentLabel: '当前所在目录：',
      dirBrowserFoldersLabel: '子文件夹列表（点击进入）',
      dirBrowserLoading: '正在读取目录…',
      dirBrowserEmpty: '这个文件夹下面没有子文件夹，可直接点下方「选择此目录」。',
      dirBrowserTruncated: '子文件夹较多，仅显示前 500 个。',
      dirBrowserMissing: '原目录还不存在，已先定位到最近的已有上级目录。',
      dirBrowserOpenExplorer: '在文件管理器中打开',
      dirBrowserCancel: '取消',
      dirBrowserChooseThis: '选择此目录',
      dirBrowserBackendOld: '当前运行的还是旧版后端（尚未重启加载新接口），所以现在无法读取目录列表。请先完整退出并重新打开 DSH：重启后点击文件夹图标就会直接在当前选择的目录打开本窗口，并能继续选择其它目录或在文件管理器中打开。如果需要现在临时选目录，也可以点左下角「使用系统文件夹选择器」。',
      dirBrowserUseSystemPicker: '使用系统文件夹选择器',
      folderPickerFailed: '无法打开文件夹选择器（当前会话可能不支持或处于远程模式），请手动填写绝对路径。',
      openCurrentFolder: '打开当前目录',
      openFolderFailed: '无法打开当前目录（当前会话可能不是本机桌面环境，或没有桌面打开权限）。',
      desktopTitle: '电脑操作与诊断',
      desktopDesc: '桌面工具按需加载，只把本次需要的工具加入上下文，不会把全部 schema 塞进每次请求。',
      desktopEnabled: '允许视频模式操作电脑',
      desktopEnabledDesc: '关闭后，Agent 无法调用 agent-desktop 的任何工具。',
      desktopStatus: 'agent-desktop',
      version: '版本',
      adminLabel: '运行权限',
      adminYes: '已以管理员身份运行',
      adminNo: '标准权限运行',
      adminHint: '普通权限即可操作普通程序，不需要管理员；只有目标程序以管理员运行时才需要 DSH 同样提权。若快照失败并提示 lease_directory_untrusted，请确认 agent-desktop 位于普通用户目录（例如 %USERPROFILE%\\.dsh\\agent-desktop），不要放在被沙箱标记为低完整性的工作区目录；然后完整重启 DSH。不要混用标准/管理员权限。',
      desktopMissing: 'agent-desktop 是可选的外部程序，不随本插件安装；上面的开关只表示“允许使用”，不会自动安装或下载。请先在终端安装（例如 npm install -g agent-desktop），确认 agent-desktop --version 有输出；若仍显示未找到，请把用户环境变量 DSH_VIDEO_MODE_AGENT_DESKTOP 设为可执行文件的绝对路径（Windows 建议直接指向 agent-desktop-*.exe，而不是 .cmd 包装脚本），再完全退出并重新打开 DSH。只把文件放进 ~/.dsh/agent-desktop 不会自动生效；DSH 内置的“自动电脑操作”也是另一套功能，不等于安装了 agent-desktop。没有它时视频模式仍可看视频、转写、做计划和使用浏览器/文件工具。',
      programPath: '程序路径',
      available: '可用',
      unavailable: '未找到',
      toolLoading: '工具加载',
      toolLoadingOnDemand: '按需加载',
      testSnapshot: '测试快照',
      testOk: '桌面快照成功',
      testFailed: '桌面快照失败',
      windowsLabel: '窗口数',
      testWindow: '测试窗口',
      diagTitle: '链接诊断',
      diagDesc: '粘贴视频、图文或分享文案，查看平台、类型、最终跳转、可用图片/画面和失败原因。',
      diagPlaceholder: '粘贴视频链接或分享文案',
      diagRun: '诊断',
      diagRunning: '识别中…',
      diagResult: '诊断结果',
      diagOk: '可读取',
      diagFail: '无法解析',
      platformLabel: '平台',
      typeLabel: '类型',
      idLabel: 'ID',
      titleLabel: '标题',
      authorLabel: '作者',
      durationLabel: '时长',
      resolvedUrlLabel: '最终链接',
      redirectsLabel: '跳转次数',
      imageCountLabel: '可用图片',
      frameableLabel: '可抽帧',
      subtitleAvailableLabel: '可读字幕',
      notesLabel: '提示',
      stageLabel: '阶段',
      reasonLabel: '原因',
      diagEmpty: '请先粘贴链接。',
      yes: '是',
      no: '否',
      typeVideo: '视频',
      typeNote: '图文笔记',
      typeImage: '图片',
      typeAudio: '纯音频',
      typePage: '普通网页',
      typeUnknown: '未知',
      platformBilibili: '哔哩哔哩',
      platformDouyin: '抖音',
      platformYoutube: 'YouTube',
      platformX: 'X (Twitter)',
      platformInstagram: 'Instagram',
      platformLocal: '本地',
      platformDirect: '直链',
      platformGeneric: '网页',
      platformUnknown: '未知',
    }

    const VIDEO_MODE_UI_EN = {
      nav: 'Video mode',
      title: 'Video mode',
      subtitle: 'Defaults for video reading, accounts, cache, and desktop actions.',
      platformsTitle: 'Supported platforms',
      platformsDesc: 'Paste a video link, BV id, Douyin share text, YouTube / X / Instagram link, or an absolute path to a local video / audio file.',
      platformTagBilibili: 'Bilibili',
      platformTagDouyin: 'Douyin · videos / image posts',
      platformTagYoutube: 'YouTube',
      platformTagX: 'X (Twitter) · videos / images',
      platformTagInstagram: 'Instagram · videos / images',
      platformTagLocal: 'Local video / audio file',
      platformTagDirect: 'Direct video / audio',
      platformsNote: 'YouTube is resolved by the bundled yt-dlp and needs no sign-in here. Bilibili / Douyin sign-in improves success for login-required subtitles and restricted content. Local files need an absolute path (mp4 / mkv / mov / webm / mp3 / wav / m4a and more); probing and frame extraction stay on this machine and the original file is never moved or uploaded. Other web pages currently return only title and description.',
      platformsProxyNote: 'X and Instagram support "video + image" downloads only (via the download_video pure-download path; content is not analysed) and need a proxy: set the environment variable DSH_VIDEO_MODE_PROXY=http://127.0.0.1:port or enable the system proxy. Without a proxy the download reports "network unreachable", and signing in does not fix that. Public content downloads anonymously; restricted content (private accounts, age limits, login walls) needs an X / Instagram sign-in under "Platform accounts" below. Images are watermark-free originals (X: original quality; IG carousel: first image only, up to 1080px).',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      loading: 'Loading video mode settings…',
      retry: 'Retry',
      dismiss: 'Dismiss',
      saved: 'Settings saved',
      loadFailed: 'Could not load settings',
      saveFailed: 'Could not save settings',
      actionFailed: 'Action failed',
      hostUnavailable: 'The video mode settings endpoint is not loaded. Fully restart DSH.',
      accountsTitle: 'Platform accounts',
      accountsDesc: 'Sign in to Bilibili, Douyin, X, and Instagram here; YouTube and local files need no sign-in. Public X / Instagram content downloads without an account, restricted content only after signing in. Signing in helps read restricted videos, subtitles, and image posts. Credentials stay in the local DSH credential store and are never shown in plain text here.',
      bilibili: 'Bilibili',
      douyin: 'Douyin',
      x: 'X (Twitter)',
      instagram: 'Instagram',
      configured: 'Configured',
      notConfigured: 'Not configured',
      loggedIn: 'Signed in',
      loggingIn: 'Signing in…',
      biliDesc: 'Scan to sign in for subtitles and some restricted content that require an account.',
      douyinDesc: 'Recommended: scan with the Douyin app. This does not bypass captchas, private posts, or deleted posts.',
      xDesc: 'Sign in to X in a separate browser window to download content that requires an account (private accounts, age limits, login walls). Public content needs no sign-in; the proxy is still up to you.',
      igDesc: 'Sign in to Instagram in a separate browser window to download content that requires an account. Public content needs no sign-in; the proxy is still up to you.',
      socialLogin: 'Sign in',
      socialRelogin: 'Sign in again',
      socialCancel: 'Cancel sign-in',
      socialLoginVerifying: 'Sign-in detected. Verifying your account…',
      socialLoginSuccess: 'signed in successfully',
      socialLoginCancelled: 'Sign-in cancelled',
      socialLoggedOut: 'Signed out',
      socialVerified: 'Login is usable',
      xLoginWaiting: 'The login window is open. Sign in to X there (proxy required), then close the window when finished and the plugin reads and saves the login automatically…',
      igLoginWaiting: 'The login window is open. Sign in to Instagram there (proxy required), then close the window when finished and the plugin reads and saves the login automatically…',
      socialLoginActiveHint: 'If a captcha or extra verification appears, follow the instructions in the login window. Captchas are not bypassed and the Cookie is never shown here in plain text.',
      xLoginHint: 'A separate browser window (with no debugging port) opens with X’s own login page. Sign in there, then close the window when you are done and the plugin reads and saves the login automatically. If a captcha or extra verification appears, follow its instructions. Captchas are not bypassed and the Cookie is never shown here in plain text.',
      igLoginHint: 'A separate browser window (with no debugging port) opens with Instagram’s own login page. Sign in there, then close the window when you are done and the plugin reads and saves the login automatically. If a captcha or extra verification appears, follow its instructions. Captchas are not bypassed and the Cookie is never shown here in plain text.',
      loginWindowTitle: 'Login window and profile',
      loginWindowDesc: 'X / Instagram sign-in opens a separate browser window; each platform keeps its login profile so the site remembers this device.',
      loginBrowser: 'Login window browser',
      loginBrowserDesc: 'Browser preferred when opening the login window; Microsoft Edge or Google Chrome must be installed locally.',
      loginBrowserEdge: 'Microsoft Edge',
      loginBrowserChrome: 'Google Chrome',
      loginProfileDir: 'Login profile directory',
      loginProfileDirPlaceholder: 'Leave empty for the default persistent directory',
      loginProfileDirHint: 'Leave empty to use the default persistent directory. A custom directory must be an absolute path and cannot be a drive root, your home directory or a system directory.',
      loginProfileDirSave: 'Save profile directory',
      loginProfileDirSaved: 'Login profile directory updated',
      loginProfileDirSame: 'That is already the current login profile directory',
      qrLogin: 'Sign in with QR',
      qrRelogin: 'Scan again',
      testConnection: 'Test connection',
      logout: 'Sign out',
      accountLabel: 'Account',
      uidLabel: 'UID',
      cookieFields: 'Cookie fields',
      updatedAtLabel: 'Updated',
      qrTitle: 'Sign in to Bilibili',
      qrHint: 'Scan the QR code with the Bilibili mobile app and confirm on your phone.',
      biliBodyHint: 'Signing in stores the session locally; use “Test connection” to check whether the saved credentials still work.',
      qrAlt: 'Bilibili login QR code',
      qrWaiting: 'Waiting for scan…',
      qrScanned: 'Scanned. Confirm on your phone.',
      qrExpired: 'The QR code expired. Generate a new one.',
      qrRegenerate: 'Generate again',
      douyinQrLogin: 'Scan to sign in to Douyin',
      douyinQrRelogin: 'Scan again',
      douyinQrWaiting: 'Scan the QR code in the opened window with the Douyin app and confirm.',
      douyinQrVerifying: 'Scanned. Verifying your account…',
      douyinQrCancel: 'Cancel scan',
      douyinQrCancelled: 'Douyin scan cancelled',
      douyinQrSuccess: 'Signed in to Douyin',
      douyinQrBrowserHint: 'A separate Edge window opens with Douyin’s own QR code. After sign-in, the Cookie is saved automatically and the temporary window closes. The QR code can take a few seconds to appear. If the window requests additional verification, follow its instructions.',
      douyinQrActiveHint: 'The QR code shows in the window and can take a few seconds to appear; after sign-in the Cookie is saved automatically and the temporary window closes. If the window requests additional verification, follow its instructions.',
      biliLoggedOut: 'Signed out of Bilibili',
      douyinCleared: 'Douyin Cookie cleared',
      biliLoginSuccess: 'Signed in to Bilibili',
      biliVerified: 'Bilibili connection is working',
      douyinVerified: 'Douyin Cookie is usable',
      notLoggedIn: 'Not signed in',
      viewingTitle: 'Watching and transcription',
      viewingDesc: 'These defaults apply when watch_video is called without an explicit option. The agent can still override them per call.',
      framesPerBatch: 'Frames per batch',
      framesDesc: 'Maximum number of frames returned per call. More frames show more detail and use more tokens.',
      framesUnit: 'frames',
      density: 'Coverage density',
      densityDesc: 'Auto aims for about 60 frames across the video; Fine aims for about 120.',
      densityAuto: 'Auto',
      densityFine: 'Fine',
      parseLevel: 'Parse level',
      parseLevelDesc: 'Also available in the composer, bottom left. Sets how watch_video parses videos by default; the agent can still override a call explicitly.',
      parseLevelAuto: 'Auto',
      parseLevelStandard: 'Standard',
      parseLevelDense: 'Dense',
      parseLevelAutoDesc: 'Probe duration and cost first; short clips paginate, tutorials get one full-study pass, videos over 60 minutes ask first.',
      parseLevelStandardDesc: 'One call covers the whole video with roughly 90–120 frames, returned as overview contact sheets of 6 frames (about 15–20 sheets); fetch single frames as evidence on demand.',
      parseLevelDenseDesc: 'Segmented high density: about 300 frames, at most 20 per call, returned as overview sheets by default across several calls until complete; fetch single frames on demand.',
      parseLevelEfficient: 'Efficient',
      parseLevelEfficientDesc: 'Lowest token use: low-res frames deduplicated by visual change, text-first when subtitles/transcript exist; re-view details in high res on demand.',
      parseLevelSeatHint: 'Choose the video parse level',
      parseLevelChanged: 'Parse level updated',
      priceTitle: 'Cost estimate',
      priceDesc: 'Choose a built-in DeepSeek price preset or use custom rates. Probes estimate a “visual input reference” from the current peak/off-peak window and speech service, plus a rough whole-round range. Rates stay local and are used only for estimates; the plugin never reads balances or platform bills.',
      priceModelPreset: 'Model price preset',
      priceModelPresetDesc: 'Built-in DeepSeek API pricing. Video frames are estimated at the cache-miss input rate. Auto peak/off-peak uses Beijing time: Monday-Friday 09:00–12:00 and 14:00–18:00 are peak; all other times are half-price off-peak (Chinese public holidays are not embedded). V4 Pro does not support vision; use V4.1 Flash when frames need to be viewed.',
      priceModelFlashAuto: 'V4.1 Flash · Auto peak/off-peak',
      priceModelFlashPeak: 'V4.1 Flash · Peak',
      priceModelFlashOffPeak: 'V4.1 Flash · Off-peak',
      priceModelProAuto: 'V4 Pro · Auto peak/off-peak',
      priceModelProPeak: 'V4 Pro · Peak',
      priceModelProOffPeak: 'V4 Pro · Off-peak',
      priceCustom: 'Custom',
      priceNone: 'No estimate',
      priceInput: 'Model input price',
      priceInputDesc: 'Used only with Custom: price per million input tokens for the current model (including image vision tokens).',
      priceInputUnit: 'CNY / million tokens',
      priceSpeechPreset: 'Speech price preset',
      priceSpeechPresetDesc: 'DeepSeek ASR official speech pricing: limited-time 50% off at CNY 0.39/hour (about CNY 0.0065/min) or list price CNY 0.78/hour (about CNY 0.013/min); local SenseVoice is free. Automatic follows the selected speech service. Switch or customize when the promotion ends or for other services.',
      priceSpeechAuto: 'Automatic (current service)',
      priceSpeechDeepSeekPromo: 'DeepSeek ASR · 50% off',
      priceSpeechDeepSeekList: 'DeepSeek ASR · list price',
      priceSpeechLocalFree: 'Local SenseVoice · Free',
      priceSpeech: 'Speech transcription price',
      priceSpeechDesc: 'Used only with Custom: price per minute of audio transcribed by the configured speech service.',
      priceSpeechUnit: 'CNY / minute',
      priceUnset: 'Not set',
      priceCurrent: 'Current estimate',
      pricePeak: 'Peak',
      priceOffPeak: 'Off-peak',
      priceCacheMiss: 'cache miss',
      priceFree: 'Free',
      priceNotEstimatedModel: 'Model cost not estimated',
      priceNotEstimatedSpeech: 'Speech cost not estimated',
      priceSpeechNoService: 'No speech service detected; speech cost is not estimated',
      priceSpeechUnknownProvider: 'The current speech service has no built-in price; pick a preset or custom rate',
      priceHint: 'Scope: standard/dense passes return 6-frame 2×3 overview sheets by default. Images follow DeepSeek vision token accounting (14px patches, at most 1024 tokens per image); 640px overviews and sheets can differ. Narration text assumes about 200 tokens per minute, and each call adds about 400 text tokens. The “visual input reference” covers only input tokens of parsing calls. The whole-round estimate is about 2.5–6× the reference with a floor; it tries to cover the system prompt, model reasoning and replies, tool calls, note generation and repeated cached context, but can be far off depending on model, reasoning effort, cache hits and step count. Speech transcription is extra. Prices come from DeepSeek’s official pricing page (captured 2026-12-28); peak windows, promotions and model prices may change. Your provider bill is authoritative.',
      transcribe: 'Narration transcription',
      transcribeDesc: 'To reliably transcribe narration (tutorials, talking-head videos), choose Always. Automatic fallback transcribes only when no usable frames are available. You can also ask the agent to transcribe in chat. Audio goes to the selected speech service, which may bill by duration; transcribed chunks are cached.',
      transcribeOff: 'Off',
      transcribeAuto: 'Automatic fallback',
      transcribeAlways: 'Always',
      comments: 'Read top comments by default',
      commentsDesc: 'Used when the agent does not specify the option.',
      danmaku: 'Read danmaku by default',
      danmakuDesc: 'Currently Bilibili only. Large sets are sampled.',
      subtitles: 'Try to read subtitles',
      subtitlesDesc: 'Prefers Chinese subtitles and uses the configured account when sign-in is required.',
      asrProvider: 'Speech provider',
      asrProviderDesc: 'Automatic prefers a ready recognition service. If none is available, choose a specific provider and make sure you are signed in to DeepSeek or have DEEPSEEK_API_KEY configured.',
      asrUnavailable: 'No speech recognition service detected',
      asrSetup: 'To turn it on: open Plugins → Experimental → Voice input and enable the plugin, then fully restart DSH. DeepSeek cloud recognition needs a DeepSeek account sign-in or DEEPSEEK_API_KEY; local SenseVoice needs its model downloaded first. After that, choose a provider here.',
      asrNotReady: 'The speech service is loaded, but no recognition provider is ready. Check that you are signed in to DeepSeek or have DEEPSEEK_API_KEY configured; for local SenseVoice, download its model first. You can also pick a specific provider and retry.',
      asrAuto: 'Automatic',
      libraryTitle: 'Cache and knowledge',
      libraryDesc: 'Extracted frames, image post pictures, transcripts, and notes are stored locally. You can choose a custom library directory; clearing the cache keeps your notes.',
      libraryPath: 'Video library path',
      libraryPathPlaceholder: 'For example D:\\DSH\\video-library',
      libraryPathHint: 'Click the folder icon on the right to open the directory browser at the currently selected folder, then browse and choose another folder (or open it in the file manager). “Switch directory” leaves old data where it is; “Migrate and switch” copies it and keeps the old folder.',
      librarySavePath: 'Switch directory',
      libraryMigrate: 'Migrate and switch',
      libraryPathSaved: 'Video library directory updated',
      libraryPathSame: 'The destination is already the active video library',
      libraryCount: 'Items',
      libraryBytes: 'Disk usage',
      libraryNotes: 'With notes',
      libraryEmpty: 'No watched videos or image posts yet.',
      frameCountUnit: 'frames',
      imageCountUnit: 'images',
      notesYes: 'Has notes',
      notesNo: 'No notes',
      clearFrames: 'Clear frame cache',
      clearTranscripts: 'Clear transcripts',
      clearAll: 'Clear frames and transcripts',
      confirmFrames: 'Clear all cached frames? Notes will be kept.',
      confirmTranscripts: 'Clear all transcripts? Notes will be kept.',
      confirmAll: 'Clear all frames and transcripts? Notes will be kept.',
      confirmClear: 'Clear now',
      cleared: 'Cache cleared',
      exportNotes: 'Export notes',
      exported: 'Notes exported',
      exportPath: 'Export file',
      exportNone: 'There are no notes to export yet.',
      exportFailed: 'Export failed',
      downloadTitle: 'Download settings',
      downloadDesc: '“Download only” saves videos/audio to this download directory without reading content, extracting frames, transcribing, or writing to the video library / knowledge base. Downloaded files are accessed only after you explicitly ask in the conversation to parse them.',
      downloadPath: 'Download directory',
      downloadPathPlaceholder: 'For example D:\\Videos\\dsh-video-mode',
      downloadPathHint: 'Click the folder icon on the right to open the directory browser at the currently selected folder (or the current download directory when empty); choose another folder or open it in the file manager inside the dialog, then click Save download directory. YouTube / Bilibili / Douyin downloads use the bundled yt-dlp; video downloads need local FFmpeg.',
      downloadPathSave: 'Save download directory',
      downloadPathSaved: 'Download directory updated',
      downloadPathSame: 'That is already the current download directory',
      downloadCurrentDir: 'Current download directory',
      chooseFolder: 'Open current directory and choose a folder',
      dirBrowserTitleDownload: 'Choose download folder',
      dirBrowserTitleLibrary: 'Choose video library folder',
      dirBrowserClose: 'Close',
      dirBrowserUp: 'Up',
      dirBrowserHome: 'Home',
      dirBrowserGo: 'Go',
      dirBrowserPathPlaceholder: 'Type an absolute folder path and press Enter',
      dirBrowserCurrentLabel: 'Current folder: ',
      dirBrowserFoldersLabel: 'Subfolders (click to enter)',
      dirBrowserLoading: 'Loading folders…',
      dirBrowserEmpty: 'No subfolders here. Click “Select this folder” below to use it.',
      dirBrowserTruncated: 'Many subfolders here; showing the first 500.',
      dirBrowserMissing: 'The target folder does not exist yet; showing its nearest existing parent folder.',
      dirBrowserOpenExplorer: 'Open in file manager',
      dirBrowserCancel: 'Cancel',
      dirBrowserChooseThis: 'Select this folder',
      dirBrowserBackendOld: 'The Host backend currently running is still the old version (not restarted to load the new API), so directory listing is unavailable right now. Please fully quit and reopen DSH: after restarting, clicking the folder icon opens this dialog right at the currently selected folder, where you can choose another folder or open it in the file manager. To pick a folder temporarily with the old system dialog, click "Use system folder picker" below.',
      dirBrowserUseSystemPicker: 'Use system folder picker',
      folderPickerFailed: 'Could not open the folder chooser (this session may not support it or may be remote); please type the absolute path manually.',
      openCurrentFolder: 'Open current directory',
      openFolderFailed: 'Could not open the current directory (this session may not be a local desktop or may lack desktop-open permission).',
      desktopTitle: 'Desktop actions and diagnostics',
      desktopDesc: 'Desktop tools are loaded on demand, so only the tools needed for this task enter the context instead of all schemas on every request.',
      desktopEnabled: 'Allow desktop actions in video mode',
      desktopEnabledDesc: 'When off, the agent cannot call any agent-desktop tool.',
      desktopStatus: 'agent-desktop',
      version: 'Version',
      adminLabel: 'Privileges',
      adminYes: 'Running as administrator',
      adminNo: 'Running with standard privileges',
      adminHint: 'Standard privileges can operate ordinary apps; administrator is only needed when the target app itself runs elevated. If a snapshot fails with lease_directory_untrusted, make sure agent-desktop lives in a normal user directory (for example %USERPROFILE%\\.dsh\\agent-desktop), not in a workspace folder that Windows starts at low integrity, then fully restart DSH. Do not mix standard and elevated runs.',
      desktopMissing: 'agent-desktop is an optional external program and is not bundled with this plugin; the switch above only grants permission and never installs or downloads it. Install it in a terminal first (for example npm install -g agent-desktop) and confirm agent-desktop --version prints a version. If it is still not found, set the user environment variable DSH_VIDEO_MODE_AGENT_DESKTOP to the absolute executable path (on Windows point directly at agent-desktop-*.exe rather than the .cmd shim), then fully quit and reopen DSH. Copying the file into ~/.dsh/agent-desktop alone does not make it discoverable; DSH built-in computer use is a different feature and does not install agent-desktop. Video mode still watches videos, transcribes, plans and uses browser/file tools without it.',
      programPath: 'Program path',
      available: 'Available',
      unavailable: 'Not found',
      toolLoading: 'Tool loading',
      toolLoadingOnDemand: 'On demand',
      testSnapshot: 'Test snapshot',
      testOk: 'Desktop snapshot succeeded',
      testFailed: 'Desktop snapshot failed',
      windowsLabel: 'Windows',
      testWindow: 'Test window',
      diagTitle: 'Link diagnostics',
      diagDesc: 'Paste a video, image post, or share text to see its platform, type, final redirect, available images or frames, and failures.',
      diagPlaceholder: 'Paste a video link or share text',
      diagRun: 'Diagnose',
      diagRunning: 'Resolving…',
      diagResult: 'Diagnosis',
      diagOk: 'Readable',
      diagFail: 'Could not resolve',
      platformLabel: 'Platform',
      typeLabel: 'Type',
      idLabel: 'ID',
      titleLabel: 'Title',
      authorLabel: 'Author',
      durationLabel: 'Duration',
      resolvedUrlLabel: 'Final URL',
      redirectsLabel: 'Redirects',
      imageCountLabel: 'Available images',
      frameableLabel: 'Frameable',
      subtitleAvailableLabel: 'Readable subtitles',
      notesLabel: 'Notes',
      stageLabel: 'Stage',
      reasonLabel: 'Reason',
      diagEmpty: 'Paste a link first.',
      yes: 'Yes',
      no: 'No',
      typeVideo: 'Video',
      typeNote: 'Image post',
      typeImage: 'Image',
      typeAudio: 'Audio only',
      typePage: 'Web page',
      typeUnknown: 'Unknown',
      platformBilibili: 'Bilibili',
      platformDouyin: 'Douyin',
      platformYoutube: 'YouTube',
      platformX: 'X (Twitter)',
      platformInstagram: 'Instagram',
      platformLocal: 'Local',
      platformDirect: 'Direct URL',
      platformGeneric: 'Web page',
      platformUnknown: 'Unknown',
    }

    const VIDEO_MODE_UI_LOCALES = {
      zh: VIDEO_MODE_UI_ZH,
      en: VIDEO_MODE_UI_EN,
      ja: VIDEO_MODE_UI_EN,
      es: VIDEO_MODE_UI_EN,
      fr: VIDEO_MODE_UI_EN,
      de: VIDEO_MODE_UI_EN,
      ru: VIDEO_MODE_UI_EN,
      pt: VIDEO_MODE_UI_EN,
    }

    function contentTypeName(t, type) {
      if (type === 'video') return t('typeVideo')
      if (type === 'note') return t('typeNote')
      if (type === 'image') return t('typeImage')
      if (type === 'audio') return t('typeAudio')
      if (type === 'page') return t('typePage')
      return t('typeUnknown')
    }

    function platformDisplayName(t, platform) {
      if (platform === 'bilibili') return t('platformBilibili')
      if (platform === 'douyin') return t('platformDouyin')
      if (platform === 'youtube') return t('platformYoutube')
      if (platform === 'x') return t('platformX')
      if (platform === 'instagram') return t('platformInstagram')
      if (platform === 'local') return t('platformLocal')
      if (platform === 'direct') return t('platformDirect')
      if (platform === 'generic') return t('platformGeneric')
      return t('platformUnknown')
    }

    function safeErrorText(error) {
      if (error instanceof Error) return error.message
      if (typeof error === 'string') return error
      try {
        return JSON.stringify(error)
      } catch {
        return String(error)
      }
    }

    function SettingsMetaRow({ label, value }) {
      return h('div', { className: 'dsh-vm-account-meta-row' },
        h('span', { className: 'dsh-vm-account-meta-key' }, label),
        h('span', { className: 'dsh-vm-account-meta-value' }, value))
    }

    function VideoSettingsSection({ api, t, pickDirectory }) {
      const [snapshot, setSnapshot] = useState(null)
      const [loading, setLoading] = useState(true)
      const [saving, setSaving] = useState(false)
      const [busy, setBusy] = useState('')
      const [picking, setPicking] = useState('')
      const [dirBrowser, setDirBrowser] = useState('')
      const [error, setError] = useState('')
      const [warning, setWarning] = useState('')
      const [notice, setNotice] = useState('')
      const [qr, setQr] = useState(null)
      const [douyinQr, setDouyinQr] = useState(null)
      const [diagnoseUrl, setDiagnoseUrl] = useState('')
      const [diagnoseResult, setDiagnoseResult] = useState(null)
      const [diagnoseBusy, setDiagnoseBusy] = useState(false)
      const [desktopResult, setDesktopResult] = useState(null)
      const [confirmClear, setConfirmClear] = useState(null)
      const [exportResult, setExportResult] = useState('')
      const [libraryDirDraft, setLibraryDirDraft] = useState('')
      const [downloadDirDraft, setDownloadDirDraft] = useState('')
      const [loginProfileDirDraft, setLoginProfileDirDraft] = useState('')
      // X / Instagram: active browser-assisted login per platform
      // ({ status: 'waiting' | 'verifying', browser, message }) and what this
      // session learned about the stored login from RPC results.
      const [socialLogin, setSocialLogin] = useState({})
      const [socialAccounts, setSocialAccounts] = useState({})

      const aliveRef = useRef(true)
      const noticeTimerRef = useRef(undefined)
      const pollSessionRef = useRef(0)
      const pollTimerRef = useRef(undefined)
      const douyinPollSessionRef = useRef(0)
      const douyinPollTimerRef = useRef(undefined)
      const socialPollRef = useRef({
        x: { session: 0, timer: undefined },
        instagram: { session: 0, timer: undefined },
      })
      const libraryDirDirtyRef = useRef(false)
      const downloadDirDirtyRef = useRef(false)
      const loginProfileDirDirtyRef = useRef(false)

      async function load(showSpinner = true) {
        if (showSpinner && aliveRef.current) setLoading(true)
        if (aliveRef.current) setError('')
        try {
          const next = await api.snapshot()
          if (!aliveRef.current) return
          if (next === null || typeof next !== 'object') throw new Error('empty snapshot')
          setSnapshot(next)
          if (!libraryDirDirtyRef.current && typeof next.library?.dir === 'string') {
            setLibraryDirDraft(next.library.dir)
          }
          if (!downloadDirDirtyRef.current && typeof next.settings?.downloadDir === 'string') {
            setDownloadDirDraft(next.settings.downloadDir)
          }
          if (!loginProfileDirDirtyRef.current && typeof next.settings?.loginProfileDir === 'string') {
            setLoginProfileDirDraft(next.settings.loginProfileDir)
          }
        } catch (problem) {
          if (aliveRef.current) setError(`${t('loadFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setLoading(false)
        }
      }

      useEffect(() => {
        aliveRef.current = true
        void load(true)
        return () => {
          aliveRef.current = false
          pollSessionRef.current += 1
          if (pollTimerRef.current !== undefined) {
            clearTimeout(pollTimerRef.current)
            pollTimerRef.current = undefined
          }
          douyinPollSessionRef.current += 1
          if (douyinPollTimerRef.current !== undefined) {
            clearTimeout(douyinPollTimerRef.current)
            douyinPollTimerRef.current = undefined
          }
          for (const platform of SOCIAL_LOGIN_PLATFORMS) {
            stopSocialPolling(platform.id)
            void api[platform.cancelMethod]().catch(() => {})
          }
          if (noticeTimerRef.current !== undefined) {
            clearTimeout(noticeTimerRef.current)
            noticeTimerRef.current = undefined
          }
          void api.douyinQrCancel().catch(() => {})
        }
      }, [])

      function flash(text) {
        if (!aliveRef.current) return
        setNotice(text)
        if (noticeTimerRef.current !== undefined) clearTimeout(noticeTimerRef.current)
        noticeTimerRef.current = setTimeout(() => {
          if (aliveRef.current) setNotice('')
        }, 4000)
      }

      function stopPolling() {
        pollSessionRef.current += 1
        if (pollTimerRef.current !== undefined) {
          clearTimeout(pollTimerRef.current)
          pollTimerRef.current = undefined
        }
      }

      function schedulePoll(qrcodeKey, session) {
        if (!aliveRef.current || session !== pollSessionRef.current) return
        pollTimerRef.current = setTimeout(() => {
          pollTimerRef.current = undefined
          void pollBilibili(qrcodeKey, session)
        }, 2000)
      }

      async function pollBilibili(qrcodeKey, session) {
        if (!aliveRef.current || session !== pollSessionRef.current) return
        let result
        try {
          result = await api.bilibiliQrPoll(qrcodeKey)
        } catch (problem) {
          if (aliveRef.current && session === pollSessionRef.current) {
            setQr((previous) => previous !== null && previous.qrcodeKey === qrcodeKey
              ? { ...previous, status: 'error', message: safeErrorText(problem) }
              : previous)
          }
          return
        }
        if (!aliveRef.current || session !== pollSessionRef.current) return
        if (!result || result.ok === false) {
          setQr((previous) => previous !== null && previous.qrcodeKey === qrcodeKey
            ? { ...previous, status: 'error', message: result?.message ?? t('actionFailed') }
            : previous)
          return
        }
        if (result.status === 'waiting' || result.status === 'scanned') {
          setQr((previous) => previous !== null && previous.qrcodeKey === qrcodeKey
            ? { ...previous, status: result.status }
            : previous)
          schedulePoll(qrcodeKey, session)
          return
        }
        if (result.status === 'expired') {
          setQr((previous) => previous !== null && previous.qrcodeKey === qrcodeKey
            ? { ...previous, status: 'expired' }
            : previous)
          return
        }
        if (result.status === 'confirmed') {
          stopPolling()
          setQr(null)
          setWarning('')
          flash(t('biliLoginSuccess'))
          await load(false)
        }
      }

      function stopDouyinPolling() {
        douyinPollSessionRef.current += 1
        if (douyinPollTimerRef.current !== undefined) {
          clearTimeout(douyinPollTimerRef.current)
          douyinPollTimerRef.current = undefined
        }
      }

      function scheduleDouyinPoll(session) {
        if (!aliveRef.current || session !== douyinPollSessionRef.current) return
        douyinPollTimerRef.current = setTimeout(() => {
          douyinPollTimerRef.current = undefined
          void pollDouyin(session)
        }, 2000)
      }

      async function pollDouyin(session) {
        if (!aliveRef.current || session !== douyinPollSessionRef.current) return
        let result
        try {
          result = await api.douyinQrPoll()
        } catch (problem) {
          if (!aliveRef.current || session !== douyinPollSessionRef.current) return
          setDouyinQr(null)
          setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
          return
        }
        if (!aliveRef.current || session !== douyinPollSessionRef.current) return
        if (result && result.ok === true && (result.status === 'waiting' || result.status === 'verifying')) {
          setDouyinQr((previous) => previous === null
            ? previous
            : {
                ...previous,
                status: result.status,
                message: result.status === 'verifying' ? t('douyinQrVerifying') : previous.message,
              })
          scheduleDouyinPoll(session)
          return
        }
        if (result && result.ok === true && result.status === 'confirmed') {
          stopDouyinPolling()
          setDouyinQr(null)
          if (result.verified === false) {
            setWarning(result.message ?? t('douyinQrSuccess'))
          } else {
            setWarning('')
            flash(result.message ?? t('douyinQrSuccess'))
          }
          await load(false)
          return
        }
        setDouyinQr(null)
        if (result?.status === 'cancelled') {
          flash(t('douyinQrCancelled'))
        } else {
          setError(result?.message ?? t('actionFailed'))
        }
      }

      async function startDouyinQrLogin() {
        if (busy !== '') return
        stopDouyinPolling()
        setDouyinQr(null)
        setError('')
        setWarning('')
        setBusy('douyin-qr-start')
        try {
          const result = await api.douyinQrStart()
          if (!aliveRef.current) return
          if (!result || result.ok === false) {
            setError(result?.message ?? t('actionFailed'))
            return
          }
          const session = douyinPollSessionRef.current
          setDouyinQr({
            status: 'waiting',
            browser: typeof result.browser === 'string' ? result.browser : '',
            message: typeof result.message === 'string' && result.message !== ''
              ? result.message
              : t('douyinQrWaiting'),
          })
          scheduleDouyinPoll(session)
        } catch (problem) {
          if (aliveRef.current) setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function cancelDouyinQrLogin() {
        if (busy !== '') return
        stopDouyinPolling()
        setError('')
        setWarning('')
        setBusy('douyin-qr-cancel')
        try {
          const result = await api.douyinQrCancel()
          if (!aliveRef.current) return
          setDouyinQr(null)
          if (!result || result.ok === false) {
            setError(result?.message ?? t('actionFailed'))
            return
          }
          flash(t('douyinQrCancelled'))
        } catch (problem) {
          if (aliveRef.current) {
            setDouyinQr(null)
            setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
          }
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      // ---- X (Twitter) / Instagram browser-assisted login ------------------
      // Host contract (per platform): start -> { ok, status: 'waiting', browser };
      // poll -> { ok: true, status: 'waiting' | 'verifying' | 'confirmed', message?,
      //            account?, cookieFields?, verified? } or { ok: false, status, message };
      // cancel -> { ok, status: 'cancelled' }; test -> { ok, account, message };
      // logout -> { ok, message }.

      function stopSocialPolling(platform) {
        const slot = socialPollRef.current[platform]
        if (slot === undefined) return
        slot.session += 1
        if (slot.timer !== undefined) {
          clearTimeout(slot.timer)
          slot.timer = undefined
        }
      }

      function scheduleSocialPoll(target, session) {
        const slot = socialPollRef.current[target.id]
        if (!aliveRef.current || slot === undefined || session !== slot.session) return
        slot.timer = setTimeout(() => {
          slot.timer = undefined
          void pollSocialLogin(target, session)
        }, SOCIAL_LOGIN_POLL_MS)
      }

      function clearSocialLogin(platform) {
        setSocialLogin((previous) => ({ ...previous, [platform]: undefined }))
      }

      function rememberSocialAccount(platform, account, cookieFields) {
        setSocialAccounts((previous) => ({
          ...previous,
          [platform]: {
            configured: true,
            account: accountOf(account),
            // xTest / igTest return the account but not the cookie field count,
            // so keep the count learned from the confirmed login or snapshot.
            cookieFields: cookieFields === undefined || cookieFields === null || cookieFields === ''
              ? Number(previous[platform]?.cookieFields) || 0
              : Number(cookieFields) || 0,
            updatedAt: new Date().toISOString(),
          },
        }))
      }

      function forgetSocialAccount(platform) {
        setSocialAccounts((previous) => ({ ...previous, [platform]: { ...EMPTY_SOCIAL_ACCOUNT } }))
      }

      async function pollSocialLogin(target, session) {
        const platform = target.id
        const slot = socialPollRef.current[platform]
        if (!aliveRef.current || slot === undefined || session !== slot.session) return
        let result
        try {
          result = await api[target.pollMethod]()
        } catch (problem) {
          if (!aliveRef.current || session !== slot.session) return
          stopSocialPolling(platform)
          clearSocialLogin(platform)
          setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
          return
        }
        if (!aliveRef.current || session !== slot.session) return
        if (result && result.ok === true && (result.status === 'waiting' || result.status === 'verifying')) {
          setSocialLogin((previous) => {
            const current = previous[platform]
            if (current === undefined || current === null) return previous
            return {
              ...previous,
              [platform]: {
                ...current,
                status: result.status,
                browser: typeof result.browser === 'string' && result.browser !== '' ? result.browser : current.browser,
                message: result.status === 'verifying'
                  ? (typeof result.message === 'string' && result.message !== '' ? result.message : t('socialLoginVerifying'))
                  : current.message,
              },
            }
          })
          scheduleSocialPoll(target, session)
          return
        }
        if (result && result.ok === true && result.status === 'confirmed') {
          stopSocialPolling(platform)
          clearSocialLogin(platform)
          rememberSocialAccount(platform, result.account, result.cookieFields)
          if (result.verified === false) {
            setWarning(result.message ?? t('actionFailed'))
          } else {
            setWarning('')
            flash(result.message ?? `${t(target.titleKey)} ${t('socialLoginSuccess')}`)
          }
          await load(false)
          return
        }
        stopSocialPolling(platform)
        clearSocialLogin(platform)
        if (result && result.status === 'cancelled') {
          flash(t('socialLoginCancelled'))
        } else {
          setError(result?.message ?? t('actionFailed'))
        }
      }

      async function startSocialLogin(target) {
        const platform = target.id
        if (busy !== '') return
        stopSocialPolling(platform)
        clearSocialLogin(platform)
        setError('')
        setWarning('')
        setBusy(`${platform}-login-start`)
        try {
          const result = await api[target.startMethod]()
          if (!aliveRef.current) return
          if (!result || result.ok === false) {
            setError(result?.message ?? t('actionFailed'))
            return
          }
          const session = socialPollRef.current[platform].session
          setSocialLogin((previous) => ({
            ...previous,
            [platform]: {
              status: 'waiting',
              browser: typeof result.browser === 'string' ? result.browser : '',
              message: t(target.waitingKey),
            },
          }))
          scheduleSocialPoll(target, session)
        } catch (problem) {
          if (aliveRef.current) setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function cancelSocialLogin(target) {
        const platform = target.id
        if (busy !== '') return
        stopSocialPolling(platform)
        setError('')
        setWarning('')
        setBusy(`${platform}-login-cancel`)
        try {
          const result = await api[target.cancelMethod]()
          if (!aliveRef.current) return
          clearSocialLogin(platform)
          if (!result || result.ok === false) {
            setError(result?.message ?? t('actionFailed'))
            return
          }
          flash(t('socialLoginCancelled'))
        } catch (problem) {
          if (aliveRef.current) {
            clearSocialLogin(platform)
            setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
          }
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function testSocialLogin(target) {
        if (busy !== '') return
        setError('')
        setWarning('')
        setBusy(`${target.id}-test`)
        try {
          const result = await api[target.testMethod]()
          if (!aliveRef.current) return
          if (!result || result.ok === false) {
            setError(result?.message ?? t('actionFailed'))
            return
          }
          if (result.account !== undefined && result.account !== null) rememberSocialAccount(target.id, result.account, result.cookieFields)
          flash(result.message ?? t('socialVerified'))
          await load(false)
        } catch (problem) {
          if (aliveRef.current) setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function logoutSocialLogin(target) {
        if (busy !== '') return
        stopSocialPolling(target.id)
        clearSocialLogin(target.id)
        setError('')
        setWarning('')
        setBusy(`${target.id}-logout`)
        try {
          const result = await api[target.logoutMethod]()
          if (!aliveRef.current) return
          if (!result || result.ok === false) {
            setError(result?.message ?? t('actionFailed'))
            return
          }
          forgetSocialAccount(target.id)
          flash(result.message ?? t('socialLoggedOut'))
          await load(false)
        } catch (problem) {
          if (aliveRef.current) setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function startBilibiliLogin() {
        if (busy !== '') return
        stopPolling()
        setQr(null)
        setError('')
        setWarning('')
        setBusy('bili-start')
        try {
          const result = await api.bilibiliQrStart()
          if (!aliveRef.current) return
          if (!result || result.ok === false || typeof result.qrImage !== 'string') {
            setError(result?.message ?? t('actionFailed'))
            return
          }
          const session = pollSessionRef.current
          setQr({
            qrImage: result.qrImage,
            url: result.url,
            qrcodeKey: result.qrcodeKey,
            status: 'waiting',
            message: '',
          })
          schedulePoll(result.qrcodeKey, session)
        } catch (problem) {
          if (aliveRef.current) setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function testBilibili() {
        if (busy !== '') return
        setError('')
        setWarning('')
        setBusy('bili-test')
        try {
          const result = await api.bilibiliTest()
          if (!aliveRef.current) return
          if (!result || result.ok === false) {
            setError(result?.message ?? t('actionFailed'))
            return
          }
          flash(t('biliVerified'))
          await load(false)
        } catch (problem) {
          if (aliveRef.current) setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function logoutBilibili() {
        if (busy !== '') return
        stopPolling()
        setQr(null)
        setError('')
        setWarning('')
        setBusy('bili-logout')
        try {
          const result = await api.bilibiliLogout()
          if (!aliveRef.current) return
          if (!result || result.ok === false) {
            setError(result?.message ?? t('actionFailed'))
            return
          }
          flash(t('biliLoggedOut'))
          await load(false)
        } catch (problem) {
          if (aliveRef.current) setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function testDouyin() {
        if (busy !== '') return
        setError('')
        setWarning('')
        setBusy('douyin-test')
        try {
          const result = await api.douyinTest()
          if (!aliveRef.current) return
          if (!result || result.ok === false) {
            setError(result?.message ?? t('actionFailed'))
            return
          }
          flash(t('douyinVerified'))
          await load(false)
        } catch (problem) {
          if (aliveRef.current) setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function logoutDouyin() {
        if (busy !== '') return
        setError('')
        setWarning('')
        setBusy('douyin-logout')
        try {
          const result = await api.douyinLogout()
          if (!aliveRef.current) return
          if (!result || result.ok === false) {
            setError(result?.message ?? t('actionFailed'))
            return
          }
          flash(t('douyinCleared'))
          await load(false)
        } catch (problem) {
          if (aliveRef.current) setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function savePatch(patch) {
        if (saving) return
        setSaving(true)
        setError('')
        setWarning('')
        try {
          const settings = await api.updateSettings(patch)
          if (!aliveRef.current) return
          if (settings === null || typeof settings !== 'object') throw new Error('empty settings')
          setSnapshot((previous) => (previous === null ? previous : { ...previous, settings }))
          flash(t('saved'))
        } catch (problem) {
          if (aliveRef.current) setError(`${t('saveFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setSaving(false)
        }
      }

      async function changeAsrProvider(providerId) {
        if (busy !== '') return
        setError('')
        setWarning('')
        setBusy('asr')
        try {
          const result = await api.setAsrProvider(providerId)
          if (!aliveRef.current) return
          if (!result || result.ok === false) {
            setError(result?.message ?? t('actionFailed'))
            return
          }
          flash(t('saved'))
          await load(false)
        } catch (problem) {
          if (aliveRef.current) setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function clearCache(scope) {
        if (busy !== '') return
        setError('')
        setWarning('')
        setBusy('library-clear')
        try {
          const result = await api.clearCache(scope)
          if (!aliveRef.current) return
          if (!result || result.ok === false) {
            setError(result?.message ?? t('actionFailed'))
            return
          }
          setConfirmClear(null)
          flash(t('cleared'))
          await load(false)
        } catch (problem) {
          if (aliveRef.current) setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function exportNotes() {
        if (busy !== '') return
        setError('')
        setWarning('')
        setExportResult('')
        setBusy('export')
        try {
          const result = await api.exportNotes()
          if (!aliveRef.current) return
          if (!result || result.ok === false) {
            setWarning(result?.message ?? t('exportFailed'))
            return
          }
          setExportResult(typeof result.path === 'string' ? result.path : '')
          flash(t('exported'))
        } catch (problem) {
          if (aliveRef.current) setError(`${t('exportFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function changeLibraryDirectory(migrate) {
        if (busy !== '') return
        const target = libraryDirDraft.trim()
        if (target === '') return
        if (snapshot !== null && target === snapshot.library.dir) {
          setWarning(t('libraryPathSame'))
          return
        }
        setError('')
        setWarning('')
        setExportResult('')
        setBusy(migrate ? 'library-migrate' : 'library-save')
        try {
          if (migrate) {
            const result = await api.migrateLibrary(target)
            if (!aliveRef.current) return
            if (!result || result.ok === false) {
              setError(result?.message ?? t('actionFailed'))
              return
            }
            libraryDirDirtyRef.current = false
            setLibraryDirDraft(typeof result.path === 'string' ? result.path : target)
            flash(typeof result.message === 'string' && result.message !== '' ? result.message : t('libraryPathSaved'))
          } else {
            const settings = await api.updateSettings({ libraryDir: target })
            if (!aliveRef.current) return
            if (settings === null || typeof settings !== 'object' || typeof settings.libraryDir !== 'string') {
              throw new Error('empty settings')
            }
            libraryDirDirtyRef.current = false
            setLibraryDirDraft(settings.libraryDir)
            setSnapshot((previous) => previous === null
              ? previous
              : { ...previous, settings, library: { ...previous.library, dir: settings.libraryDir } })
            flash(t('libraryPathSaved'))
          }
          await load(false)
        } catch (problem) {
          if (aliveRef.current) setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function browseDirectory(kind) {
        if (busy !== '' || saving || picking !== '') return
        if (typeof pickDirectory !== 'function') {
          setWarning(t('folderPickerFailed'))
          return
        }
        setError('')
        setWarning('')
        setExportResult('')
        setPicking(kind)
        try {
          const picked = await pickDirectory()
          if (!aliveRef.current) return
          if (typeof picked === 'string' && picked.trim() !== '') {
            if (kind === 'download') {
              downloadDirDirtyRef.current = true
              setDownloadDirDraft(picked.trim())
            } else {
              libraryDirDirtyRef.current = true
              setLibraryDirDraft(picked.trim())
            }
          }
        } catch {
          if (aliveRef.current) setWarning(t('folderPickerFailed'))
        } finally {
          if (aliveRef.current) setPicking('')
        }
      }

      function openDirectoryDialog(kind) {
        if (busy !== '' || saving || picking !== '') return
        setError('')
        setWarning('')
        setExportResult('')
        setDirBrowser(kind)
      }

      function initialDirectoryFor(kind) {
        if (kind === 'download') {
          const draft = downloadDirDraft.trim()
          if (draft !== '') return draft
          const saved = snapshot?.settings?.downloadDir
          return typeof saved === 'string' ? saved : ''
        }
        const draft = libraryDirDraft.trim()
        if (draft !== '') return draft
        const saved = snapshot?.library?.dir
        return typeof saved === 'string' ? saved : ''
      }

      async function changeDownloadDirectory() {
        if (busy !== '') return
        const target = downloadDirDraft.trim()
        if (target === '') return
        if (snapshot !== null && target === snapshot.settings.downloadDir) {
          setWarning(t('downloadPathSame'))
          return
        }
        setError('')
        setWarning('')
        setExportResult('')
        setBusy('download-save')
        try {
          const settings = await api.updateSettings({ downloadDir: target })
          if (!aliveRef.current) return
          if (settings === null || typeof settings !== 'object' || typeof settings.downloadDir !== 'string') {
            throw new Error('empty settings')
          }
          downloadDirDirtyRef.current = false
          setDownloadDirDraft(settings.downloadDir)
          setSnapshot((previous) => previous === null ? previous : { ...previous, settings })
          flash(t('downloadPathSaved'))
          await load(false)
        } catch (problem) {
          if (aliveRef.current) setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function changeLoginProfileDirectory() {
        if (busy !== '') return
        const target = loginProfileDirDraft.trim()
        const current = typeof snapshot?.settings?.loginProfileDir === 'string' ? snapshot.settings.loginProfileDir : ''
        if (target === current) {
          setWarning(t('loginProfileDirSame'))
          return
        }
        setError('')
        setWarning('')
        setExportResult('')
        setBusy('login-profile-save')
        try {
          // An empty value tells the Host to fall back to the default persistent profile directory.
          const settings = await api.updateSettings({ loginProfileDir: target })
          if (!aliveRef.current) return
          if (settings === null || typeof settings !== 'object' || typeof settings.loginProfileDir !== 'string') {
            throw new Error('empty settings')
          }
          loginProfileDirDirtyRef.current = false
          setLoginProfileDirDraft(settings.loginProfileDir)
          setSnapshot((previous) => previous === null ? previous : { ...previous, settings })
          flash(t('loginProfileDirSaved'))
          await load(false)
        } catch (problem) {
          if (aliveRef.current) setError(`${t('actionFailed')}：${safeErrorText(problem)}`)
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function runDesktopTest() {
        if (busy !== '') return
        setDesktopResult(null)
        setError('')
        setWarning('')
        setBusy('desktop-test')
        try {
          const result = await api.desktopTest()
          if (aliveRef.current) setDesktopResult(result ?? { ok: false, message: t('actionFailed') })
        } catch (problem) {
          if (aliveRef.current) setDesktopResult({ ok: false, message: safeErrorText(problem) })
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function runDiagnose() {
        const text = diagnoseUrl.trim()
        if (text === '') {
          setError(t('diagEmpty'))
          return
        }
        if (diagnoseBusy) return
        setDiagnoseBusy(true)
        setError('')
        setWarning('')
        setDiagnoseResult(null)
        try {
          const result = await api.diagnoseLink(text)
          if (aliveRef.current) setDiagnoseResult(result ?? { ok: false, message: t('actionFailed'), requestedUrl: text })
        } catch (problem) {
          if (aliveRef.current) setDiagnoseResult({ ok: false, message: safeErrorText(problem), requestedUrl: text })
        } finally {
          if (aliveRef.current) setDiagnoseBusy(false)
        }
      }

      function refreshAll() {
        setWarning('')
        setNotice('')
        void load(true)
      }

      function renderHeader() {
        return h('div', { className: 'dsh-vm-head' },
          h('div', null,
            h('h2', null, t('title')),
            h('p', { className: 'dsh-vm-subtitle' }, t('subtitle'))),
          h(SettingsButton, {
            variant: 'secondary',
            busy: loading,
            disabled: loading || saving || busy !== '',
            onClick: refreshAll,
          }, loading ? t('refreshing') : t('refresh')))
      }

      function renderPlatformSupport() {
        return h('section', { className: 'dsh-vm-section' },
          h(SettingsSectionHead, { title: t('platformsTitle'), description: t('platformsDesc') }),
          h('div', { className: 'dsh-vm-platforms' },
            h('div', { className: 'dsh-vm-platform-tags' },
              h('span', { className: 'dsh-vm-platform-tag' }, t('platformTagBilibili')),
              h('span', { className: 'dsh-vm-platform-tag' }, t('platformTagDouyin')),
              h('span', { className: 'dsh-vm-platform-tag' }, t('platformTagYoutube')),
              h('span', { className: 'dsh-vm-platform-tag' }, t('platformTagX')),
              h('span', { className: 'dsh-vm-platform-tag' }, t('platformTagInstagram')),
              h('span', { className: 'dsh-vm-platform-tag' }, t('platformTagLocal')),
              h('span', { className: 'dsh-vm-platform-tag' }, t('platformTagDirect'))),
            h('p', { className: 'dsh-vm-hint' }, t('platformsNote')),
            h('p', { className: 'dsh-vm-hint' }, t('platformsProxyNote'))))
      }

      function renderBanners() {
        // Rendered directly under the "Platform accounts" heading (see the
        // main render below) so sign-in / test / sign-out feedback shows next
        // to the account cards instead of at the very top of the page. The
        // heading is the first section after the compact header, so feedback
        // from other sections (save, directory, diagnostics) stays near the
        // top as before, and every message appears exactly once.
        return [
          error !== ''
            ? h('div', { key: 'error', className: 'dsh-vm-banner error', role: 'alert' },
              h('span', { className: 'dsh-vm-banner-text' }, error),
              h(SettingsButton, { variant: 'ghost', small: true, onClick: () => setError('') }, t('dismiss')))
            : null,
          warning !== ''
            ? h('div', { key: 'warning', className: 'dsh-vm-banner warn', role: 'status' },
              h('span', { className: 'dsh-vm-banner-text' }, warning),
              h(SettingsButton, { variant: 'ghost', small: true, onClick: () => setWarning('') }, t('dismiss')))
            : null,
          notice !== ''
            ? h('div', { key: 'notice', className: 'dsh-vm-banner ok', role: 'status' },
              h('span', { className: 'dsh-vm-banner-text' }, notice),
              h(SettingsButton, { variant: 'ghost', small: true, onClick: () => setNotice('') }, t('dismiss')))
            : null,
        ]
      }

      function renderBilibiliCard() {
        const account = snapshot.accounts.bilibili
        const qrStatus =
          qr === null
            ? ''
            : qr.status === 'waiting'
              ? t('qrWaiting')
              : qr.status === 'scanned'
                ? t('qrScanned')
                : qr.status === 'expired'
                  ? t('qrExpired')
                  : qr.status === 'error'
                    ? qr.message || t('actionFailed')
                    : ''
        return h('div', { className: 'dsh-vm-account' },
          h('div', { className: 'dsh-vm-account-head' },
            h('h4', { className: 'dsh-vm-account-title' }, t('bilibili')),
            h(SettingsBadge, { tone: account.configured ? 'ok' : undefined },
              account.configured ? t('configured') : t('notConfigured'))),
          h('p', { className: 'dsh-vm-account-desc' }, t('biliDesc')),
          account.configured
            ? h('div', { className: 'dsh-vm-account-meta' },
              account.account.name !== '' ? h(SettingsMetaRow, { label: t('accountLabel'), value: account.account.name }) : null,
              account.account.uid !== '' ? h(SettingsMetaRow, { label: t('uidLabel'), value: account.account.uid }) : null,
              account.cookieFields > 0 ? h(SettingsMetaRow, { label: t('cookieFields'), value: String(account.cookieFields) }) : null,
              account.updatedAt !== ''
                ? h(SettingsMetaRow, { label: t('updatedAtLabel'), value: formatDateTime(account.updatedAt) })
                : null)
            : null,
          qr !== null
            ? h('div', { className: 'dsh-vm-account-body' },
              h('div', { className: 'dsh-vm-qr' },
                h('img', { className: 'dsh-vm-qr-image', src: qr.qrImage, alt: t('qrAlt') }),
                h('p', {
                  className: `dsh-vm-qr-text${qr.status === 'expired' || qr.status === 'error' ? ' dsh-vm-qr-error' : ''}`,
                }, qrStatus),
                h(SettingsButton, {
                  variant: 'secondary',
                  small: true,
                  disabled: busy !== '',
                  onClick: () => void startBilibiliLogin(),
                }, qr.status === 'expired' || qr.status === 'error' ? t('qrRegenerate') : t('qrRelogin'))),
              h('p', { className: 'dsh-vm-hint' }, t('qrHint')))
            : h(React.Fragment, null,
              h('div', { className: 'dsh-vm-account-actions' },
                h(SettingsButton, {
                  variant: 'primary',
                  busy: busy === 'bili-start',
                  disabled: busy !== '',
                  onClick: () => void startBilibiliLogin(),
                }, account.configured ? t('qrRelogin') : t('qrLogin'))),
              h('div', { className: 'dsh-vm-account-body' },
                h('p', { className: 'dsh-vm-hint' }, t('biliBodyHint')))),
          account.configured
            ? h('div', { className: 'dsh-vm-account-actions dsh-vm-account-actions-bottom' },
              h(SettingsButton, {
                busy: busy === 'bili-test',
                disabled: busy !== '',
                onClick: () => void testBilibili(),
              }, t('testConnection')),
              h(SettingsButton, {
                variant: 'ghost',
                busy: busy === 'bili-logout',
                disabled: busy !== '',
                onClick: () => void logoutBilibili(),
              }, t('logout')))
            : null)
      }

      function renderDouyinCard() {
        const account = snapshot.accounts.douyin
        const qrActive = douyinQr !== null
        return h('div', { className: 'dsh-vm-account' },
          h('div', { className: 'dsh-vm-account-head' },
            h('h4', { className: 'dsh-vm-account-title' }, t('douyin')),
            h(SettingsBadge, { tone: qrActive ? 'warn' : account.configured ? 'ok' : undefined },
              qrActive ? t('loggingIn') : account.configured ? t('configured') : t('notConfigured'))),
          h('p', { className: 'dsh-vm-account-desc' }, t('douyinDesc')),
          account.configured
            ? h('div', { className: 'dsh-vm-account-meta' },
              account.account.name !== '' ? h(SettingsMetaRow, { label: t('accountLabel'), value: account.account.name }) : null,
              account.account.uid !== '' ? h(SettingsMetaRow, { label: t('uidLabel'), value: account.account.uid }) : null,
              account.cookieFields > 0 ? h(SettingsMetaRow, { label: t('cookieFields'), value: String(account.cookieFields) }) : null,
              account.updatedAt !== ''
                ? h(SettingsMetaRow, { label: t('updatedAtLabel'), value: formatDateTime(account.updatedAt) })
                : null)
            : null,
          qrActive
            ? h('div', { className: 'dsh-vm-account-body' },
              h('div', { className: 'dsh-vm-qr dsh-vm-browser-qr' },
                h('p', { className: 'dsh-vm-qr-text' },
                  douyinQr.status === 'verifying' ? t('douyinQrVerifying') : douyinQr.message),
                h(SettingsButton, {
                  variant: 'secondary',
                  small: true,
                  busy: busy === 'douyin-qr-cancel',
                  disabled: busy !== '',
                  onClick: () => void cancelDouyinQrLogin(),
                }, t('douyinQrCancel'))),
              // The window is already open: keep only what the status line
              // does not say instead of repeating the "a window will open" text.
              h('p', { className: 'dsh-vm-hint' }, t('douyinQrActiveHint')))
            : h(React.Fragment, null,
              h('div', { className: 'dsh-vm-account-actions' },
                h(SettingsButton, {
                  variant: 'primary',
                  busy: busy === 'douyin-qr-start',
                  disabled: busy !== '',
                  onClick: () => void startDouyinQrLogin(),
                }, account.configured ? t('douyinQrRelogin') : t('douyinQrLogin'))),
              h('div', { className: 'dsh-vm-account-body' },
                h('p', { className: 'dsh-vm-hint' }, t('douyinQrBrowserHint')))),
          account.configured
            ? h('div', { className: 'dsh-vm-account-actions dsh-vm-account-actions-bottom' },
              h(SettingsButton, {
                busy: busy === 'douyin-test',
                disabled: busy !== '',
                onClick: () => void testDouyin(),
              }, t('testConnection')),
              h(SettingsButton, {
                variant: 'ghost',
                busy: busy === 'douyin-logout',
                disabled: busy !== '',
                onClick: () => void logoutDouyin(),
              }, t('logout')))
            : null)
      }

      /**
       * X / Instagram account card. Mirrors the Bilibili / Douyin cards: title,
       * status badge (not signed in / signing in / signed in), description,
       * account meta rows when a login is stored, a primary sign-in button that
       * opens the Host login window (switching to a status + cancel block while
       * the login is in progress), and test / sign-out actions once signed in.
       */
      function renderSocialLoginCard(target) {
        const platform = target.id
        const account = socialAccountView(snapshot.accounts?.[platform], socialAccounts[platform])
        const login = socialLogin[platform] ?? null
        const loginActive = login !== null
        return h('div', { className: 'dsh-vm-account' },
          h('div', { className: 'dsh-vm-account-head' },
            h('h4', { className: 'dsh-vm-account-title' }, t(target.titleKey)),
            h(SettingsBadge, { tone: loginActive ? 'warn' : account.configured ? 'ok' : undefined },
              loginActive ? t('loggingIn') : account.configured ? t('loggedIn') : t('notLoggedIn'))),
          h('p', { className: 'dsh-vm-account-desc' }, t(target.descKey)),
          account.configured
            ? h('div', { className: 'dsh-vm-account-meta' },
              account.account.name !== '' ? h(SettingsMetaRow, { label: t('accountLabel'), value: account.account.name }) : null,
              account.account.uid !== '' ? h(SettingsMetaRow, { label: t('uidLabel'), value: account.account.uid }) : null,
              account.cookieFields > 0 ? h(SettingsMetaRow, { label: t('cookieFields'), value: String(account.cookieFields) }) : null,
              account.updatedAt !== ''
                ? h(SettingsMetaRow, { label: t('updatedAtLabel'), value: formatDateTime(account.updatedAt) })
                : null)
            : null,
          loginActive
            ? h('div', { className: 'dsh-vm-account-body' },
              h('div', { className: 'dsh-vm-qr dsh-vm-browser-qr' },
                h('p', {
                  className: 'dsh-vm-qr-text',
                  role: 'status',
                }, login.message),
                h(SettingsButton, {
                  variant: 'secondary',
                  small: true,
                  busy: busy === `${platform}-login-cancel`,
                  disabled: busy !== '',
                  onClick: () => void cancelSocialLogin(target),
                }, t('socialCancel'))),
              // The status line already says "close the window and the login
              // is read automatically", so only the captcha / Cookie note stays.
              h('p', { className: 'dsh-vm-hint' }, t('socialLoginActiveHint')))
            : h(React.Fragment, null,
              h('div', { className: 'dsh-vm-account-actions' },
                h(SettingsButton, {
                  variant: 'primary',
                  busy: busy === `${platform}-login-start`,
                  disabled: busy !== '',
                  onClick: () => void startSocialLogin(target),
                }, account.configured ? t('socialRelogin') : t('socialLogin'))),
              h('div', { className: 'dsh-vm-account-body' },
                h('p', { className: 'dsh-vm-hint' }, t(target.hintKey)))),
          account.configured
            ? h('div', { className: 'dsh-vm-account-actions dsh-vm-account-actions-bottom' },
              h(SettingsButton, {
                busy: busy === `${platform}-test`,
                disabled: busy !== '',
                onClick: () => void testSocialLogin(target),
              }, t('testConnection')),
              h(SettingsButton, {
                variant: 'ghost',
                busy: busy === `${platform}-logout`,
                disabled: busy !== '',
                onClick: () => void logoutSocialLogin(target),
              }, t('logout')))
            : null)
      }

      function renderXCard() {
        return renderSocialLoginCard(SOCIAL_LOGIN_PLATFORMS[0])
      }

      function renderInstagramCard() {
        return renderSocialLoginCard(SOCIAL_LOGIN_PLATFORMS[1])
      }

      function renderLoginWindowSettings() {
        const settings = snapshot.settings
        const browser = settings.loginBrowser === 'chrome' ? 'chrome' : 'edge'
        const current = typeof settings.loginProfileDir === 'string' ? settings.loginProfileDir : ''
        const controlsDisabled = busy !== '' || saving || picking !== '' || dirBrowser !== ''
        return h('div', { className: 'dsh-vm-card dsh-vm-card-pad' },
          h('div', { className: 'dsh-vm-block dsh-vm-block-first' },
            h('div', { className: 'dsh-vm-label' }, t('loginWindowTitle')),
            h('p', { className: 'dsh-vm-desc' }, t('loginWindowDesc'))),
          h(SettingsInfoRow, { label: t('loginBrowser'), description: t('loginBrowserDesc') },
            h(SettingsSelect, {
              value: browser,
              label: t('loginBrowser'),
              disabled: saving || busy !== '',
              options: [
                { value: 'edge', label: t('loginBrowserEdge') },
                { value: 'chrome', label: t('loginBrowserChrome') },
              ],
              onChange: (value) => void savePatch({ loginBrowser: value }),
            })),
          h('div', { className: 'dsh-vm-block' },
            h('label', { className: 'dsh-vm-label', htmlFor: 'dsh-vm-login-profile-dir' }, t('loginProfileDir')),
            h('div', { className: 'dsh-vm-path-row' },
              h('input', {
                id: 'dsh-vm-login-profile-dir',
                type: 'text',
                className: 'dsh-vm-input',
                spellCheck: false,
                placeholder: t('loginProfileDirPlaceholder'),
                value: loginProfileDirDraft,
                disabled: controlsDisabled,
                onChange: (event) => {
                  loginProfileDirDirtyRef.current = true
                  setLoginProfileDirDraft(event.target.value)
                },
              })),
            h('p', { className: 'dsh-vm-hint' }, t('loginProfileDirHint')),
            h('div', { className: 'dsh-vm-account-actions' },
              h(SettingsButton, {
                variant: 'primary',
                busy: busy === 'login-profile-save',
                disabled: controlsDisabled || loginProfileDirDraft.trim() === current,
                onClick: () => void changeLoginProfileDirectory(),
              }, t('loginProfileDirSave')))))
      }

      function renderViewing() {
        const settings = snapshot.settings
        const speech = snapshot.speech
        const speechProviders = Array.isArray(speech?.providers) ? speech.providers : []
        const speechReady = speech?.available === true && speechProviders.some((provider) =>
          ['ready', 'standby', 'waking'].includes(provider.phase ?? 'ready'))
        const providerOptions = [{ value: 'auto', label: t('asrAuto') }]
        const selection = speech?.selection
        const currentProvider =
          selection !== null && selection !== undefined && selection.mode === 'explicit'
            ? selection.providerId
            : 'auto'
        if (speech?.available === true) {
          for (const provider of speechProviders) {
            providerOptions.push({ value: provider.id, label: provider.name !== '' ? provider.name : provider.id })
          }
          if (currentProvider !== 'auto' && !providerOptions.some((option) => option.value === currentProvider)) {
            providerOptions.push({ value: currentProvider, label: currentProvider })
          }
        }
        return h('div', { className: 'dsh-vm-card dsh-vm-card-pad' },
          h(SettingsInfoRow, { label: t('framesPerBatch'), description: t('framesDesc') },
            h(SettingsSelect, {
              value: String(settings.framesPerBatch),
              label: t('framesPerBatch'),
              disabled: saving,
              options: [8, 12, 16].map((count) => ({ value: String(count), label: `${count} ${t('framesUnit')}` })),
              onChange: (value) => void savePatch({ framesPerBatch: Number(value) }),
            })),
          h(SettingsInfoRow, { label: t('density'), description: t('densityDesc') },
            h(SettingsSelect, {
              value: settings.density,
              label: t('density'),
              disabled: saving,
              options: [
                { value: 'auto', label: t('densityAuto') },
                { value: 'fine', label: t('densityFine') },
              ],
              onChange: (value) => void savePatch({ density: value }),
            })),
          h(SettingsInfoRow, { label: t('parseLevel'), description: t('parseLevelDesc') },
            h(SettingsSelect, {
              value: settings.parseLevel,
              label: t('parseLevel'),
              disabled: saving,
              options: PARSE_LEVEL_OPTIONS.map((option) => ({ value: option.value, label: t(option.labelKey) })),
              onChange: (value) => void savePatch({ parseLevel: value }),
            })),
          h(SettingsInfoRow, { label: t('transcribe'), description: t('transcribeDesc') },
            h(SettingsSelect, {
              value: settings.transcribeMode,
              label: t('transcribe'),
              disabled: saving,
              options: [
                { value: 'off', label: t('transcribeOff') },
                { value: 'auto', label: t('transcribeAuto') },
                { value: 'always', label: t('transcribeAlways') },
              ],
              onChange: (value) => void savePatch({ transcribeMode: value }),
            })),
          h(SettingsInfoRow, { label: t('asrProvider'), description: t('asrProviderDesc') },
            speech?.available === true
              ? h(SettingsSelect, {
                value: currentProvider,
                label: t('asrProvider'),
                disabled: saving || busy !== '',
                options: providerOptions,
                onChange: (value) => void changeAsrProvider(value),
              })
              : h('span', { className: 'dsh-vm-hint' }, t('asrUnavailable'))),
          speech?.available !== true
            ? h('div', { className: 'dsh-vm-banner warn', role: 'status' },
              h('span', { className: 'dsh-vm-banner-text' }, t('asrSetup')))
            : !speechReady
              ? h('div', { className: 'dsh-vm-banner warn', role: 'status' },
                h('span', { className: 'dsh-vm-banner-text' }, t('asrNotReady')))
              : null,
          h(SettingsInfoRow, { label: t('comments'), description: t('commentsDesc') },
            h(SettingsSwitch, {
              checked: settings.comments,
              disabled: saving,
              label: t('comments'),
              onChange: (value) => void savePatch({ comments: value }),
            })),
          h(SettingsInfoRow, { label: t('danmaku'), description: t('danmakuDesc') },
            h(SettingsSwitch, {
              checked: settings.danmaku,
              disabled: saving,
              label: t('danmaku'),
              onChange: (value) => void savePatch({ danmaku: value }),
            })),
          h(SettingsInfoRow, { label: t('subtitles'), description: t('subtitlesDesc') },
            h(SettingsSwitch, {
              checked: settings.subtitles,
              disabled: saving,
              label: t('subtitles'),
              onChange: (value) => void savePatch({ subtitles: value }),
            })))
      }

      function renderPricing() {
        const settings = snapshot.settings
        const modelPreset = settings.modelPricingPreset ?? 'deepseek-flash-auto'
        const speechPreset = settings.speechPricingPreset ?? 'auto'
        const modelPreview = modelPricePreview(settings)
        const speechPreview = speechPricePreview(settings, snapshot.speech)
        const modelHint =
          modelPreview.mode === 'custom'
            ? ''
            : modelPreview.price === null
              ? t('priceNotEstimatedModel')
              : `${t('priceCurrent')}：${formatRate(modelPreview.price)} ${t('priceInputUnit')}（${modelPreview.peak ? t('pricePeak') : t('priceOffPeak')}，${t('priceCacheMiss')}）`
        let speechHint = ''
        if (speechPreview.mode !== 'custom') {
          if (speechPreview.mode === 'none') speechHint = t('priceNotEstimatedSpeech')
          else if (speechPreview.mode === 'no-service') speechHint = t('priceSpeechNoService')
          else if (speechPreview.mode === 'unknown') speechHint = t('priceSpeechUnknownProvider')
          else if (speechPreview.price === 0) speechHint = `${t('priceCurrent')}：${t('priceFree')}（${t(speechPreview.labelKey)}）`
          else if (speechPreview.price === null) speechHint = t('priceSpeechUnknownProvider')
          else speechHint = `${t('priceCurrent')}：${formatRate(speechPreview.price)} ${t('priceSpeechUnit')}（${t(speechPreview.labelKey)}）`
        }
        return h('div', { className: 'dsh-vm-card dsh-vm-card-pad' },
          h(SettingsInfoRow, { label: t('priceModelPreset'), description: t('priceModelPresetDesc') },
            h(SettingsSelect, {
              value: modelPreset,
              label: t('priceModelPreset'),
              disabled: saving,
              options: MODEL_PRICE_PRESETS.map((option) => ({ value: option.value, label: t(option.labelKey) })),
              onChange: (value) => {
                const patch = { modelPricingPreset: value }
                if (value === 'custom' && settings.inputPricePerMillion === null && modelPreview.price !== null) {
                  patch.inputPricePerMillion = modelPreview.price
                }
                void savePatch(patch)
              },
            })),
          modelPreset === 'custom'
            ? h(SettingsInfoRow, { label: t('priceInput'), description: t('priceInputDesc') },
              h(SettingsPriceInput, {
                value: settings.inputPricePerMillion,
                disabled: saving,
                label: t('priceInput'),
                placeholder: t('priceUnset'),
                unit: t('priceInputUnit'),
                onCommit: (value) => void savePatch({ inputPricePerMillion: value }),
              }))
            : h('p', { className: 'dsh-vm-price-note' }, modelHint),
          h(SettingsInfoRow, { label: t('priceSpeechPreset'), description: t('priceSpeechPresetDesc') },
            h(SettingsSelect, {
              value: speechPreset,
              label: t('priceSpeechPreset'),
              disabled: saving,
              options: SPEECH_PRICE_PRESETS.map((option) => ({ value: option.value, label: t(option.labelKey) })),
              onChange: (value) => {
                const patch = { speechPricingPreset: value }
                if (value === 'custom' && settings.speechPricePerMinute === null && speechPreview.price !== null) {
                  patch.speechPricePerMinute = speechPreview.price
                }
                void savePatch(patch)
              },
            })),
          speechPreset === 'custom'
            ? h(SettingsInfoRow, { label: t('priceSpeech'), description: t('priceSpeechDesc') },
              h(SettingsPriceInput, {
                value: settings.speechPricePerMinute,
                disabled: saving,
                label: t('priceSpeech'),
                placeholder: t('priceUnset'),
                unit: t('priceSpeechUnit'),
                onCommit: (value) => void savePatch({ speechPricePerMinute: value }),
              }))
            : h('p', { className: 'dsh-vm-price-note' }, speechHint),
          h('p', { className: 'dsh-vm-hint' }, t('priceHint')))
      }

      function renderLibrary() {
        const library = snapshot.library
        const videos = library.videos ?? []
        const confirmText =
          confirmClear === 'frames'
            ? t('confirmFrames')
            : confirmClear === 'transcripts'
              ? t('confirmTranscripts')
              : confirmClear === 'all'
                ? t('confirmAll')
                : ''
        return h('div', { className: 'dsh-vm-card dsh-vm-card-pad' },
          h('div', { className: 'dsh-vm-block dsh-vm-block-first' },
            h('label', { className: 'dsh-vm-label', htmlFor: 'dsh-vm-library-dir' }, t('libraryPath')),
            h('div', { className: 'dsh-vm-path-row' },
              h('input', {
                id: 'dsh-vm-library-dir',
                type: 'text',
                className: 'dsh-vm-input',
                spellCheck: false,
                placeholder: t('libraryPathPlaceholder'),
                value: libraryDirDraft,
                disabled: busy !== '' || saving || picking !== '' || dirBrowser !== '',
                onChange: (event) => {
                  libraryDirDirtyRef.current = true
                  setLibraryDirDraft(event.target.value)
                },
              }),
              h('button', {
                type: 'button',
                className: 'dsh-vm-folder-btn',
                title: t('chooseFolder'),
                'aria-label': t('chooseFolder'),
                disabled: busy !== '' || saving || picking !== '' || dirBrowser !== '',
                onClick: () => openDirectoryDialog('library'),
              }, h(FolderGlyph, { size: 16 }))),
            h('p', { className: 'dsh-vm-hint' }, t('libraryPathHint')),
            h('div', { className: 'dsh-vm-account-actions' },
              h(SettingsButton, {
                variant: 'primary',
                busy: busy === 'library-migrate',
                disabled: busy !== '' || saving || picking !== '' || dirBrowser !== '' || libraryDirDraft.trim() === '' || libraryDirDraft.trim() === library.dir,
                onClick: () => void changeLibraryDirectory(true),
              }, t('libraryMigrate')),
              h(SettingsButton, {
                variant: 'secondary',
                busy: busy === 'library-save',
                disabled: busy !== '' || saving || picking !== '' || dirBrowser !== '' || libraryDirDraft.trim() === '' || libraryDirDraft.trim() === library.dir,
                onClick: () => void changeLibraryDirectory(false),
              }, t('librarySavePath')))),
          h(SettingsInfoRow, { label: t('libraryCount') },
            h('span', { className: 'dsh-vm-hint' }, String(library.count))),
          h(SettingsInfoRow, { label: t('libraryBytes') },
            h('span', { className: 'dsh-vm-hint' }, formatBytes(library.bytes))),
          h(SettingsInfoRow, { label: t('libraryNotes') },
            h('span', { className: 'dsh-vm-hint' }, String(library.notesCount))),
          h('div', { className: 'dsh-vm-block' },
            h('div', { className: 'dsh-vm-label' }, t('libraryTitle')),
            confirmClear !== null
              ? h('div', { className: 'dsh-vm-clear-confirm' },
                h('span', null, confirmText),
                h('div', { className: 'dsh-vm-button-row' },
                  h(SettingsButton, {
                    variant: 'danger',
                    busy: busy === 'library-clear',
                    disabled: busy !== '',
                    onClick: () => void clearCache(confirmClear),
                  }, t('confirmClear')),
                  h(SettingsButton, {
                    variant: 'ghost',
                    disabled: busy !== '',
                    onClick: () => setConfirmClear(null),
                  }, t('dismiss'))))
              : h('div', { className: 'dsh-vm-actions' },
                h(SettingsButton, { disabled: busy !== '', onClick: () => setConfirmClear('frames') }, t('clearFrames')),
                h(SettingsButton, { disabled: busy !== '', onClick: () => setConfirmClear('transcripts') }, t('clearTranscripts')),
                h(SettingsButton, { disabled: busy !== '', onClick: () => setConfirmClear('all') }, t('clearAll')),
                h(SettingsButton, {
                  variant: 'primary',
                  busy: busy === 'export',
                  disabled: busy !== '',
                  onClick: () => void exportNotes(),
                }, t('exportNotes'))),
            exportResult !== ''
              ? h('div', { className: 'dsh-vm-detail' },
                h('div', { className: 'dsh-vm-label' }, t('exportPath')),
                h('code', { className: 'dsh-vm-code' }, exportResult))
              : null,
            h('div', { className: 'dsh-vm-list' },
              videos.length === 0
                ? h('div', { className: 'dsh-vm-empty' }, t('libraryEmpty'))
                : videos.map((video, index) =>
                  h('div', { className: 'dsh-vm-list-row', key: `${video.id}:${index}` },
                    h('div', { className: 'dsh-vm-list-main' },
                      h('div', { className: 'dsh-vm-list-title', title: video.title || video.url }, video.title || video.url),
                      h('div', { className: 'dsh-vm-list-meta' },
                        h('span', null, platformDisplayName(t, video.platform)),
                        h('span', null, contentTypeName(t, video.type)),
                        video.type === 'note'
                          ? h('span', null, `${video.frames} ${t('imageCountUnit')}`)
                          : h('span', null, `${formatClock(video.duration)} · ${video.frames} ${t('frameCountUnit')}`))),
                    h('div', { className: 'dsh-vm-list-side' },
                      h('span', null, video.hasNotes ? t('notesYes') : t('notesNo')),
                      h('span', null, formatDateTime(video.updatedAt))))))))
      }

      function renderDownload() {
        const current = typeof snapshot.settings.downloadDir === 'string' ? snapshot.settings.downloadDir : ''
        return h('div', { className: 'dsh-vm-card dsh-vm-card-pad' },
          h('div', { className: 'dsh-vm-block dsh-vm-block-first' },
            h('label', { className: 'dsh-vm-label', htmlFor: 'dsh-vm-download-dir' }, t('downloadPath')),
            h('div', { className: 'dsh-vm-path-row' },
              h('input', {
                id: 'dsh-vm-download-dir',
                type: 'text',
                className: 'dsh-vm-input',
                spellCheck: false,
                placeholder: t('downloadPathPlaceholder'),
                value: downloadDirDraft,
                disabled: busy !== '' || saving || picking !== '' || dirBrowser !== '',
                onChange: (event) => {
                  downloadDirDirtyRef.current = true
                  setDownloadDirDraft(event.target.value)
                },
              }),
              h('button', {
                type: 'button',
                className: 'dsh-vm-folder-btn',
                title: t('chooseFolder'),
                'aria-label': t('chooseFolder'),
                disabled: busy !== '' || saving || picking !== '' || dirBrowser !== '',
                onClick: () => openDirectoryDialog('download'),
              }, h(FolderGlyph, { size: 16 }))),
            h('p', { className: 'dsh-vm-hint' }, t('downloadPathHint')),
            h('div', { className: 'dsh-vm-account-actions' },
              h(SettingsButton, {
                variant: 'primary',
                busy: busy === 'download-save',
                disabled: busy !== '' || saving || picking !== '' || dirBrowser !== '' || downloadDirDraft.trim() === '' || downloadDirDraft.trim() === current,
                onClick: () => void changeDownloadDirectory(),
              }, t('downloadPathSave'))),
            current !== '' ? h('p', { className: 'dsh-vm-hint' }, `${t('downloadCurrentDir')}：${current}`) : null))
      }

      function renderDesktop() {
        const desktop = snapshot.desktop
        const admin = desktop.admin
        return h('div', { className: 'dsh-vm-card dsh-vm-card-pad' },
          h(SettingsInfoRow, { label: t('desktopEnabled'), description: t('desktopEnabledDesc') },
            h(SettingsSwitch, {
              checked: snapshot.settings.desktopEnabled,
              disabled: saving,
              label: t('desktopEnabled'),
              onChange: (value) => void savePatch({ desktopEnabled: value }),
            })),
          h(SettingsInfoRow, { label: t('desktopStatus') },
            h(SettingsBadge, { tone: desktop.available ? 'ok' : 'warn' },
              desktop.available ? t('available') : t('unavailable'))),
          h(SettingsInfoRow, { label: t('version') },
            h('span', { className: 'dsh-vm-hint' }, desktop.version || '—')),
          h(SettingsInfoRow, { label: t('adminLabel') },
            admin === undefined
              ? h('span', { className: 'dsh-vm-hint' }, '—')
              : h(SettingsBadge, { tone: admin ? 'ok' : 'warn' }, admin ? t('adminYes') : t('adminNo'))),
          h(SettingsInfoRow, { label: t('toolLoading') },
            h('span', { className: 'dsh-vm-hint' }, t('toolLoadingOnDemand'))),
          h('div', { className: 'dsh-vm-row' },
            h('div', { className: 'dsh-vm-row-main' },
              h('div', { className: 'dsh-vm-label' }, t('programPath')),
              h('code', { className: 'dsh-vm-code' }, desktop.path))),
          desktop.available === false
            ? h('div', { className: 'dsh-vm-block' }, h('p', { className: 'dsh-vm-hint' }, t('desktopMissing')))
            : null,
          admin === false
            ? h('div', { className: 'dsh-vm-block' }, h('p', { className: 'dsh-vm-hint' }, t('adminHint')))
            : null,
          h('div', { className: 'dsh-vm-block' },
            h('div', { className: 'dsh-vm-actions' },
              h(SettingsButton, {
                variant: 'secondary',
                busy: busy === 'desktop-test',
                disabled: busy !== '' || desktop.available !== true,
                onClick: () => void runDesktopTest(),
              }, t('testSnapshot'))),
            desktopResult === null
              ? null
              : desktopResult.ok === true
                ? h('div', { className: 'dsh-vm-result ok' },
                  h('div', { className: 'dsh-vm-inline' },
                    h(SettingsBadge, { tone: 'ok' }, t('testOk')),
                    typeof desktopResult.windows === 'number'
                      ? h('span', { className: 'dsh-vm-hint' }, `${t('windowsLabel')} ${desktopResult.windows}`)
                      : null),
                  desktopResult.window
                    ? h('div', { className: 'dsh-vm-detail' },
                      `${t('testWindow')}：${desktopResult.window.title || desktopResult.window.id || ''}`)
                    : null)
                : h('div', { className: 'dsh-vm-result error' },
                  h('div', { className: 'dsh-vm-inline' },
                    h(SettingsBadge, { tone: 'error' }, t('testFailed')),
                    typeof desktopResult.windows === 'number'
                      ? h('span', { className: 'dsh-vm-hint' }, `${t('windowsLabel')} ${desktopResult.windows}`)
                      : null),
                  h('pre', { className: 'dsh-vm-pre' }, desktopResult.message ?? t('actionFailed')))))
      }

      function renderDiagnoseResult() {
        if (diagnoseResult === null) return null
        const result = diagnoseResult
        const pairs = []
        const addPair = (key, label, value) => {
          if (value === undefined || value === null || value === '') return
          pairs.push(h('dt', { key: `${key}-key` }, label), h('dd', { key: `${key}-value` }, value))
        }
        if (result.ok === true) {
          addPair('platform', t('platformLabel'), platformDisplayName(t, result.platform))
          addPair('type', t('typeLabel'), contentTypeName(t, result.type))
          addPair('id', t('idLabel'), result.id)
          addPair('title', t('titleLabel'), result.title)
          addPair('author', t('authorLabel'), result.author)
          if (Number(result.duration) > 0) addPair('duration', t('durationLabel'), formatClock(result.duration))
          addPair('resolved', t('resolvedUrlLabel'), result.resolvedUrl)
          if (Array.isArray(result.redirects) && result.redirects.length > 0) {
            addPair('redirects', t('redirectsLabel'), String(result.redirects.length))
          }
          if (Number(result.imageCount) > 0) addPair('images', t('imageCountLabel'), String(result.imageCount))
          addPair('frameable', t('frameableLabel'), result.frameable ? t('yes') : t('no'))
          addPair('subtitle', t('subtitleAvailableLabel'), result.hasSubtitle ? t('yes') : t('no'))
        } else {
          addPair('stage', t('stageLabel'), result.stage)
          if (result.platform) addPair('platform', t('platformLabel'), platformDisplayName(t, result.platform))
          if (result.type) addPair('type', t('typeLabel'), contentTypeName(t, result.type))
          addPair('resolved', t('resolvedUrlLabel'), result.resolvedUrl)
          if (Array.isArray(result.redirects) && result.redirects.length > 0) {
            addPair('redirects', t('redirectsLabel'), String(result.redirects.length))
          }
        }
        const notes = Array.isArray(result.notes) ? result.notes.filter((note) => typeof note === 'string' && note !== '') : []
        return h('div', { className: `dsh-vm-result ${result.ok === true ? 'ok' : 'error'}` },
          h('div', { className: 'dsh-vm-inline' },
            h(SettingsBadge, { tone: result.ok === true ? 'ok' : 'error' }, result.ok === true ? t('diagOk') : t('diagFail'))),
          pairs.length > 0 ? h('dl', { className: 'dsh-vm-kv' }, pairs) : null,
          result.ok === true
            ? null
            : h('div', { className: 'dsh-vm-detail' },
              h('div', { className: 'dsh-vm-label' }, t('reasonLabel')),
              h('pre', { className: 'dsh-vm-pre' }, result.message ?? t('actionFailed'))),
          notes.length > 0
            ? h('div', { className: 'dsh-vm-detail' },
              h('div', { className: 'dsh-vm-label' }, t('notesLabel')),
              notes.map((note, index) => h('div', { key: `${index}:${note}` }, `- ${note}`)))
            : null)
      }

      function renderDiagnostics() {
        return h('div', { className: 'dsh-vm-card' },
          h('div', { className: 'dsh-vm-card-pad' },
            h('div', { className: 'dsh-vm-block dsh-vm-block-first' },
              h('div', { className: 'dsh-vm-label' }, t('diagTitle')),
              h('p', { className: 'dsh-vm-desc' }, t('diagDesc')),
              h('textarea', {
                className: 'dsh-vm-input',
                rows: 2,
                placeholder: t('diagPlaceholder'),
                value: diagnoseUrl,
                spellCheck: false,
                'aria-label': t('diagPlaceholder'),
                onChange: (event) => setDiagnoseUrl(event.target.value),
              }),
              h('div', { className: 'dsh-vm-actions' },
                h(SettingsButton, {
                  variant: 'secondary',
                  busy: diagnoseBusy,
                  disabled: diagnoseBusy || diagnoseUrl.trim() === '',
                  onClick: () => void runDiagnose(),
                }, diagnoseBusy ? t('diagRunning') : t('diagRun'))),
              renderDiagnoseResult())))
      }

      if (snapshot === null) {
        // No accounts section exists yet, so load errors stay at the top.
        return h('div', { className: 'dsh-vm-page' },
          h('style', null, videoSettingsStyles()),
          renderHeader(),
          ...renderBanners(),
          loading
            ? h(SettingsSpinner, { label: t('loading') })
            : h('div', { className: 'dsh-vm-card dsh-vm-card-pad' },
              h('div', { className: 'dsh-vm-empty' }, t('loadFailed')),
              h(SettingsButton, { variant: 'secondary', onClick: () => void load(true) }, t('retry'))))
      }

      return h('div', { className: 'dsh-vm-page' },
        h('style', null, videoSettingsStyles()),
        renderHeader(),
        renderPlatformSupport(),
        h('section', { className: 'dsh-vm-section' },
          h(SettingsSectionHead, { title: t('accountsTitle'), description: t('accountsDesc') }),
          ...renderBanners(),
          h('div', { className: 'dsh-vm-accounts' },
            renderBilibiliCard(),
            renderDouyinCard(),
            renderXCard(),
            renderInstagramCard()),
          renderLoginWindowSettings()),
        h('section', { className: 'dsh-vm-section' },
          h(SettingsSectionHead, { title: t('viewingTitle'), description: t('viewingDesc') }),
          renderViewing()),
        h('section', { className: 'dsh-vm-section' },
          h(SettingsSectionHead, { title: t('priceTitle'), description: t('priceDesc') }),
          renderPricing()),
        h('section', { className: 'dsh-vm-section' },
          h(SettingsSectionHead, { title: t('libraryTitle'), description: t('libraryDesc') }),
          renderLibrary()),
        h('section', { className: 'dsh-vm-section' },
          h(SettingsSectionHead, { title: t('downloadTitle'), description: t('downloadDesc') }),
          renderDownload()),
        h('section', { className: 'dsh-vm-section' },
          h(SettingsSectionHead, { title: t('desktopTitle'), description: t('desktopDesc') }),
          renderDesktop(),
          renderDiagnostics()),
        dirBrowser !== '' ? h(DirectoryPickerDialog, {
          key: dirBrowser,
          kind: dirBrowser,
          api,
          t,
          initialPath: initialDirectoryFor(dirBrowser),
          onSelect: (picked) => {
            if (typeof picked === 'string' && picked.trim() !== '') {
              if (dirBrowser === 'download') {
                downloadDirDirtyRef.current = true
                setDownloadDirDraft(picked.trim())
              } else {
                libraryDirDirtyRef.current = true
                setLibraryDirDraft(picked.trim())
              }
            }
            setDirBrowser('')
          },
          onClose: () => setDirBrowser(''),
          onFallbackPicker: () => {
            const kind = dirBrowser
            setDirBrowser('')
            void browseDirectory(kind)
          },
        }) : null)
    }

    /** The user's parse-level choice, mirrored from settings-store.js for the browser. */
    const PARSE_LEVELS = Object.freeze(['auto', 'standard', 'dense', 'efficient'])
    const PARSE_LEVEL_OPTIONS = Object.freeze([
      { value: 'auto', labelKey: 'parseLevelAuto', descKey: 'parseLevelAutoDesc' },
      { value: 'standard', labelKey: 'parseLevelStandard', descKey: 'parseLevelStandardDesc' },
      { value: 'dense', labelKey: 'parseLevelDense', descKey: 'parseLevelDenseDesc' },
      { value: 'efficient', labelKey: 'parseLevelEfficient', descKey: 'parseLevelEfficientDesc' },
    ])

    function normalizeParseLevel(value) {
      return PARSE_LEVELS.includes(value) ? value : 'auto'
    }

    const PARSE_SEAT_CSS = `
        .dsh-vm-parse-seat{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:220px;height:28px;padding:0 4px 0 12px;border:none;border-radius:var(--dsw-radius-sm);outline:none;background:transparent;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;font-weight:500;white-space:nowrap;cursor:pointer;}
        .dsh-vm-parse-seat:hover:not(:disabled),.dsh-vm-parse-seat[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover);}
        .dsh-vm-parse-seat:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));}
        .dsh-vm-parse-seat:disabled{color:var(--dsw-alias-label-dimmed);cursor:default;}
        .dsh-vm-parse-seat[data-level="dense"]{color:var(--dsw-alias-brand-primary);}
        .dsh-vm-parse-seat-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
        .dsh-vm-parse-seat svg{flex:none;}
        .dsh-vm-parse-chevron{color:var(--dsw-alias-label-caption);}
        @container (max-width:620px){.dsh-vm-parse-seat-label{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;}}
        .dsh-vm-parse-item{display:flex;flex-direction:column;gap:2px;min-width:0;max-width:300px;}
        .dsh-vm-parse-item-name{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);}
        .dsh-vm-parse-item-desc{font-size:12px;line-height:16px;color:var(--dsw-alias-label-caption);white-space:normal;}
        .dsh-vm-parse-native{appearance:auto;font:inherit;}
    `

    function ParseLevelIcon({ className, size = 14 }) {
      return h('svg', {
        viewBox: '0 0 16 16', width: size, height: size, className, 'aria-hidden': true, focusable: 'false',
      },
      h('rect', { x: 1.5, y: 3, width: 13, height: 10, rx: 2, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 }),
      h('path', { d: 'M4.5 6.5h7M4.5 9h4.5', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }))
    }

    function ChevronIcon({ className }) {
      return h('svg', {
        viewBox: '0 0 16 16', width: 12, height: 12, className, 'aria-hidden': true, focusable: 'false',
      }, h('path', { d: 'M4 6l4 4 4-4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    /**
     * The composer's parse-level chip: shown only in Video mode sessions, it
     * persists the user's choice through the settings service so every
     * watch_video call starts from it.
     */
    function ParseLevelSeat({ sessionId, useSessions, api, t }) {
      const preset = useSessions((sessions) => sessions.byId?.[sessionId]?.projectionValues?.agentPreset)
      const [level, setLevel] = useState('auto')
      const [open, setOpen] = useState(false)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const visible = preset === 'video'

      useEffect(() => {
        let alive = true
        if (visible) {
          api.snapshot().then((snapshot) => {
            if (alive) setLevel(normalizeParseLevel(snapshot?.settings?.parseLevel))
          }, () => {})
        }
        return () => { alive = false }
      }, [visible, api])

      useEffect(() => {
        if (!visible) setOpen(false)
      }, [visible])

      const toggle = () => {
        if (busy) return
        const next = !open
        setOpen(next)
        if (next) {
          // The settings page may have changed the level since this chip mounted.
          api.snapshot().then((snapshot) => {
            setLevel(normalizeParseLevel(snapshot?.settings?.parseLevel))
          }, () => {})
        }
      }

      const choose = async (value) => {
        setOpen(false)
        if (value === level) return
        setBusy(true)
        setError('')
        try {
          const settings = await api.updateSettings({ parseLevel: value })
          setLevel(normalizeParseLevel(settings?.parseLevel ?? value))
        } catch (problem) {
          setError(problem?.message ?? t('actionFailed'))
        } finally {
          setBusy(false)
        }
      }

      const current = PARSE_LEVEL_OPTIONS.find((option) => option.value === level) ?? PARSE_LEVEL_OPTIONS[0]
      const currentLabel = t(current.labelKey)
      const style = h('style', null, PARSE_SEAT_CSS)
      if (!visible) return style

      const anchor = h('button', {
          type: 'button',
          className: 'dsh-vm-parse-seat',
          'data-level': level,
          'aria-haspopup': 'menu',
          'aria-expanded': open,
          'aria-label': `${t('parseLevel')}: ${currentLabel}`,
          title: error !== '' ? error : t('parseLevelSeatHint'),
          disabled: busy,
          onClick: toggle,
        },
        h(ParseLevelIcon, { className: 'dsh-vm-parse-seat-icon' }),
        h('span', { className: 'dsh-vm-parse-seat-label' }, `${t('parseLevel')} · ${currentLabel}`),
        h(ChevronIcon, { className: 'dsh-vm-parse-chevron' }))

      return h(React.Fragment, null,
        style,
        HostMenu === undefined
          ? h('select', {
            className: 'dsh-vm-parse-seat dsh-vm-parse-native',
            value: level,
            disabled: busy,
            'aria-label': t('parseLevel'),
            title: error !== '' ? error : t('parseLevelSeatHint'),
            onChange: (event) => void choose(event.target.value),
          }, PARSE_LEVEL_OPTIONS.map((option) => h('option', { key: option.value, value: option.value }, t(option.labelKey))))
          : h(HostMenu, {
            open,
            onClose: () => setOpen(false),
            anchor,
            items: PARSE_LEVEL_OPTIONS.map((option) => ({
              id: option.value,
              label: h('span', { className: 'dsh-vm-parse-item' },
                h('span', { className: 'dsh-vm-parse-item-name' }, t(option.labelKey)),
                h('span', { className: 'dsh-vm-parse-item-desc' }, t(option.descKey))),
            })),
            selectedId: level,
            onSelect: (value) => void choose(value),
            align: 'start',
            side: 'top',
            portal: true,
          }))
    }

    async function pickHostDirectory(ctx, host = globalThis) {
      // Mirror DSH's own native directory-picker flow: in the desktop app the
      // preload exposes __DSH_DIRECTORY_PICKER__.pick(); ordinary web sessions
      // fall back to the uiWorkspace service (Host-native chooser / browse).
      const desktop = host?.__DSH_DIRECTORY_PICKER__
      if (desktop !== undefined && desktop !== null && typeof desktop.pick === 'function') {
        return await desktop.pick()
      }
      const service = (typeof ctx?.get === 'function' ? ctx.get('uiWorkspace') : undefined) ?? ctx?.uiWorkspace
      if (service !== undefined && service !== null && typeof service.pickDirectory === 'function') {
        return await service.pickDirectory()
      }
      throw new Error('directory picker unavailable')
    }

    return {
      inject: ['slots', 'sessions', 'conversation', 'inputTriggers', 'locale', 'remote', 'typert', 'uiWorkspace'],
      apply(ctx) {
        const t = ctx.locale.bind(VIDEO_MODE_LOCALE_NS)
        const pickDirectory = () => pickHostDirectory(ctx)
        ctx.effect(
          () => ctx.locale.register(VIDEO_MODE_LOCALE_NS, VIDEO_MODE_UI_LOCALES),
          'video-mode: locale dictionaries',
        )
        ctx.effect(() => ctx.inputTriggers.registerSource(source), 'video-mode: video reference codec')
        ctx.slots.inject('conversation.input.reference.icon', () => ctx.slots.register({
          name: 'conversation.input.reference.icon',
          key: VIDEO_REFERENCE_SOURCE,
        }, VideoReferenceIcon))
        ctx.effect(() => {
          const onPaste = event => insertVideoLink(ctx, event)
          document.addEventListener('paste', onPaste, true)
          return () => document.removeEventListener('paste', onPaste, true)
        }, 'video-mode: paste video links')

        let remoteReady
        try {
          remoteReady = ctx.remote.$mount({
            package: VIDEO_MODE_PACKAGE,
            descriptors: buildRemoteDescriptors(),
          }).then(
            () => true,
            (problem) => {
              console.error('[video-mode] failed to mount settings RPC', problem)
              return false
            },
          )
        } catch (problem) {
          console.error('[video-mode] failed to mount settings RPC', problem)
          remoteReady = Promise.resolve(false)
        }

        async function callRemote(method, ...args) {
          const mounted = await remoteReady
          if (!mounted) throw new Error(t('hostUnavailable'))
          const namespace = ctx.get('remote:videoMode') ?? ctx.remote?.videoMode
          if (namespace === undefined || namespace === null || typeof namespace[method] !== 'function') {
            throw new Error(t('hostUnavailable'))
          }
          const result = await namespace[method](...args)
          if (result === null || result === undefined || result.ok !== true) {
            throw new Error(result?.error?.message ?? t('hostUnavailable'))
          }
          return result.value
        }

        const api = {}
        for (const [method] of VIDEO_MODE_REMOTE_METHODS) {
          api[method] = (...args) => callRemote(method, ...args)
        }

        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: VIDEO_MODE_SETTINGS_ID,
          locale: VIDEO_MODE_LOCALE_NS,
        }, VideoSettingsIcon))
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: VIDEO_MODE_SETTINGS_ID,
          order: 21,
          label: () => t('nav'),
          locale: VIDEO_MODE_LOCALE_NS,
          inject: () => ({ api, t, pickDirectory }),
        }, VideoSettingsSection))
        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: 'dsh-video-mode-parse-level',
          order: 12,
          locale: VIDEO_MODE_LOCALE_NS,
          inject: () => ({ api, t }),
        }, ParseLevelSeat))
      },
      __test: {
        PARSE_LEVEL_OPTIONS,
        formatRate,
        modelPricePreview,
        speechPricePreview,
        normalizeParseLevel,
        ParseLevelSeat,
        findVideoLink,
        describeVideoUrl,
        douyinShareCaption,
        insertVideoLink,
        uiLocales: VIDEO_MODE_UI_LOCALES,
        remoteDescriptors: buildRemoteDescriptors,
        SOCIAL_LOGIN_PLATFORMS,
        socialAccountView,
        VideoSettingsSection,
        pickHostDirectory,
      },
    }
  },
})
