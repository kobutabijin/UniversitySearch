import { _electron as electron } from 'playwright'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')

async function main() {
  const app = await electron.launch({
    args: [path.join(projectRoot, 'out/main/index.js')],
    cwd: projectRoot
  })
  const window = await app.firstWindow()
  window.on('console', (msg) => console.log('[renderer console]', msg.type(), msg.text()))
  window.on('pageerror', (err) => console.log('[renderer pageerror]', String(err)))
  await window.waitForLoadState('domcontentloaded')
  const originalSettings = await window.evaluate(() => window.api.getSettings())

  await window.click('text=設定')
  console.log('modal visible?', await window.isVisible('.modal'))
  await window.fill('#settings-api-key', 'sk-ant-test-dummy-key')
  await window.fill('#settings-model', 'claude-3-5-sonnet-latest')
  const modalHtmlBefore = await window.locator('.modal').innerHTML()
  console.log('--- modal html before click ---')
  console.log(modalHtmlBefore)

  await window.locator('.modal button.primary').click()
  await window.waitForTimeout(500)
  const modalHtmlAfter = await window.locator('.modal').innerHTML()
  console.log('--- modal html after click ---')
  console.log(modalHtmlAfter)
  await window.evaluate((settings) => window.api.setSettings(settings), originalSettings)

  await app.close()
}

main().catch((e) => {
  console.error('FAILED', e)
  process.exit(1)
})
