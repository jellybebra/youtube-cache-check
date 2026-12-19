// Run after npm run build with Playwright Chromium installed.
import { chromium } from 'playwright'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'

const root = await mkdtemp(path.join(os.tmpdir(), 'journal-browser-'))
const dir = path.resolve('extension')
const context = await chromium.launchPersistentContext(root, {
  channel: 'chromium',
  executablePath: process.env.CHROMIUM,
  args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir],
  viewport: { width: 456, height: 600 },
})
try {
  const worker =
    context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 10000 }))
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(5000)
  const url = worker.url().replace('worker.mjs', 'popup.html')
  await page.goto(url)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const tab = (name) => page.getByRole('tab', { name }).click()
  async function download() {
    const [file] = await Promise.all([page.waitForEvent('download'), click('Скачать .txt')])
    assert.match(file.suggestedFilename(), /^Network-Journal-[0-9TZ-]+\.txt$/)
    const text = await readFile(await file.path(), 'utf8')
    assert.ok(text.startsWith('\uFEFFЖурнал сети '))
    assert.doesNotMatch(text, /private|secret|videoplayback|https?:\/\//)
    return text
  }
  await page.getByText('Сбоев пока нет').waitFor()
  assert.match(await download(), /Сетевые сбои · 0 из 0/)
  const site = await context.newPage()
  await context.route('https://www.youtube.com/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<main>test</main>' }),
  )
  await context.route('https://rr1.googlevideo.com/**', (r) =>
    r.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: 'test' }),
  )
  await site.goto('https://www.youtube.com/watch?private=value')
  await site.evaluate(() =>
    fetch('https://rr1.googlevideo.com/videoplayback?id=secret').then((r) => r.status),
  )
  await page.locator('.row').first().waitFor()
  await page.locator('.row').first().click()
  await page.getByText('rr1.googlevideo.com').waitFor()
  await page.locator('select').selectOption({ label: 'Медиа' })
  await click('7 д')
  await page.locator('.row').first().click()
  await page.getByText('HTTP_503').waitFor()
  await tab('YouTube')
  await page.locator('.row').first().click()
  await page.getByText('HTTP 5xx · 1').waitFor()
  await tab('События')
  await page.getByText('За этот период событий нет').waitFor()
  await click('Пауза')
  await page.getByRole('button', { name: 'Продолжить' }).waitFor()
  const paused = await download()
  assert.match(paused, /Сбор на паузе/)
  assert.match(paused, /rr1.googlevideo.com · 1\/1 · HTTP_503/)
  await click('Продолжить')
  await click('Настройки')
  await page.locator('input[type=file]').setInputFiles({
    name: 'old.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(
      'example.com · 1 сб.\n1 дн. · 0 ошибок открытия страницы · 14.12.2026, 12:32:42 · ERR_TIMED_OUT ×1',
    ),
  })
  await page.getByText('example.com').waitFor()
  await click('Назад')
  await click('Очистить журнал')
  await click('Отмена')
  assert.doesNotMatch(
    JSON.stringify(await page.evaluate(() => chrome.storage.local.get(null))),
    /private|secret|videoplayback/,
  )
  await page.setViewportSize({ width: 320, height: 560 })
  await page.goto(url + '?full')
  await page.locator('.row').first().waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.getByPlaceholder('Поиск домена').fill('no-match.invalid')
  assert.match(await download(), /rr1.googlevideo.com/)
  await click('Настройки')
  await click('Очистить журнал')
  await click('Удалить')
  await page.getByText('Сбоев пока нет').waitFor()
  assert.match(await download(), /Сетевые сбои · 0 из 0/)
  assert.deepEqual(errors, [])
  console.log('Chrome MV3 OK')
} finally {
  await context.close()
  await rm(root, { recursive: true })
}
