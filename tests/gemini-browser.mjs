import { chromium } from 'playwright'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'

// Give only the throwaway copy the same host access as an opted-in installation.
const root = await mkdtemp(path.join(os.tmpdir(), 'journal-gemini-'))
const dir = path.join(root, 'extension')
await cp('extension', dir, { recursive: true })
const manifest = path.join(dir, 'manifest.json')
const m = JSON.parse(await readFile(manifest, 'utf8'))
m.host_permissions.push(...m.optional_host_permissions)
delete m.optional_host_permissions
await writeFile(manifest, JSON.stringify(m))
const ctx = await chromium.launchPersistentContext(path.join(root, 'browser'), {
  channel: 'chromium',
  executablePath: process.env.CHROMIUM,
  args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir],
  viewport: { width: 456, height: 600 },
})
try {
  const w = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 10000 }))
  const popup = await ctx.newPage()
  const popupUrl = w.url().replace('worker.mjs', 'popup.html')
  const data = () => w.evaluate(() => chrome.storage.local.get(null))
  const events = async () => (await data()).events ?? []
  const site = await ctx.newPage()
  await ctx.route('https://**/*', (r) =>
    r.fulfill({
      contentType: 'text/html',
      headers: { 'access-control-allow-origin': '*' },
      status: r.request().url().includes('denied') ? 403 : 200,
      body: '<main>fixture</main>',
    }),
  )
  await site.goto('https://gemini.google.com/app/private-chat')
  await popup.goto(popupUrl)
  popup.setDefaultTimeout(4000)
  const openEvents = () => popup.getByRole('tab', { name: 'События' }).click()
  await openEvents()
  const toast = (message) =>
    site.evaluate((s) => {
      let e = document.createElement('mat-snack-bar-container')
      e.role = 'alert'
      e.textContent = s
      document.body.append(e)
      setTimeout(() => e.remove(), 100)
    }, message)
  await site.evaluate(() =>
    document.body.insertAdjacentHTML(
      'beforeend',
      '<user-query><span role="alert">Gemini is not available in your region PRIVATE</span></user-query><model-response><div role="status">Something went wrong (1060)</div></model-response>',
    ),
  )
  await site.evaluate(async () => {
    await fetch('/_/StreamGenerate?token=SECRET', { method: 'POST', body: 'PRIVATE' })
    await fetch('https://signaler-pa.clients6.google.com/channel?key=SECRET')
    await fetch('https://geminiweb-pa.clients6.google.com/test?key=SECRET')
  })
  assert.equal((await events()).length, 0)
  await toast('Gemini isn’t available in your country PRIVATE')
  await popup.getByText('Gemini · Ограничение по региону').click()
  const first = (await events())[0]
  assert.equal(first.label, 'geminiRegion')
  assert.equal(first.requests.length, 3)
  assert(first.requests.some((r) => r.code === 'HTTP 200' && r.generate))
  assert.equal((await events()).length, 1)
  await popup.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.report = text
        },
      },
    })
  })
  await popup.getByRole('button', { name: 'Отчёт', exact: true }).click()
  const text = await popup.evaluate(() => window.report)
  assert.match(text, /Генерация · HTTP 200/)
  assert.doesNotMatch(text, /PRIVATE|SECRET|private-chat|StreamGenerate|https:/)
  await popup.getByRole('button', { name: 'Пауза' }).click()
  await toast('Something went wrong (1060)')
  await popup.getByRole('button', { name: 'Продолжить' }).click()
  assert.deepEqual(await events(), [first])
  await site.reload()
  await site.evaluate(() =>
    fetch('/_/StreamGenerate?denied=SECRET', { method: 'POST' }).then((r) => r.status),
  )
  await popup.getByText('Gemini · Сбой запроса').waitFor()
  const second = (await events())[1]
  assert.deepEqual(
    second.requests.map((r) => r.code),
    ['HTTP 403'],
  )
  assert.doesNotMatch(JSON.stringify(await data()), /PRIVATE|SECRET|private-chat|StreamGenerate|https:/)
  if (process.env.JOURNAL_SHOTS) {
    for (const [name, width, height, colorScheme] of [
      ['normal', 1000, 700, 'light'],
      ['narrow', 360, 650, 'dark'],
      ['popup', 456, 600, 'dark'],
    ]) {
      await popup.setViewportSize({ width, height })
      await popup.emulateMedia({ colorScheme })
      await popup.goto(popupUrl + (name === 'popup' ? '' : '?full'))
      await openEvents()
      await popup.getByText('Gemini · Ограничение по региону').click()
      await popup.getByText('Gemini · Сбой запроса').click()
      assert(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await popup.screenshot({ path: 'node_modules/' + name + '.png', fullPage: true })
      await popup.getByRole('tab', { name: 'Обзор' }).click()
      await popup.screenshot({ path: 'node_modules/' + name + '-overview.png', fullPage: true })
    }
  }
  console.log('PASS Gemini notices, isolation, transport failures, privacy and report')
} finally {
  await ctx.close()
  await rm(root, { recursive: true, force: true })
}
