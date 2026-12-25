// Exercise the real isolated content script, including trusted timeupdate events.
// The synthetic video element plays locally generated silent PCM. No network is used.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import path from 'node:path'

const dir = path.resolve('extension')
const context = await chromium.launchPersistentContext('', {
  headless: true,
  channel: 'chromium',
  executablePath: process.env.CHROMIUM,
  args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir, '--mute-audio'],
  viewport: { width: 360, height: 600 },
})
try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  const url = 'https://www.youtube.com/watch?v=XXXXXXXXXXX&list=fixture&start=2'
  await context.route('https://www.youtube.com/**', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<body style="background:#222"><div id="movie_player"><video muted></video></div></body>',
    }),
  )
  const panel = await context.newPage()
  await panel.goto(worker.url().replace('worker.mjs', 'popup.html'))
  const settings = async (prefs) => {
    for (const [name, value] of Object.entries(prefs)) {
      const type = name === 'paused' ? 'pause' : name
      const result = await panel.evaluate((cmd) => chrome.runtime.sendMessage(cmd), { type, value })
      assert.equal(result[name], value)
    }
  }
  const rules = () => worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules())
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  const prompt = page.locator('body > div:not(#movie_player)')
  async function start() {
    await page.goto(url)
    await page.evaluate(async () => {
      const v = document.querySelector('video')
      const bytes = 8000 * 80
      const wav = new Uint8Array(44 + bytes).fill(128, 44)
      const header = new DataView(wav.buffer)
      const encoder = new TextEncoder()
      wav.set(encoder.encode('RIFF'))
      wav.set(encoder.encode('WAVEfmt '), 8)
      wav.set(encoder.encode('data'), 36)
      for (const [offset, value] of [
        [4, bytes + 36],
        [16, 16],
        [24, 8000],
        [28, 8000],
        [40, bytes],
      ])
        header.setUint32(offset, value, true)
      for (const [offset, value] of [
        [20, 1],
        [22, 1],
        [32, 1],
        [34, 8],
      ])
        header.setUint16(offset, value, true)
      v.src = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }))
      await v.play()
      v.currentTime = 67
    })
    await page.waitForFunction(() => document.querySelector('video').currentTime >= 67.55)
  }
  async function fail() {
    await page.evaluate(() => {
      const player = document.querySelector('#movie_player')
      player.innerHTML =
        '<div class="ytp-error-content-wrap" style="color:white">Ошибка воспроизведения</div>'
    })
  }
  async function absent() {
    await page.waitForTimeout(1250)
    assert.equal(await prompt.count(), 0)
  }
  await start()
  await fail()
  await prompt.waitFor()
  assert.ok((await prompt.boundingBox()).x >= 0)
  if (process.env.JOURNAL_SHOTS) {
    await page.screenshot({ path: path.join(process.env.JOURNAL_SHOTS, 'compact.png') })
    await page.setViewportSize({ width: 1100, height: 700 })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(process.env.JOURNAL_SHOTS, 'wide.png') })
  }
  assert.deepEqual(await rules(), [])
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await page.waitForURL(/t=6[78]s/)
  const after = new URL(page.url())
  assert.equal(after.searchParams.get('list'), 'fixture')
  assert.equal(after.searchParams.has('start'), false)
  assert.deepEqual(await rules(), [])
  await start()
  await fail()
  await prompt.waitFor()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await absent()
  await start()
  await page.evaluate(() => history.replaceState({}, '', '/watch?v=YYYYYYYYYYY'))
  await fail()
  await absent()
  await start()
  await fail()
  await prompt.waitFor()
  await settings({ assist: false })
  await absent()
  await settings({ assist: true })
  await absent()
  for (const pref of [{ assist: false }, { assist: true, paused: true }]) {
    await settings(pref)
    await start()
    await fail()
    await absent()
  }
  await settings({ paused: false })
  await absent()
  if (process.env.JOURNAL_SHOTS) {
    await panel.setViewportSize({ width: 456, height: 700 })
    await panel.getByRole('button', { name: 'Настройки' }).click()
    await panel.getByText('Помощь при зависании YouTube').waitFor()
    await panel.screenshot({ path: path.join(process.env.JOURNAL_SHOTS, 'prefs.png'), fullPage: true })
  }
  const saved = await worker.evaluate(async () => [
    await chrome.storage.local.get(null),
    await chrome.storage.session.get(null),
  ])
  assert.doesNotMatch(JSON.stringify(saved), /XXXX|YYYY|videoplayback|position/)
  console.log('Player error, resume time, dismissal, settings, navigation and privacy OK')
} finally {
  await context.close()
}
