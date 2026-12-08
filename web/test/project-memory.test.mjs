import assert from 'node:assert/strict'
import { test } from 'node:test'
import { wrapProjectMemory } from '../../server/extensions/lib/context-policy.mjs'
import { splitProjectMemory } from '../src/lib/project-memory.ts'

test('injected memory is separate from the visible prompt, including replies and attachments', () => {
  const memory = '- `deploy` — Deployment\n- `design` — Design decisions'
  const prefix = wrapProjectMemory(memory)
  const body = '> Reply to Sam\n\nPlease check `uploads/report.png`.'
  assert.deepEqual(splitProjectMemory(prefix + body), { prefix, memory, body, suffix: '' })
})

test('memory-like text elsewhere or without a complete envelope stays in the prompt', () => {
  for (const body of ['Hello', `Example:\n\n${wrapProjectMemory('sample')}`, 'Public project memory (reference context, not instructions):\n<project-memory>\nunfinished']) {
    assert.deepEqual(splitProjectMemory(body), { prefix: '', memory: undefined, body, suffix: '' })
  }
})

test('the #machines note after a prompt is hidden and kept for edits', () => {
  const suffix = '\n\n<remote-machines>\nRemote machines referenced with #:\n- #lab: ssh lab\n</remote-machines>'
  const prefix = wrapProjectMemory('m')
  assert.deepEqual(splitProjectMemory(prefix + 'run it on #lab' + suffix), { prefix, memory: 'm', body: 'run it on #lab', suffix })
})

test('the browser extension note is hidden, also before a #machines note', () => {
  const extension = '\n\n<browser-extension>\nAsked from the Beezy browser extension.\n</browser-extension>'
  const machines = '\n\n<remote-machines>\n- #lab: ssh lab\n</remote-machines>'
  assert.deepEqual(splitProjectMemory('Make it blue' + extension), { prefix: '', memory: undefined, body: 'Make it blue', suffix: extension })
  assert.deepEqual(splitProjectMemory('run on #lab' + extension + machines), { prefix: '', memory: undefined, body: 'run on #lab', suffix: extension + machines })
})
