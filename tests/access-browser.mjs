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
    'static.example.org': [200, 'ok'],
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
  const row = (host) => popup.locator('.row').filter({ hasText: host })
  await popup.getByText('Нет запросов за период').waitFor()
  assert.equal(await popup.getByRole('tab', { name: 'Доступ' }).count(), 0)
  const goto = async (hostname) => {
    await site.goto('https://' + hostname + '/PRIVATE?token=SECRET')
    await site.waitForFunction(() => document.readyState === 'complete')
  }
  await goto('ok.example.org')
  await popup.locator('.metrics span').filter({ hasText: 'из 1 запроса' }).waitFor()
  assert.equal(await popup.locator('.row').count(), 0)
  await goto('outage.example.org')
  await goto('garden.example.org')
  await popup.getByText('garden.example.org', { exact: false }).waitFor()
  await goto('music.example.org')
  await popup.getByText('music.example.org', { exact: false }).waitFor()
  await goto('books.example.org')
  await goto('news.example.org')
  await row('news.example.org').click()
  await popup.getByText('Cloudflare 1020').waitFor()
  assert.match(await row('news.example.org').innerText(), /100%/)
  await row('news.example.org').click()
  await goto('video.example.org')
  await site.evaluate(async () => {
    await fetch('https://static.example.org/path?token=SECRET')
    for (let i = 0; i < 3; i++) await fetch('https://cdn.example.org/api/path?token=SECRET')
    const alert = document.createElement('div')
    alert.setAttribute('role', 'alert')
    alert.textContent = 'Сервис недоступен в вашем регионе PRIVATE'
    document.body.append(alert)
    setTimeout(() => alert.remove(), 120)
  })
  await row('video.example.org').click()
  await popup.getByText('Ограничение по региону').waitFor()
  await popup.locator('.failure').first().getByText('cdn.example.org').waitFor()
  assert.equal(await popup.locator('.failure').first().locator('b').textContent(), '3')
  assert.match(await row('video.example.org').innerText(), /80%/)
  assert.equal(await popup.locator('.failure').count(), 2)
  assert.equal(await popup.locator('.failure').filter({ hasText: 'HTTP 403' }).count(), 1)
  assert.match(await row('garden.example.org').innerText(), /100%/)
  assert.match(await row('music.example.org').innerText(), /100%/)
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
  assert.equal(await popup.locator('.chart').count(), 1)
  assert.equal(await row('video.example.org').locator('b').textContent(), '4')
  assert.equal(await popup.locator('.metrics strong').textContent(), '9')
  assert.equal(await popup.locator('.metrics b').textContent(), '81,8%')
  assert.match(await popup.locator('.metrics span').innerText(), /из 11/)
  assert.equal(await row('ok.example.org').count(), 0)
  assert.doesNotMatch(JSON.stringify(await data()), /PRIVATE|SECRET|Ray ID|https:/)
  if (process.env.JOURNAL_SHOTS) {
    for (const [name, width, height, colorScheme] of [
      ['normal', 1000, 700, 'light'],
      ['narrow', 360, 650, 'dark'],
      ['popup', 456, 600, 'dark'],
    ]) {
      await popup.setViewportSize({ width, height })
      await popup.emulateMedia({ colorScheme })
      await popup.goto(popupUrl + (name === 'popup' ? '' : '?full'))
      await row('video.example.org').click()
      await popup.getByText('cdn.example.org', { exact: true }).first().waitFor()
      assert(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await popup.screenshot({ path: 'node_modules/' + name + '-access.png', fullPage: true })
      for (const [tab, id] of [
        ['События', 'events'],
        ['Назад к обзору', 'summary'],
      ]) {
        await popup.getByRole('button', { name: tab, exact: true }).click()
        await popup.screenshot({ path: 'node_modules/' + name + '-' + id + '.png', fullPage: true })
      }
    }
  }
  await popup.getByRole('button', { name: 'Настройки' }).click()
  await popup.getByRole('button', { name: 'Очистить журнал', exact: true }).click()
  await popup.getByRole('button', { name: 'Удалить', exact: true }).click()
  await popup.locator('.metrics').waitFor()
  assert.deepEqual(await entries(), [])
  console.log('PASS access groups, Cloudflare, HTTP 200, API, privacy, rates, clear')
} finally {
  await ctx.close()
  await rm(root, { recursive: true, force: true })
}
