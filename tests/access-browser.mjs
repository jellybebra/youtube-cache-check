import { chromium } from 'playwright'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'

// Give only the throwaway copy the same host access as an opted-in installation.
const root = await mkdtemp(path.join(os.tmpdir(), 'journal-access-'))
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
  const site = await ctx.newPage()
  const entries = async () => (await data()).access ?? []
  const cases = {
    'garden.example.org': [
      403,
      '<title>Attention Required! | Cloudflare</title><div id="cf-wrapper"><h1>Sorry, you have been blocked</h1><p>PRIVATE Ray ID</p></div>',
    ],
    'music.example.org': [200, '<h1>Sorry, you have been blocked</h1>'],
    'books.example.org': [451, '<h1>Unavailable for legal reasons</h1>'],
    'video.example.org': [200, '<main>Home</main>'],
    'news.example.org': [
      200,
      '<title>Access denied | Cloudflare</title><div id="cf-error-details"><span class="cf-error-code">1020</span><h1>Access denied</h1></div>',
    ],
    'ok.example.org': [
      200,
      '<h1>New story</h1><p>Sorry, you have been blocked</p><pre><h1>Access denied</h1></pre><blockquote><h2>Access denied</h2></blockquote><div contenteditable="true"><div role="alert">Access denied</div></div>',
    ],
    'outage.example.org': [503, '<h1>Service Unavailable</h1>'],
    'cdn.example.org': [403, 'denied'],
    'paused.example.org': [403, '<h1>Доступ запрещён</h1>'],
  }
  await ctx.route('https://**/*', (r) => {
    const [status, body] = cases[new URL(r.request().url()).hostname] ?? [200, 'ok']
    return r.fulfill({
      status,
      body,
      contentType: 'text/html',
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  await popup.goto(popupUrl)
  popup.setDefaultTimeout(5000)
  const open = () => popup.getByRole('tab', { name: 'Доступ', exact: true }).click()
  await open()
  await popup.getByText('За этот период отказов нет').waitFor()
  const goto = async (hostname) => {
    await site.goto('https://' + hostname + '/PRIVATE?token=SECRET')
    await site.waitForFunction(() => document.readyState === 'complete')
  }
  await goto('ok.example.org')
  await goto('outage.example.org')
  await goto('garden.example.org')
  await popup.getByText('garden.example.org', { exact: false }).waitFor()
  await goto('music.example.org')
  await popup.getByText('music.example.org', { exact: false }).waitFor()
  await goto('books.example.org')
  await goto('news.example.org')
  await popup.locator('summary').getByText('Cloudflare 1020', { exact: false }).waitFor()
  await goto('video.example.org')
  await site.evaluate(async () => {
    for (let i = 0; i < 3; i++) await fetch('https://cdn.example.org/api/path?token=SECRET')
    const alert = document.createElement('div')
    alert.setAttribute('role', 'alert')
    alert.textContent = 'Сервис недоступен в вашем регионе PRIVATE'
    document.body.append(alert)
    setTimeout(() => alert.remove(), 120)
  })
  await popup.locator('summary').getByText('Ограничение по региону', { exact: false }).waitFor()
  const rows = await entries()

  assert.equal(rows.length, 6)
  const blocked = rows.find((r) => r.site === 'garden.example.org')
  assert.equal(blocked.kind, 'cloudflare')
  assert.equal(blocked.status, 403)
  assert.equal(blocked.count, 1)
  assert.equal(rows.find((r) => r.site === 'music.example.org').status, 200)
  assert.equal(rows.find((r) => r.target === 'cdn.example.org').count, 3)
  assert(!rows.some((r) => r.site === 'ok.example.org' || r.site === 'outage.example.org'))
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|SECRET|Ray ID|https:/)
  await popup.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.report = text
        },
      },
    }),
  )
  await popup.getByRole('button', { name: 'Отчёт', exact: true }).click()
  const text = await popup.evaluate(() => window.report)
  assert.match(text, /cdn.example.org/)
  assert.match(text, /Cloudflare 1020/)
  assert.doesNotMatch(text, /PRIVATE|SECRET|Ray ID|https:/)
  await popup.locator('select').selectOption('request')
  assert.equal(await popup.locator('.accessGroup').count(), 1)
  await popup.locator('select').selectOption('page')
  assert.equal(await popup.locator('.accessGroup').count(), 5)
  if (process.env.JOURNAL_SHOTS) {
    for (const [name, width, height, colorScheme] of [
      ['normal', 1000, 700, 'light'],
      ['narrow', 360, 650, 'dark'],
      ['popup', 456, 600, 'dark'],
    ]) {
      await popup.setViewportSize({ width, height })
      await popup.emulateMedia({ colorScheme })
      await popup.goto(popupUrl + (name === 'popup' ? '' : '?full'))
      await open()
      await popup.getByText('video.example.org', { exact: false }).click()
      await popup.getByText('cdn.example.org', { exact: true }).waitFor()
      assert(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await popup.screenshot({ path: 'node_modules/' + name + '-access.png', fullPage: true })
      for (const [tab, id] of [
        ['Обзор', 'summary'],
        ['YouTube', 'youtube'],
        ['События', 'events'],
      ]) {
        await popup.getByRole('tab', { name: tab, exact: true }).click()
        await popup.screenshot({ path: 'node_modules/' + name + '-' + id + '.png', fullPage: true })
      }
    }
  }
  await popup.getByRole('button', { name: 'Пауза' }).click()
  await goto('paused.example.org')
  await popup.getByRole('button', { name: 'Продолжить' }).click()
  await site.evaluate(() => document.body.offsetWidth)
  await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'list' }))
  assert.deepEqual(await entries(), rows)
  await popup.getByRole('button', { name: 'Настройки' }).click()
  await popup.getByRole('button', { name: 'Очистить журнал', exact: true }).click()
  await popup.getByRole('button', { name: 'Удалить', exact: true }).click()
  await popup.getByRole('tab', { name: 'Обзор', selected: true }).waitFor()
  assert.deepEqual(await entries(), [])
  console.log('PASS access groups, Cloudflare, HTTP 200, API, privacy, filters, pause')
} finally {
  await ctx.close()
  await rm(root, { recursive: true, force: true })
}
