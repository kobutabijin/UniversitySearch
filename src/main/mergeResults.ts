import fs from 'fs'
import path from 'path'
import ExcelJS from 'exceljs'
import { DepartmentDetailRow, LogRow, writeDepartmentDetailExcel } from './excelWriter'
import { categorizeDepartment } from './heuristicExtract'
import { buildOutputPath, getResultsDir } from './results'

const REQUIRED_HEADERS = ['大学名', '学部', '学科名']
const DETAIL_COLUMNS: Array<keyof DepartmentDetailRow> = [
  '大学名',
  '学部',
  '学科名',
  '研究内容',
  '身につく力',
  '進路',
  '人気度',
  '特徴',
  '場所',
  '勧め度',
  '勧め度の理由',
  '取得日時',
  '情報元URL'
]

export interface MergeResultsSummary {
  outputPath: string
  sourceFileCount: number
  inputRowCount: number
  outputRowCount: number
  duplicateCount: number
  skippedFileCount: number
}

function cellText(cell: ExcelJS.Cell): string {
  const value = cell.value
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') return value.text.trim()
    if ('result' in value && value.result !== undefined) return String(value.result).trim()
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('').trim()
    }
  }
  return String(value).trim()
}

function normalizeKeyPart(value: string): string {
  return value.normalize('NFKC').replace(/^[■●◆・\s]+/, '').replace(/\s+/g, '').toLowerCase()
}

function rowKey(row: DepartmentDetailRow): string {
  return [row.大学名, row.学部, row.学科名].map(normalizeKeyPart).join('|')
}

function informationScore(row: DepartmentDetailRow): number {
  const contentColumns: Array<keyof DepartmentDetailRow> = [
    '研究内容',
    '身につく力',
    '進路',
    '人気度',
    '特徴',
    '場所',
    '勧め度',
    '勧め度の理由',
    '情報元URL'
  ]
  return contentColumns.reduce((score, column) => {
    const length = row[column].trim().length
    return score + (length > 0 ? 100 : 0) + Math.min(length, 500)
  }, 0)
}

function readRowsFromSheet(sheet: ExcelJS.Worksheet): DepartmentDetailRow[] {
  const headerIndexes = new Map<string, number>()
  sheet.getRow(1).eachCell((cell, columnNumber) => {
    headerIndexes.set(cellText(cell), columnNumber)
  })
  if (!REQUIRED_HEADERS.every((header) => headerIndexes.has(header))) return []

  const rows: DepartmentDetailRow[] = []
  sheet.eachRow((excelRow, rowNumber) => {
    if (rowNumber === 1) return
    const result = Object.fromEntries(
      DETAIL_COLUMNS.map((column) => {
        const index = headerIndexes.get(column)
        return [column, index ? cellText(excelRow.getCell(index)) : '']
      })
    ) as unknown as DepartmentDetailRow
    if (result.大学名 && result.学部 && result.学科名) rows.push(result)
  })
  return rows
}

export async function mergeResultExcels(): Promise<MergeResultsSummary> {
  const resultsDir = getResultsDir()
  const fileNames = fs
    .readdirSync(resultsDir)
    .filter(
      (name) =>
        /\.xlsx$/i.test(name) &&
        !/^department_detail_merged_/i.test(name) &&
        !name.startsWith('~$')
    )
    .sort()

  if (fileNames.length === 0) {
    throw new Error('結果フォルダに統合できるExcelファイルがありません。')
  }

  const bestRows = new Map<string, DepartmentDetailRow>()
  let sourceFileCount = 0
  let inputRowCount = 0
  let skippedFileCount = 0

  for (const fileName of fileNames) {
    const workbook = new ExcelJS.Workbook()
    try {
      await workbook.xlsx.readFile(path.join(resultsDir, fileName))
    } catch {
      skippedFileCount++
      continue
    }
    const fileRows = workbook.worksheets.flatMap((sheet) =>
      sheet.name === 'サマリー' || sheet.name === '取得ログ' ? [] : readRowsFromSheet(sheet)
    )
    if (fileRows.length === 0) {
      skippedFileCount++
      continue
    }
    sourceFileCount++
    inputRowCount += fileRows.length
    for (const row of fileRows) {
      const key = rowKey(row)
      const existing = bestRows.get(key)
      if (!existing || informationScore(row) > informationScore(existing)) bestRows.set(key, row)
    }
  }

  if (sourceFileCount === 0 || bestRows.size === 0) {
    throw new Error('大学・学部・学科の列を持つ統合対象Excelが見つかりませんでした。')
  }

  const grouped = new Map<string, DepartmentDetailRow[]>()
  for (const row of bestRows.values()) {
    const category = categorizeDepartment(row.学科名)
    const categoryRows = grouped.get(category) ?? []
    categoryRows.push(row)
    grouped.set(category, categoryRows)
  }
  const categorizedRows = [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b, 'ja'))
    .map(([category, rows]) => ({
      category,
      rows: rows.sort((a, b) =>
        `${a.大学名}${a.学部}${a.学科名}`.localeCompare(`${b.大学名}${b.学部}${b.学科名}`, 'ja')
      )
    }))

  const outputPath = buildOutputPath('department_detail_merged', 'xlsx')
  const logs: LogRow[] = [
    {
      取得日時: new Date().toLocaleString('ja-JP'),
      URL: resultsDir,
      ステータス: '成功',
      詳細: `${sourceFileCount}ファイル・${inputRowCount}行を統合し、重複${inputRowCount - bestRows.size}行を除外しました。元ファイルは削除していません。`
    }
  ]
  await writeDepartmentDetailExcel(outputPath, categorizedRows, logs)

  return {
    outputPath,
    sourceFileCount,
    inputRowCount,
    outputRowCount: bestRows.size,
    duplicateCount: inputRowCount - bestRows.size,
    skippedFileCount
  }
}
