// Start the real Go binary on loopback. Simulate an outage and restart Chromium
// before delivery, using only a temporary profile, keys and extension copy.
import { chromium } from 'playwright'
import { randomBytes } from 'node:crypto'
import { mkdtemp, writeFile, cp, rm, readFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'

const root = await mkdtemp(join(tmpdir(), 'netlog-check-'))
const dir = join(root, 'extension')
const blocker = join(root, 'blocker')
const probe = createServer().listen(0, '127.0.0.1')
await once(probe, 'listening')
const addr = '127.0.0.1:' + probe.address().port
probe.close()
await once(probe, 'close')
const origin = 'http://' + addr
const token = () => randomBytes(32).toString('hex')
const env = {
  ...process.env,
  PC_TOKEN: token(),
  MAC_TOKEN: token(),
  READ_TOKEN: token(),
  NETLOG_ADDR: addr,
  NETLOG_DB: join(root, 'test.db'),
}
let browser, server, page, worker
const url = origin + '/api/netlog/v1/batches'
const auth = { Authorization: 'Bearer ' + env.READ_TOKEN }
async function start() {
  browser = await chromium.launchPersistentContext(join(root, 'profile'), {
    channel: 'chromium',
    executablePath: process.env.CHROMIUM,
    args: ['--disable-extensions-except=' + dir + ',' + blocker, '--load-extension=' + dir + ',' + blocker],
    viewport: { width: 456, height: 600 },
  })
  worker = browser.serviceWorkers()[0] || (await browser.waitForEvent('serviceworker', { timeout: 10000 }))
  page = await browser.newPage()
  page.setDefaultTimeout(7500)
  await page.goto(worker.url().replace('worker.mjs', 'popup.html'))
  await page.getByRole('button', { name: 'Настройки' }).click()
  await page.getByText(/Синхронизация · ПК/).waitFor()
}
async function fire() {
  await worker.evaluate(() => chrome.alarms.create('netlog', { when: Date.now() + 250, periodInMinutes: 5 }))
}
async function until(fn) {
  for (let n = 0; n < 100; n++) {
    if (await fn()) return
    await sleep(100)
  }
  throw Error('Condition timed out: ' + fn.toString())
}
async function screens(p, name) {
  if (!process.env.NETLOG_SCREEN) return
  if (p === page) {
    await p.screenshot({ path: join(process.env.NETLOG_SCREEN, name + 'Popup.png'), fullPage: true })
    await p.goto(worker.url().replace('worker.mjs', 'popup.html?full'))
    await p.getByRole('button', { name: 'Настройки' }).click()
  }
  for (const width of [840, 360]) {
    await p.setViewportSize({ width, height: 700 })
    await p.screenshot({ path: join(process.env.NETLOG_SCREEN, name + width + '.png'), fullPage: true })
  }
}
try {
  // A separate extension blocks an otherwise unremarkable endpoint.
  await mkdir(blocker)
  await writeFile(
    join(blocker, 'manifest.json'),
    JSON.stringify({
      name: 'Test blocker',
      version: '1.0',
      manifest_version: 3,
      permissions: ['declarativeNetRequest'],
      declarative_net_request: { rule_resources: [{ id: 'test', enabled: true, path: 'rules.json' }] },
    }),
  )
  await writeFile(
    join(blocker, 'rules.json'),
    JSON.stringify([
      {
        id: 1,
        action: { type: 'block' },
        condition: { urlFilter: '||blocked.example.org^', resourceTypes: ['xmlhttprequest'] },
      },
    ]),
  )
  await cp(resolve('extension'), dir, { recursive: true, filter: (f) => !f.endsWith('netlog.local.json') })
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json')))
  manifest.host_permissions.push(...manifest.optional_host_permissions)
  delete manifest.optional_host_permissions
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest))
  await writeFile(
    join(dir, 'netlog.local.json'),
    JSON.stringify({ origin, source: 'pc-cudy', token: env.PC_TOKEN }),
  )
  await start()
  await page.getByLabel('Название сети').fill('PRIVATE_NETWORK')
  await page.getByRole('button', { name: 'Сохранить' }).click()
  await page.locator('input[accept=".json"]').setInputFiles({
    name: 'shared-rules.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({ revision: 34, quic: ['PRIVATE_SITE'], passwall: { ai: ['PRIVATE_HOST'] } }),
    ),
  })
  await page.getByText(/Cudy 34/).waitFor()
  assert.equal(await worker.evaluate(async () => (await chrome.alarms.get('netlog')).periodInMinutes), 5)
  await browser.route('https://www.youtube.com/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<main>PRIVATE_PAGE</main>' }),
  )
  await browser.route('https://rr1.googlevideo.com/**', (r) =>
    r.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: 'PRIVATE_BODY' }),
  )
  const site = await browser.newPage()
  await site.goto('https://www.youtube.com/watch?v=PRIVATE_VIDEO')
  // These must stay out of both local stats and the durable queue, even after restart.
  await browser.route('https://play.google.com/**', (r) =>
    r.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: 'ignored' }),
  )
  await browser.route('https://telemetry.music.yandex.net/**', (r) =>
    r.fulfill({ status: 403, headers: { 'access-control-allow-origin': '*' }, body: 'ignored' }),
  )
  await browser.route(origin + '/local', (r) =>
    r.fulfill({ status: 403, contentType: 'text/html', body: '<h1>Access denied</h1>' }),
  )
  const local = await browser.newPage()
  assert.equal((await local.goto(origin + '/local')).status(), 403)
  await browser.route(origin + '/error', (r) => r.fulfill({ status: 503, body: 'ignored' }))
  assert.equal((await local.goto(origin + '/error')).status(), 503)
  const blocked = site.waitForEvent('requestfailed', {
    predicate: (r) => r.url() === 'https://blocked.example.org/api',
    timeout: 5000,
  })
  await site.evaluate(() => fetch('https://blocked.example.org/api').catch(() => null))
  assert.match((await blocked).failure().errorText, /ERR_BLOCKED_BY_CLIENT/)
  assert.deepEqual(
    await site.evaluate(async () => [
      (await fetch('https://play.google.com/log?format=json')).status,
      (await fetch('https://telemetry.music.yandex.net/event')).status,
    ]),
    [503, 403],
  )
  await site.evaluate(() =>
    fetch('https://rr1.googlevideo.com/videoplayback?id=PRIVATE_ID').then((r) => r.status),
  )
  await browser.route('https://www.youtube.com/disconnected', (r) => r.abort('internetdisconnected'))
  await site.evaluate(() => fetch('/disconnected').catch(() => null))
  await until(() =>
    worker.evaluate(async () =>
      (await chrome.storage.local.get('events')).events?.some((e) => e.label === 'ERR_INTERNET_DISCONNECTED'),
    ),
  )
  await fire()
  await until(() =>
    worker.evaluate(async () => (await chrome.storage.local.get('netlogFailed')).netlogFailed),
  )
  const ignored = /127\.0\.0\.1|play\.google\.com|telemetry\.music\.yandex\.net|blocked\.example\.org/
  assert.doesNotMatch(JSON.stringify(await worker.evaluate(() => chrome.storage.local.get(null))), ignored)
  await browser.close()
  server = spawn(process.env.NETLOG_EXE || resolve('server/netlog'), [], {
    env,
    stdio: 'inherit',
    windowsHide: true,
  })
  await once(server, 'spawn')
  await until(async () => (await fetch(url).catch(() => null))?.status === 401)
  await start()
  await page.getByText(/Пакеты в очереди/).waitFor()
  await screens(page, 'offline')
  await fire()
  const read = async () => (await fetch(url, { headers: auth })).json()
  await until(async () => (await read()).length === 2)
  await until(() => worker.evaluate(async () => !!(await chrome.storage.local.get('netlogLast')).netlogLast))
  const list = await read()
  const rows = list.flatMap((b) => b.rows)
  assert.deepEqual(
    rows.filter((r) => r.code === 'ERR_INTERNET_DISCONNECTED').map((r) => r.kind),
    ['event'],
  )
  assert.doesNotMatch(JSON.stringify(rows), ignored)
  assert.equal(
    rows.filter((r) => r.kind === 'network' && r.code === 'HTTP_503' && r.host === 'rr1.googlevideo.com')
      .length,
    1,
  )
  assert.ok(
    rows.some(
      (r) =>
        r.code === 'ok' &&
        r.service === 'youtube' &&
        !r.host &&
        r.network?.length === 16 &&
        r.variant?.length === 16,
    ),
  )
  assert.ok(rows.some((r) => r.kind === 'youtube' && r.code === 'server'))
  assert.doesNotMatch(JSON.stringify(list), /PRIVATE|videoplayback|cookie|https?:|Authorization/i)
  await page.reload()
  await page.getByRole('button', { name: 'Настройки' }).click()
  await page
    .locator('.settings')
    .getByText(/Отправлено/)
    .waitFor()
  await screens(page, 'online')
  const view = await browser.newPage()
  await view.setExtraHTTPHeaders(auth)
  await view.goto(origin + '/netlog')
  await view.locator('summary').last().click()
  await screens(view, 'dashboard')
  console.log('Sync passed: MV3 → offline → restart → SQLite → protected reader')
} finally {
  await browser?.close()
  if (server?.pid && server.exitCode === null) {
    server.kill()
    await once(server, 'exit')
  }
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
