import { _electron as electron } from 'playwright'
import ExcelJS from 'exceljs'
import path from 'path'
import { fileURLToPath } from 'url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { ELECTRON_RUN_AS_NODE: _electronRunAsNode, ...electronEnv } = process.env
const app = await electron.launch({
  args: [path.join(projectRoot, 'out/main/index.js')],
  cwd: projectRoot,
  env: { ...electronEnv, NODE_ENV: 'production' }
})

try {
  const window = await app.firstWindow()
  const panel = window.locator('section.panel', { hasText: '結果を統合' })
  await panel.getByRole('button', { name: '結果フォルダのExcelを統合する' }).click()
  const status = panel.locator('.status')
  await status.waitFor({ timeout: 120000 })
  const message = (await status.textContent()) ?? ''
  if (message.startsWith('エラー:')) throw new Error(message)

  const outputPath = message.split('保存先: ')[1]?.trim()
  if (!outputPath) throw new Error(`保存先を取得できませんでした: ${message}`)
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(outputPath)

  const keys = new Set()
  let rowCount = 0
  for (const sheet of workbook.worksheets) {
    if (sheet.name === 'サマリー' || sheet.name === '取得ログ') continue
    const headers = new Map()
    sheet.getRow(1).eachCell((cell, index) => headers.set(String(cell.value), index))
    for (let index = 2; index <= sheet.rowCount; index++) {
      const row = sheet.getRow(index)
      const university = String(row.getCell(headers.get('大学名')).value ?? '').trim()
      const faculty = String(row.getCell(headers.get('学部')).value ?? '').trim()
      const department = String(row.getCell(headers.get('学科名')).value ?? '').trim()
      if (!university || !faculty || !department) throw new Error(`${sheet.name}!${index} に主要列の空欄があります`)
      const key = `${university.normalize('NFKC').replace(/\s+/g, '')}|${faculty.normalize('NFKC').replace(/\s+/g, '')}|${department.normalize('NFKC').replace(/^[■●◆・\s]+/, '').replace(/\s+/g, '')}`.toLowerCase()
      if (keys.has(key)) throw new Error(`重複行が残っています: ${key}`)
      keys.add(key)
      rowCount++
    }
  }
  if (rowCount === 0) throw new Error('統合結果が空です')
  console.log(`OK: UIからExcelを統合し、${rowCount}件すべてで主要列と重複排除を確認しました`)
  console.log(`OUTPUT=${outputPath}`)
} finally {
  await app.close()
}
