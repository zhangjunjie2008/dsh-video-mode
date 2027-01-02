/**
 * Hand-written Typert manifest for the video mode's Client-callable settings
 * methods. This file has no runtime imports so the package keeps working when
 * moved between profiles without extra dependencies.
 */

const PACKAGE = 'dsh-video-mode'

function strictCodec(typeSymbol, parse, jsonSchema) {
  return {
    mode: 'strict',
    typeSymbol: `${PACKAGE}/types#${typeSymbol}`,
    create: () => ({ parse }),
    ...(jsonSchema === undefined ? {} : { jsonSchema }),
  }
}

function objectArg(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('expected a JSON object')
  }
  return value
}

function stringArg(value) {
  if (typeof value !== 'string') throw new TypeError('expected a string')
  return value
}

const ANY_OBJECT = strictCodec('JsonObject', objectArg, { type: 'object' })
const STRING = strictCodec('String', stringArg, { type: 'string' })
const RESULT = strictCodec('JsonValue', (value) => value)

const NAMESPACE = 'videoMode'
const SERVICE = 'videoMode'

function makeDescriptor(method, parameters, description) {
  return {
    id: `${PACKAGE}#${NAMESPACE}/${method}`,
    service: SERVICE,
    namespace: NAMESPACE,
    method,
    description,
    invocation: { kind: 'direct' },
    parameters: parameters.map(({ name, codec, description: parameterDescription }) => ({
      name,
      wire: name,
      description: parameterDescription,
      source: 'json',
      codec,
    })),
    result: RESULT,
  }
}

export const REMOTE_METHODS = [
  makeDescriptor('snapshot', [], 'Read settings, account status, library summary and diagnostics.'),
  makeDescriptor('updateSettings', [{ name: 'patch', codec: ANY_OBJECT, description: 'Validated preference patch.' }], 'Persist video-mode preferences.'),
  makeDescriptor('migrateLibrary', [{ name: 'targetDir', codec: STRING, description: 'Absolute destination directory for the video library.' }], 'Copy the current video library to another directory and switch to it.'),
  makeDescriptor('bilibiliQrStart', [], 'Generate a Bilibili login QR code.'),
  makeDescriptor('bilibiliQrPoll', [{ name: 'qrcodeKey', codec: STRING, description: 'Bilibili qrcode_key.' }], 'Poll one Bilibili login QR code.'),
  makeDescriptor('bilibiliTest', [], 'Verify the stored Bilibili login.'),
  makeDescriptor('bilibiliLogout', [], 'Remove stored Bilibili credentials.'),
  makeDescriptor('douyinQrStart', [], 'Open a clean browser window showing Douyin\'s own login QR code.'),
  makeDescriptor('douyinQrPoll', [], 'Check the browser-assisted Douyin login and store verified session cookies.'),
  makeDescriptor('douyinQrCancel', [], 'Close the browser-assisted Douyin login window and discard its temporary profile.'),
  makeDescriptor('douyinCookieSave', [{ name: 'cookie', codec: STRING, description: 'Douyin Cookie header value.' }], 'Validate and store a Douyin Cookie.'),
  makeDescriptor('douyinTest', [], 'Verify the stored Douyin Cookie.'),
  makeDescriptor('douyinLogout', [], 'Remove the stored Douyin Cookie.'),
  makeDescriptor('xLoginStart', [], 'Open a clean browser window showing X\'s own login page.'),
  makeDescriptor('xLoginPoll', [], 'Check the browser-assisted X login and store verified session cookies.'),
  makeDescriptor('xLoginCancel', [], 'Close the X login window and discard its temporary profile.'),
  makeDescriptor('xTest', [], 'Verify the stored X login.'),
  makeDescriptor('xLogout', [], 'Remove stored X credentials.'),
  makeDescriptor('igLoginStart', [], 'Open a clean browser window showing Instagram\'s own login page.'),
  makeDescriptor('igLoginPoll', [], 'Check the browser-assisted Instagram login and store verified session cookies.'),
  makeDescriptor('igLoginCancel', [], 'Close the Instagram login window and discard its temporary profile.'),
  makeDescriptor('igTest', [], 'Verify the stored Instagram login.'),
  makeDescriptor('igLogout', [], 'Remove stored Instagram credentials.'),
  makeDescriptor('diagnoseLink', [{ name: 'url', codec: STRING, description: 'Link or share text to diagnose.' }], 'Resolve and inspect one link without downloading frames.'),
  makeDescriptor('clearCache', [{ name: 'scope', codec: STRING, description: 'frames, transcripts, or all.' }], 'Clear cached visual frames and/or transcripts while preserving notes.'),
  makeDescriptor('exportNotes', [], 'Export all notes to a Markdown file in the video library.'),
  makeDescriptor('listDirectory', [{ name: 'path', codec: STRING, description: 'Absolute directory to list; empty lists the user home.' }], 'List subdirectories and parent/drive ancestry for the in-app directory picker.'),
  makeDescriptor('openInFileManager', [{ name: 'path', codec: STRING, description: 'Absolute directory path to open in the OS file manager.' }], 'Open a directory in the Host system file manager.'),
  makeDescriptor('desktopTest', [], 'Run an agent-desktop list-windows and snapshot smoke test.'),
  makeDescriptor('setAsrProvider', [{ name: 'providerId', codec: STRING, description: 'Speech provider id or auto.' }], 'Select the speech-to-text provider.'),
]

export const TYPERT = {
  package: PACKAGE,
  face: 'host',
  schemas: [],
  invocations: REMOTE_METHODS,
  model: {
    services: [],
    events: [],
    objects: [],
  },
}
