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
  app.process().stderr.on('data', (d) => process.stderr.write(`[main stderr] ${d}`))
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')

  console.log('typeof window.api:', await window.evaluate(() => typeof window.api))
  if (process.env.RESET_TEST_SETTINGS === '1') {
    await window.evaluate(() =>
      window.api.setSettings({ apiKey: '', model: 'claude-3-5-sonnet-latest' })
    )
    console.log('OK: テスト用設定を初期状態へ戻しました')
    await app.close()
    return
  }

  const result = await window.evaluate(async () => {
    try {
      const before = await window.api.getSettings()
      const after = await window.api.setSettings({ apiKey: 'sk-ant-test', model: 'test-model' })
      await window.api.setSettings(before)
      return { ok: true, before, after }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })
  console.log('IPC result:', JSON.stringify(result, null, 2))

  await app.close()
}

main().catch((e) => {
  console.error('FAILED', e)
  process.exit(1)
})
