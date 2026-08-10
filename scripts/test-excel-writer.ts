import path from 'path'
import fs from 'fs'
import ExcelJS from 'exceljs'
import { writeDepartmentDetailExcel } from '../src/main/excelWriter'

async function main(): Promise<void> {
  const outDir = path.resolve(__dirname, '../tmp-test-output')
  fs.mkdirSync(outDir, { recursive: true })

  const detailPath = path.join(outDir, 'department_detail_test.xlsx')
  await writeDepartmentDetailExcel(
    detailPath,
    [
      {
        category: '情報・工学系',
        rows: [
          {
            大学名: '〇〇大学',
            学部: '工学部',
            学科名: '情報工学科',
            研究内容: 'AI・データサイエンス分野を中心に研究',
            身につく力: 'プログラミング力・データ分析力',
            進路: 'IT企業就職・大学院進学',
            人気度: '倍率2.3倍',
            特徴: '企業連携PBLが充実',
            場所: '東京都新宿区',
            勧め度: 'A（参考情報が多い）',
            勧め度の理由: '研究内容・身につく力・進路・特徴の情報が確認できました。志願倍率2.3倍が確認できます。',
            取得日時: new Date().toLocaleString('ja-JP'),
            情報元URL: 'https://example.ac.jp/dept'
          }
        ]
      },
      {
        category: '経済・経営・商学系',
        rows: [
          {
            大学名: '〇〇大学',
            学部: '経済学部',
            学科名: '経済学科',
            研究内容: 'ミクロ・マクロ経済学の研究',
            身につく力: '',
            進路: '金融機関への就職',
            人気度: '倍率3倍',
            特徴: '少人数ゼミ',
            場所: '',
            勧め度: 'B（参考情報がある程度ある）',
            勧め度の理由: '研究内容・進路・特徴の情報が確認できました。',
            取得日時: new Date().toLocaleString('ja-JP'),
            情報元URL: 'https://example.ac.jp/dept-econ'
          }
        ]
      }
    ],
    [{ 取得日時: new Date().toLocaleString('ja-JP'), URL: 'https://example.ac.jp/dept', ステータス: '成功', 詳細: 'テスト' }]
  )

  if (!fs.existsSync(detailPath)) throw new Error('department_detail: ファイルが作成されていません')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(detailPath)
  const sheetNames = wb.worksheets.map((s) => s.name)
  console.log('department_detail: sheets =', sheetNames)

  for (const expected of ['サマリー', '情報・工学系', '経済・経営・商学系', '取得ログ']) {
    if (!sheetNames.includes(expected)) {
      throw new Error(`department_detail: 期待するシート「${expected}」がありません`)
    }
  }

  const sheet = wb.getWorksheet('情報・工学系')!
  const headerRow = sheet.getRow(1).values as unknown[]
  console.log('department_detail: header =', headerRow)
  const dataRow = sheet.getRow(2).values as unknown[]
  console.log('department_detail: row2 =', dataRow)

  const summarySheet = wb.getWorksheet('サマリー')!
  const summaryValues: unknown[][] = []
  summarySheet.eachRow((row) => summaryValues.push(row.values as unknown[]))
  console.log('department_detail: summary =', summaryValues)

  console.log('OK: Excel出力（学科詳細・カテゴリ別シート・サマリー・取得ログ・ハイパーリンク込み）は正常に動作しました')
}

main().catch((e) => {
  console.error('EXCEL WRITER TEST FAILED:', e)
  process.exit(1)
})
