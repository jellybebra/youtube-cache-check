import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../extension/buffering.js', import.meta.url), 'utf8')

function player(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100 })
  const messages = []
  const events = {}
  class Video {
    isConnected = true
    playbackRate = 1
    currentTime = 0
    readyState = 0
  }
  const video = new Video()
  runInNewContext(source, {
    Date, setTimeout, clearTimeout, HTMLVideoElement: Video, HTMLMediaElement: { HAVE_FUTURE_DATA: 3 },
    chrome: { runtime: { id: 'test', async sendMessage(message) { messages.push({ ...message }) } } },
    document: { addEventListener(type, fn, capture) { assert.ok(capture); events[type] = fn } }
  })
  return {
    video, messages,
    emit: (type, isTrusted = true) => events[type]({ target: video, isTrusted }),
    tick: ms => t.mock.timers.tick(ms)
  }
}

test('startup and repeated waiting signals produce one report until playback resumes', t => {
  const { emit, tick, messages } = player(t)
  emit('play')
  tick(2000)
  emit('waiting')
  tick(1999)
  assert.deepEqual(messages, [])
  tick(1)
  emit('stalled')
  tick(4000)
  assert.deepEqual(messages, [{ type: 'buffering', start: 100, time: 4100 }])
  emit('playing')
  emit('waiting')
  tick(4000)
  assert.equal(messages.length, 2)
})

test('ignore synthetic events, short waits, seeks, pauses, progress and removed players', t => {
  const { video, emit, tick, messages } = player(t)
  emit('waiting', false)
  tick(4000)
  for (const type of ['pause', 'playing', 'seeking', 'ended', 'emptied', 'error', 'abort']) {
    emit('waiting')
    tick(3999)
    emit(type)
    tick(1)
  }
  emit('waiting')
  video.currentTime = 1
  tick(4000)
  video.readyState = 4
  tick(4000)
  video.readyState = 0
  emit('waiting')
  video.isConnected = false
  tick(4000)
  assert.deepEqual(messages, [])
})

test('a stuck seek gets help once after eight seconds and a new seek restarts the timer', t => {
  const {video, emit, tick, messages} = player(t)
  video.seeking = true
  video.currentTime = 1116.818
  video.readyState = 1
  emit('seeking')
  tick(7000)
  assert.deepEqual(messages, [])
  video.currentTime = 1096
  emit('seeking')
  tick(7999)
  assert.deepEqual(messages, [])
  tick(1)
  emit('timeupdate')
  tick(9000)
  assert.equal(messages.length,1)
  assert.equal(messages[0].time - messages[0].start,8000)
})
