// Playwright uses a separate Chrome profile. All YouTube and CDN URLs are intercepted.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import path from 'node:path'
const dir = path.resolve('extension')
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  executablePath: process.env.CHROMIUM,
  args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir],
  viewport: { width: 360, height: 600 },
})
const host = 'rr4---sn-example.googlevideo.com'
try {
  const worker =
    context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 10000 }))
  const panel = await context.newPage()
  await panel.goto(worker.url().replace('worker.mjs', 'popup.html?full'))
  const video = await context.newPage()
  const url = 'https://www.youtube.com/watch?v=XXXXXXXXXXX'
  await context.route('https://www.youtube.com/**', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: `
    <div id="movie_player"><video muted></video></div><script>
    if (!location.search.includes('t=0s')) {
      const ms=new MediaSource(), v=document.querySelector('video')
      ms.onsourceopen=()=>{
        ms.duration=851
        if (!location.search.includes('unknown')) fetch('https://${host}/videoplayback?id=redacted').catch(()=>{})
        v.play().catch(()=>{})
      }
      v.src=URL.createObjectURL(ms)
    }
    </script>`,
    }),
  )
  await context.route('https://' + host + '/**', (r) =>
    r.request().url().includes('redacted')
      ? undefined
      : r.fulfill({ body: 'ok', headers: { 'access-control-allow-origin': '*' } }),
  )
  await video.goto(url, { waitUntil: 'domcontentloaded' })
  const prompt = video.locator('body > div:not(#movie_player)')
  await prompt.waitFor({ timeout: 9000 })
  assert.ok((await prompt.boundingBox()).x >= 0)
  await video.keyboard.press('Tab')
  await video.keyboard.press('Enter')
  await video.waitForURL(/t=0s/, { timeout: 3500 })
  const rules = () => panel.evaluate(() => chrome.declarativeNetRequest.getSessionRules())
  const [active] = await rules()
  assert.equal(active.condition.tabIds.length, 1)
  assert.equal(active.action.type, 'block')
  const ask = (page, path) =>
    page.evaluate(
      async (u) =>
        fetch(u).then(
          (r) => r.status,
          () => 0,
        ),
      'https://' + host + path,
    )
  assert.equal(await ask(video, '/videoplayback?test=1'), 0)
  assert.equal(await ask(video, '/other'), 200)
  const other = await context.newPage()
  await other.goto(url + '&t=0s')
  assert.equal(await ask(other, '/videoplayback?test=1'), 200)
  await video.close()
  await panel.waitForFunction(async () => !(await chrome.declarativeNetRequest.getSessionRules()).length)
  await panel.getByRole('tab', { name: 'YouTube' }).click()
  await panel.locator('.row').first().click()
  await panel.getByText(/Не подтверждено/).waitFor({ timeout: 4000 })
  await panel.getByRole('button', { name: 'В историю' }).click()
  await panel.getByText('Новых эпизодов нет').waitFor({ timeout: 3000 })
  await panel.getByRole('button', { name: /История 1/ }).click()
  await panel.getByText(host).waitFor()
  // No usable host yet. A retry should still be available, with no network rule.
  await other.goto(url + '&unknown=1&t=1116s', { waitUntil: 'domcontentloaded' })
  await other.locator('body > div:not(#movie_player)').waitFor({ timeout: 9000 })
  assert.deepEqual(await rules(), [])
  const next = other.waitForEvent('domcontentloaded', { timeout: 5000 })
  await other.keyboard.press('Tab')
  await other.keyboard.press('Enter')
  await next
  assert.ok(other.url().includes('t=1116s'))
  assert.deepEqual(await rules(), [])
  const saved = await panel.evaluate(() => chrome.storage.local.get(null))
  assert.doesNotMatch(JSON.stringify(saved), /redacted|XXXX|videoplayback/)
  console.log('Retry, tab isolation, rollback and history OK')
} finally {
  await context.close()
}
