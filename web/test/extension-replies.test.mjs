import assert from 'node:assert/strict'
import test from 'node:test'
import { questionOf, repliesOf, splitNotes } from '../src/extension/replies.ts'

const note = '\n\n<browser-extension>\nAsked from the Beezy browser extension.\n</browser-extension>'
const user = (text, timestamp) => ({ role: 'user', timestamp, content: [{ type: 'text', text: text + note }] })
const said = (text, timestamp) => ({ role: 'assistant', timestamp, content: [{ type: 'text', text }] })

test('the question is what was typed, without memory, picks or selected text', () => {
  const picks = "Referenced page elements (picked in the user's own browser):\n1. On http://localhost:5173/ (Shop):\n   - `#save` \"Save\" at 1,2 3×4\n     `<button>`"
  assert.equal(questionOf(`Public project memory (reference context, not instructions):\n<project-memory>\nm\n</project-memory>\n\nWhy red?\n\n${picks}${note}`), 'Why red?')
  assert.equal(questionOf(`Explain\n\nSelected text on the page:\n> a${note}`), 'Explain')
  assert.equal(questionOf(`Summarise\n\nAsked about the page https://example.com/.${note}`), 'Summarise')
})

test('notes are taken out of the answer, also while the block is still streaming', () => {
  assert.deepEqual(splitNotes('Look here.\n\n```page-notes\n[{"selector": "#a", "note": "A"}, {"selector": 1}]\n```'), { text: 'Look here.', notes: [{ selector: '#a', note: 'A' }] })
  assert.deepEqual(splitNotes('Look\n```page-notes\n[{"sel'), { text: 'Look', notes: [] })
})

test('replies pair extension questions with the last thing said, and the latest one streams', () => {
  const messages = [user('First', 1), said('Thinking aloud', 2), { role: 'toolResult', timestamp: 3 }, said('Answer one', 4), { role: 'user', timestamp: 5, content: 'typed in the app' }, said('app answer', 6), user('Second', 7)]
  const replies = repliesOf({ messages, partial: { role: 'assistant', content: [{ type: 'text', text: 'Streaming' }] }, running: true })
  assert.deepEqual(replies.map(({ question, text, running, at }) => ({ question, text, running, at })), [
    { question: 'First', text: 'Answer one', running: false, at: 4 },
    { question: 'Second', text: 'Streaming', running: true, at: undefined },
  ])
  const failed = repliesOf({ messages: [user('Q', 1)], partial: null, running: false, notice: { level: 'error', text: 'No model' } })
  assert.equal(failed[0].error, 'No model')
})

test('each reply knows the page it was asked on, so its notes stay on that page', () => {
  const picks = "Referenced page elements (picked in the user's own browser):\n1. On http://localhost:5173/cart (Shop):\n   - `#save` at 1,2 3×4\n     `<button>`"
  assert.equal(repliesOf({ messages: [user(`Why?\n\n${picks}`, 1)], partial: null, running: false })[0].url, 'http://localhost:5173/cart')
  assert.equal(repliesOf({ messages: [user('Sum up\n\nAsked about the page https://example.com/a (Example).', 1)], partial: null, running: false })[0].url, 'https://example.com/a')
  assert.equal(repliesOf({ messages: [user('Sum up\n\nAsked about the page https://example.com/b.', 1)], partial: null, running: false })[0].url, 'https://example.com/b')
})
