// 開発時の自動動作確認スクリプト。
// Electronアプリを実際に起動し、機能1（プロンプト作成・オフライン）が
// UI操作からファイル保存まで正しく動くこと、また機能3のクライアント側
// バリデーションとエラーハンドリングが正しく動くことをPlaywright経由で検証する。
import { _electron as electron } from 'playwright'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')
const resultsDir = path.join(projectRoot, '結果')

// 前回分の結果フォルダをクリーンにしておく
if (fs.existsSync(resultsDir)) {
  fs.rmSync(resultsDir, { recursive: true, force: true })
}

async function main() {
  const app = await electron.launch({
    args: [path.join(projectRoot, 'out/main/index.js')],
    cwd: projectRoot,
    env: { ...process.env, NODE_ENV: 'production' }
  })

  app.process().stdout.on('data', (d) => process.stdout.write(`[main stdout] ${d}`))
  app.process().stderr.on('data', (d) => process.stderr.write(`[main stderr] ${d}`))

  const window = await app.firstWindow()
  window.on('console', (msg) => console.log('[renderer console]', msg.type(), msg.text()))
  window.on('pageerror', (err) => console.log('[renderer pageerror]', err))
  await window.waitForLoadState('domcontentloaded')

  const title = await window.title()
  console.log('window title:', title)

  // 「結果」フォルダがまだ存在しないことを確認（起動直後は作成されないはず）
  console.log('results dir exists before action:', fs.existsSync(resultsDir))

  // 機能1: キーワードを入力してプレビュー生成
  await window.fill('#keyword-input', '関東 理系 情報工学 偏差値55前後')
  await window.click('text=プレビュー生成')
  await window.waitForFunction(() => {
    const el = document.querySelector('#keyword-prompt-output')
    return el && el.value && el.value.length > 0
  })
  const previewText = await window.inputValue('#keyword-prompt-output')
  console.log('--- generated prompt preview ---')
  console.log(previewText)

  if (!previewText.includes('関東') || !previewText.includes('55')) {
    throw new Error('生成されたプロンプトにキーワード解析結果が反映されていません')
  }

  // 「作成」ボタンでファイル保存
  await window.click('text=作成（結果フォルダに保存）')
  await window.waitForSelector('text=結果フォルダに保存しました', { timeout: 10000 })
  const statusText = await window.textContent('.status')
  console.log('status message:', statusText)

  if (!fs.existsSync(resultsDir)) {
    throw new Error('結果フォルダが作成されませんでした')
  }
  const files = fs.readdirSync(resultsDir)
  console.log('files in 結果 folder:', files)
  const promptFile = files.find((f) => f.startsWith('prompt_') && f.endsWith('.txt'))
  if (!promptFile) {
    throw new Error('プロンプトのtxtファイルが結果フォルダに見つかりません')
  }
  const savedContent = fs.readFileSync(path.join(resultsDir, promptFile), 'utf-8')
  if (savedContent !== previewText) {
    throw new Error('保存されたファイルの内容が画面表示と一致しません')
  }

  console.log('OK: 機能1（プロンプト作成・結果フォルダ保存）は正常に動作しました')

  // 機能3: URL未入力時のクライアント側バリデーション
  const deptPanel = window.locator('section.panel', { hasText: '機能3' })
  await deptPanel.locator('button.primary').click()
  await deptPanel.locator('text=URLを1件以上入力してください。').waitFor()
  console.log('OK: 機能3のURL未入力バリデーションは正常に動作しました')

  // 機能3: 「＋URLを追加」で入力欄が増えることを確認
  const initialCount = await deptPanel.locator('.url-list-row').count()
  await deptPanel.locator('button:has-text("＋ URLを追加")').click()
  await deptPanel.locator('button:has-text("＋ URLを追加")').click()
  const afterAddCount = await deptPanel.locator('.url-list-row').count()
  if (afterAddCount !== initialCount + 2) {
    throw new Error(
      `「＋URLを追加」で入力欄が増えていません（${initialCount} → ${afterAddCount}）`
    )
  }
  console.log(`OK: URL入力欄が追加ボタンで増えました（${initialCount} → ${afterAddCount}）`)

  // 削除ボタンで1件減ることを確認
  await deptPanel.locator('.url-remove-button').last().click()
  const afterRemoveCount = await deptPanel.locator('.url-list-row').count()
  if (afterRemoveCount !== afterAddCount - 1) {
    throw new Error('URL削除ボタンで入力欄が減っていません')
  }
  console.log('OK: URL削除ボタンで入力欄が減りました')

  // 機能3: URLを入力して実行 → サンドボックス環境ではネットワークが制限されているため
  // 失敗するはずだが、アプリがクラッシュせずエラーメッセージを表示できることを確認する
  await deptPanel.locator('#dd-url-0').fill('https://example.com/')
  await deptPanel.locator('button.primary').click()
  await deptPanel.locator('.status').waitFor({ timeout: 30000 })
  const deptStatus = await deptPanel.locator('.status').textContent()
  console.log('機能3 status message:', deptStatus)
  if (!deptStatus || !deptStatus.includes('エラー')) {
    throw new Error('機能3のエラーハンドリングが期待通りに動作していません')
  }
  console.log('OK: 機能3はアクセス失敗時にクラッシュせずエラーを表示しました')

  await app.close()
}

main().catch((err) => {
  console.error('SMOKE TEST FAILED:', err)
  process.exit(1)
})
