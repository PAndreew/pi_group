import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lastContextTokens } from '../src/lib/context-window.ts'

const model = { provider: 'test', id: 'large' }
const assistant = (usage, extra) => ({ role: 'assistant', provider: model.provider, model: model.id, usage, ...extra })

test('uses the last successful call, including cached tokens, without adding earlier calls', () => {
  assert.equal(lastContextTokens([
    assistant({ totalTokens: 1000 }),
    assistant({ input: 20, output: 10, cacheRead: 50, cacheWrite: 5 }),
    assistant({ totalTokens: 9999 }, { stopReason: 'error' }),
    assistant({ totalTokens: 9999 }, { stopReason: 'aborted' }),
  ], model), 85)
})

test('waits for new measurements after compaction or a model switch', () => {
  const history = [assistant({ totalTokens: 1000 })]
  assert.equal(lastContextTokens(history, { ...model, id: 'small' }), undefined)
  history.push({ role: 'compactionSummary' })
  assert.equal(lastContextTokens(history, model), undefined)
  history.push(assistant({ totalTokens: 200 }))
  assert.equal(lastContextTokens(history, model), 200)
})
