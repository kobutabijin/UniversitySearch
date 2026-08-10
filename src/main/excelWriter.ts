import ExcelJS from 'exceljs'

function styleHeaderRow(row: ExcelJS.Row): void {
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF2F5597' }
    }
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
  })
}

export interface DepartmentDetailRow {
  大学名: string
  学部: string
  学科名: string
  研究内容: string
  身につく力: string
  進路: string
  人気度: string
  特徴: string
  場所: string
  勧め度: string
  勧め度の理由: string
  取得日時: string
  情報元URL: string
}

export interface LogRow {
  取得日時: string
  URL: string
  // 「警告」は、ページ自体の取得には成功したが本文がほとんど空だった場合
  // （例：検索結果ページ等、直前のブラウザ操作のセッション情報が必要なページに
  // URLを直接指定してアクセスした場合）に使う。取得の成否と、内容の充実度の
  // 問題を利用者が区別できるようにするための区分。
  ステータス: '成功' | '警告' | '失敗'
  詳細: string
}

async function addLogSheet(workbook: ExcelJS.Workbook, logs: LogRow[]): Promise<void> {
  const sheet = workbook.addWorksheet('取得ログ')
  sheet.columns = [
    { header: '取得日時', key: '取得日時', width: 20 },
    { header: 'URL', key: 'URL', width: 50 },
    { header: 'ステータス', key: 'ステータス', width: 10 },
    { header: '詳細', key: '詳細', width: 60 }
  ]
  styleHeaderRow(sheet.getRow(1))
  logs.forEach((log) => sheet.addRow(log))
  sheet.autoFilter = { from: 'A1', to: 'D1' }
}

// Excelのシート名は31文字以内、かつ : \ / ? * [ ] を含められないという制約があるため、
// カテゴリ名をそのままシート名にすると失敗する場合がある。ここで安全な名前に変換する。
function sanitizeSheetName(name: string, usedNames: Set<string>): string {
  let base = name.replace(/[:\\/?*[\]]/g, '・').trim()
  if (!base) base = 'カテゴリ'
  base = base.slice(0, 28) // 後で連番を付ける余地を残しておく
  let candidate = base
  let suffix = 2
  while (usedNames.has(candidate)) {
    candidate = `${base}(${suffix})`.slice(0, 31)
    suffix++
  }
  usedNames.add(candidate)
  return candidate
}

function addDepartmentDetailSheet(
  workbook: ExcelJS.Workbook,
  sheetName: string,
  rows: DepartmentDetailRow[]
): void {
  const sheet = workbook.addWorksheet(sheetName)
  sheet.columns = [
    { header: '大学名', key: '大学名', width: 22 },
    { header: '学部', key: '学部', width: 18 },
    { header: '学科名', key: '学科名', width: 18 },
    { header: '研究内容', key: '研究内容', width: 36 },
    { header: '身につく力', key: '身につく力', width: 28 },
    { header: '進路', key: '進路', width: 28 },
    { header: '人気度', key: '人気度', width: 14 },
    { header: '特徴', key: '特徴', width: 28 },
    { header: '場所', key: '場所', width: 22 },
    { header: '勧め度', key: '勧め度', width: 20 },
    { header: '勧め度の理由', key: '勧め度の理由', width: 44 },
    { header: '取得日時', key: '取得日時', width: 18 },
    { header: '情報元URL', key: '情報元URL', width: 40 }
  ]
  styleHeaderRow(sheet.getRow(1))

  rows.forEach((row) => {
    const excelRow = sheet.addRow(row)
    const urlCell = excelRow.getCell('情報元URL')
    if (row.情報元URL) {
      urlCell.value = { text: row.情報元URL, hyperlink: row.情報元URL }
      urlCell.font = { color: { argb: 'FF1155CC' }, underline: true }
    }
    excelRow.alignment = { wrapText: true, vertical: 'top' }
  })
  sheet.autoFilter = { from: 'A1', to: 'M1' }
}

/**
 * カテゴリ（類似学科の系統）ごとに1シートずつ表を作成する。
 * シートの並び順は「サマリー」→各カテゴリ→「取得ログ」。
 */
export async function writeDepartmentDetailExcel(
  filePath: string,
  categorizedRows: Array<{ category: string; rows: DepartmentDetailRow[] }>,
  logs: LogRow[]
): Promise<void> {
  const workbook = new ExcelJS.Workbook()

  const summarySheet = workbook.addWorksheet('サマリー')
  summarySheet.columns = [
    { header: 'カテゴリ', key: 'カテゴリ', width: 26 },
    { header: '学科数', key: '学科数', width: 10 }
  ]
  styleHeaderRow(summarySheet.getRow(1))
  categorizedRows.forEach(({ category, rows }) => {
    summarySheet.addRow({ カテゴリ: category, 学科数: rows.length })
  })
  summarySheet.addRow({})
  const totalRow = summarySheet.addRow({
    カテゴリ: '合計',
    学科数: categorizedRows.reduce((sum, c) => sum + c.rows.length, 0)
  })
  totalRow.font = { bold: true }

  const usedNames = new Set<string>(['サマリー', '取得ログ'])
  categorizedRows.forEach(({ category, rows }) => {
    const sheetName = sanitizeSheetName(category, usedNames)
    addDepartmentDetailSheet(workbook, sheetName, rows)
  })

  await addLogSheet(workbook, logs)
  await workbook.xlsx.writeFile(filePath)
}
