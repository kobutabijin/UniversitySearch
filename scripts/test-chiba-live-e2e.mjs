import { _electron as electron } from 'playwright'
import ExcelJS from 'exceljs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')
const expectedDepartments = ['数学・情報数理学科', '物理学科', '化学科', '生物学科', '地球科学科']

async function main() {
  const app = await electron.launch({
    args: [path.join(projectRoot, 'out/main/index.js')],
    cwd: projectRoot,
    env: { ...process.env, NODE_ENV: 'production' }
  })
  try {
    const window = await app.firstWindow()
    const panel = window.locator('section.panel', { hasText: '機能3' })
    await panel
      .locator('#dd-url-0')
      .fill('https://www.chiba-u.ac.jp/organisation/faculty/science.html')
    await panel.locator('button.primary').click()
    await panel.locator('.status').waitFor({ timeout: 180000 })
    const status = (await panel.locator('.status').textContent()) ?? ''
    if (!status.includes('保存しました:')) throw new Error(status)

    const outputPath = status.split('保存しました:')[1].trim()
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.readFile(outputPath)
    const names = []
    workbook.eachSheet((sheet) => {
      if (sheet.name === 'サマリー' || sheet.name === '取得ログ') return
      sheet.eachRow((row, rowNumber) => {
        if (rowNumber > 1) names.push(String(row.getCell(3).value ?? ''))
      })
    })
    for (const department of expectedDepartments) {
      if (!names.includes(department)) {
        throw new Error(`${department}が抽出結果にありません: ${names.join('、')}`)
      }
    }
    console.log(`OK: 千葉大学理学部の5学科を抽出しました: ${expectedDepartments.join('、')}`)
    console.log(`OUTPUT=${outputPath}`)
  } finally {
    await app.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
