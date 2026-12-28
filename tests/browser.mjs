// Run after npm run build with Playwright Chromium installed.
import { chromium } from 'playwright'
import { mkdtemp, rm } from 'node:fs/promises'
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
  await page.getByText('Нет запросов за период').waitFor()
  assert.equal(await page.getByRole('button', { name: /Скачать|Пауза/ }).count(), 0)
  assert.equal(await page.getByRole('tab', { name: 'YouTube' }).count(), 0)
  const width = await page.locator('header').evaluate((el) => el.offsetWidth)
  await click('Настройки')
  await page.getByLabel('Название сети').fill('Дом')
  await click('Сохранить')
  await page.getByText(/Дом · Профиль/).waitFor()
  await click('Назад')
  const site = await context.newPage()
  await context.route('https://www.youtube.com/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<main>test</main>' }),
  )
  await context.route('https://rr1---sn-test.googlevideo.com/**', (r) =>
    r.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: 'test' }),
  )
  await site.goto('https://www.youtube.com/watch?private=value')
  await site.evaluate(() =>
    fetch('https://rr1---sn-test.googlevideo.com/videoplayback?id=secret').then((r) => r.status),
  )
  await page.locator('.row').first().waitFor()
  await page.locator('.row').first().click()
  await page.locator('.failure').getByText('rr1---sn-test.googlevideo.com').waitFor()
  await click('7 д')
  await page.getByText('HTTP 503').waitFor()
  assert.equal(await page.locator('.chart').count(), 1)
  assert.equal(await page.locator('.failure').count(), 1)
  assert.equal(await page.locator('.metrics strong').textContent(), '1')
  assert.equal(await page.locator('.metrics b').textContent(), '50%')
  const chart = page.getByRole('group', { name: 'Сбои по времени' })
  await chart.focus()
  await page.keyboard.press('ArrowLeft')
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight')
  assert.match(await page.locator('.tip').innerText(), /1 сб\./)
  await page.keyboard.press('Tab')
  const failures = page.locator('.siteDetails .failure')
  assert.equal(await failures.locator('b').textContent(), '1')
  assert.equal(await page.locator('header').evaluate((el) => el.offsetWidth), width)
  assert.equal(
    await page.getByText(/Видеосервер|Последние запросы|Только сбои|Проверить|В историю/).count(),
    0,
  )
  await site.evaluate(async () => {
    for (let i = 0; i < 3; i++)
      await fetch('https://rr1---sn-test.googlevideo.com/videoplayback?id=secret', { method: 'POST' })
  })
  await failures.first().getByText('3', { exact: true }).waitFor()
  assert.equal(await failures.count(), 2)
  assert.match(await failures.first().innerText(), /POST/)
  assert.match(await failures.last().innerText(), /GET/)
  assert.equal(await page.locator('.metrics strong').textContent(), '4')
  assert.equal(await page.getByRole('tab').count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Открыть в новой вкладке' }).count(), 0)
  await click('События')
  await page.getByText('За этот период событий нет').waitFor()
  await click('Назад к обзору')
  assert.equal(await page.getByRole('button', { name: '7 д' }).getAttribute('aria-pressed'), 'true')
  await click('События')
  await click('События')
  await page.locator('.metrics').waitFor()
  await click('Настройки')
  assert.equal(await page.getByRole('button', { name: /Из текста|Импорт журнала|Заменить архив/ }).count(), 0)
  assert.equal(await page.locator('textarea,input[accept*="txt"]').count(), 0)
  await worker.evaluate(() =>
    chrome.storage.local.set({
      archive: [
        { host: 'old.example', count: 1, codes: { ERR_TIMED_OUT: 1 }, days: 1, pages: 0, last: '10:00' },
      ],
    }),
  )
  await click('Архив')
  await page.getByText('old.example').waitFor()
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
  assert.equal(await page.getByPlaceholder('Поиск домена').count(), 0)
  assert.equal(await page.getByRole('button', { name: /Копировать|Отчёт/ }).count(), 0)
  assert.equal(await page.getByRole('tab', { name: 'Доступ' }).count(), 0)
  await click('Настройки')
  await click('Очистить журнал')
  await click('Удалить')
  await page.getByText('Нет запросов за период').waitFor()
  assert.deepEqual(errors, [])
  console.log('Chrome MV3 OK')
} finally {
  await context.close()
  await rm(root, { recursive: true })
}
