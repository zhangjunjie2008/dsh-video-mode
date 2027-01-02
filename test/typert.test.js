import test from 'node:test'
import assert from 'node:assert/strict'
import { TYPERT } from '../typert.host.js'

test('the Typert manifest uses the public package identity', () => {
  assert.equal(TYPERT.package, 'dsh-video-mode')
  assert.equal(TYPERT.invocations.length, 29)
  assert.ok(TYPERT.invocations.every((item) => item.id.startsWith('dsh-video-mode#videoMode/')))
})
