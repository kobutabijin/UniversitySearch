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
  const panel = window.locator('section.panel', { hasText: '機能3' })
  await panel.getByText('サイトの検索条件を指定', { exact: true }).click()
  await panel.locator('#dd-site-url').fill('https://search.keinet.ne.jp/')

  const conditions = [
    '国立',
    '医、歯、薬、医療技術、食物・栄養、生活科学',
    '関東、近畿'
  ]
  await panel.locator('#dd-frame-0').fill(conditions[0])
  for (let index = 1; index < conditions.length; index++) {
    await panel.getByText('＋ 条件を追加', { exact: true }).click()
    await panel.locator(`#dd-frame-${index}`).fill(conditions[index])
  }
  await panel.locator('button.primary').click()

  const status = panel.locator('.status')
  await status.waitFor({ timeout: 900000 })
  const statusText = (await status.textContent()) ?? ''
  const panelText = (await panel.textContent()) ?? ''
  if (statusText.includes('エラー:')) throw new Error(statusText)
  if (
    !panelText.includes('ブラウザ上で14/14件の条件をチェックしました') ||
    !panelText.includes('ブラウザ上で13/13件の条件をチェックしました')
  ) {
    throw new Error(`関東・近畿それぞれの全条件反映を確認できませんでした: ${panelText}`)
  }
  const outputPath = statusText.split('保存しました:')[1]?.trim()
  if (!outputPath) throw new Error(`Excel保存先を取得できませんでした: ${statusText}`)

  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(outputPath)
  const dataSheets = workbook.worksheets.filter(
    (sheet) => sheet.name !== 'サマリー' && sheet.name !== '取得ログ'
  )
  if (dataSheets.length !== 1 || !dataSheets[0].name.startsWith('指定分野')) {
    throw new Error(`指定分野が1シートに集約されていません: ${dataSheets.map((s) => s.name).join('、')}`)
  }

  const universities = []
  for (let rowNumber = 2; rowNumber <= dataSheets[0].rowCount; rowNumber++) {
    const value = dataSheets[0].getRow(rowNumber).getCell(1).value
    if (value) universities.push(String(value))
  }
  const uniqueUniversities = [...new Set(universities)]
  const hasKanto = uniqueUniversities.some((name) =>
    /東京|千葉|埼玉|筑波|茨城|群馬|宇都宮|横浜|お茶の水/.test(name)
  )
  const hasKinki = uniqueUniversities.some((name) =>
    /京都|大阪|神戸|滋賀|奈良|和歌山/.test(name)
  )
  if (!hasKanto || !hasKinki) {
    throw new Error(`関東・近畿の両地域が揃っていません: ${uniqueUniversities.join('、')}`)
  }

  const logSheet = workbook.getWorksheet('取得ログ')
  const logText = logSheet
    ? Array.from({ length: logSheet.rowCount }, (_, index) => logSheet.getRow(index + 1).values.join(' ')).join('\n')
    : ''
  if (/一致しなかった条件＝近畿/.test(logText)) {
    throw new Error('近畿が未反映として記録されています')
  }

  console.log(
    `OK: ${uniqueUniversities.length}大学・${universities.length}件を指定分野1シートへ集約し、関東・近畿の両方を確認しました`
  )
  console.log(`UNIVERSITIES=${uniqueUniversities.join('、')}`)
  console.log(`OUTPUT=${outputPath}`)
} finally {
  await app.close()
}
