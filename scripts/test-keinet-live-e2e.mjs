import { _electron as electron } from 'playwright'
import ExcelJS from 'exceljs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')

async function main() {
  const { ELECTRON_RUN_AS_NODE: _electronRunAsNode, ...electronEnv } = process.env
  const app = await electron.launch({
    args: [path.join(projectRoot, 'out/main/index.js')],
    cwd: projectRoot,
    env: { ...electronEnv, NODE_ENV: 'production' }
  })
  try {
    const window = await app.firstWindow()
    const panel = window.locator('section.panel', { hasText: '機能3' })
    await panel.getByText('サイトの検索条件を指定', { exact: true }).click()
    await panel.locator('#dd-site-url').fill('https://search.keinet.ne.jp/')

    const conditions = ['国立', '関東', '情報工学', '偏差値55前後']
    await panel.locator('#dd-frame-0').fill(conditions[0])
    for (let index = 1; index < conditions.length; index++) {
      await panel.getByText('＋ 条件を追加', { exact: true }).click()
      await panel.locator(`#dd-frame-${index}`).fill(conditions[index])
    }
    await panel.locator('button.primary').click()

    await panel.locator('.status').waitFor({ timeout: 600000 })
    const text = (await panel.textContent()) ?? ''
    const status = (await panel.locator('.status').textContent().catch(() => '')) ?? ''
    if (status?.includes('エラー:')) throw new Error(status)
    if (!text.includes('ブラウザ上で13/13件の条件をチェックしました')) {
      throw new Error(`全条件の選択を確認できませんでした: ${text}`)
    }
    if (!text.includes('検索結果ページから')) {
      throw new Error(`検索結果ページへの遷移を確認できませんでした: ${text}`)
    }
    if (!status.includes('保存しました:')) throw new Error(`Excelが保存されませんでした: ${status}`)

    const outputPath = status.split('保存しました:')[1].trim()
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.readFile(outputPath)
    const rows = []
    workbook.eachSheet((sheet) => {
      if (sheet.name === 'サマリー' || sheet.name === '取得ログ') return
      sheet.eachRow((row, rowNumber) => {
        if (rowNumber <= 1) return
        rows.push({
          大学名: String(row.getCell(1).value ?? ''),
          学部: String(row.getCell(2).value ?? ''),
          学科名: String(row.getCell(3).value ?? ''),
          研究内容: String(row.getCell(4).value ?? ''),
          身につく力: String(row.getCell(5).value ?? ''),
          進路: String(row.getCell(6).value ?? ''),
          人気度: String(row.getCell(7).value ?? ''),
          特徴: String(row.getCell(8).value ?? '')
        })
      })
    })
    if (rows.length === 0) throw new Error('Excelに学科行が1件もありません')
    if (rows.some((row) => !row.大学名 || !row.学部 || !row.学科名)) {
      throw new Error(`大学名・学部・学科名が空の行があります: ${JSON.stringify(rows.slice(0, 5))}`)
    }
    if (!rows.some((row) => row.研究内容 && row.特徴)) {
      throw new Error('研究内容・特徴が入った行がありません')
    }
    if (!rows.some((row) => row.進路)) throw new Error('進路情報が入った行がありません')
    if (!rows.some((row) => row.人気度)) throw new Error('偏差値・倍率情報が入った行がありません')
    console.log(
      'OK: Kei-Netで「国立・関東・情報工学・偏差値55前後」を実際のサイト条件へ変換し、検索結果へ遷移しました'
    )
    console.log(`OK: ${rows.length}件の学科をExcelへ出力し、研究内容・特徴・進路・人気度を確認しました`)
    console.log('SAMPLE=', JSON.stringify(rows.slice(0, 3), null, 2))
    console.log(`OUTPUT=${outputPath}`)
  } finally {
    await app.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
