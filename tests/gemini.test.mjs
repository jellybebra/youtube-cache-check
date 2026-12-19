import test from 'node:test'
import assert from 'node:assert/strict'
import { nearby, sampleGoogle, validNotice } from '../extension/gemini.mjs'

const sender = { origin: 'https://gemini.google.com', tab: { id: 5 }, documentId: 'doc', frameId: 0 }
const d = {
  initiator: sender.origin,
  tabId: 5,
  documentId: 'doc',
  frameId: 0,
  timeStamp: 30000,
  url: sender.origin + '/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?private=secret',
  statusCode: 403,
}
test('Only supported notices from the Gemini top frame', () => {
  assert.equal(validNotice(sender, 'geminiRegion'), true)
  for (const other of [
    { frameId: 1 },
    { tab: { id: 5, incognito: true } },
    { origin: sender.origin + '.example.org' },
  ])
    assert.equal(validNotice({ ...sender, ...other }, 'geminiRegion'), false)
  assert.equal(validNotice(sender, 'arbitrary text'), false)
})
test('Keep status only for the same document without storing URLs or IDs', () => {
  const item = sampleGoogle(d)
  const rows = nearby(
    [
      item,
      { ...item, doc: 'wrong', code: 'HTTP 422' },
      { ...item, tab: 8, code: 'HTTP 500' },
      { ...item, time: 1000, code: 'HTTP 502' },
      sampleGoogle({ ...d, error: 'net::ERR_CONNECTION_RESET' }),
    ],
    sender,
    30500,
  )
  assert.deepEqual(
    rows.map((r) => r.code),
    ['HTTP 403', 'ERR_CONNECTION_RESET'],
  )
  assert.deepEqual(rows[0], { time: 30000, host: 'gemini.google.com', code: 'HTTP 403', generate: true })
  for (const other of [
    { initiator: 'https://other.example' },
    { incognito: true },
    { frameId: 1 },
    { url: 'https://other.example/StreamGenerate' },
    { error: 'private text' },
  ])
    assert.equal(sampleGoogle({ ...d, ...other }), undefined)
})
