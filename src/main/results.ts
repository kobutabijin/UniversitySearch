import { app } from 'electron'
import fs from 'fs'
import path from 'path'

/**
 * 「結果」フォルダの解決・自動作成ユーティリティ。
 *
 * 仕様（企画書 第1部 6.）：
 *   - アプリを格納するフォルダの直下に「結果」フォルダがなければ作成する。
 *   - パッケージ版（exe）では実行ファイルと同じフォルダを「アプリを格納するフォルダ」とみなす。
 *     Windowsのインストーラー版で書き込み権限のない場所（Program Files等）に配置された場合は、
 *     ユーザーのドキュメントフォルダ配下にフォールバックする。
 */

/**
 * 「アプリを格納するフォルダ」を決定する純粋ロジック（Electron本体に依存しないため単体テスト可能）。
 *
 * ポータブル版exe（NSIS portable）は起動時に一時フォルダへ自己解凍して実行されるため、
 * process.execPathは一時フォルダを指してしまう。electron-builderのportableビルドは
 * 実際にユーザーが起動したexeの場所をPORTABLE_EXECUTABLE_DIR環境変数として提供するため、
 * これを優先して使う（一時フォルダに保存されて起動終了時に消えてしまう事故を防ぐ）。
 */
export function resolveAppDir(params: {
  isPackaged: boolean
  execPath: string
  cwd: string
  portableExecutableDir?: string
}): string {
  if (!params.isPackaged) {
    // 開発時：プロジェクトルート
    return params.cwd
  }
  if (params.portableExecutableDir) {
    return params.portableExecutableDir
  }
  // インストーラー版など：実行ファイル（.exe）と同じフォルダ
  return path.dirname(params.execPath)
}

function candidateAppDir(): string {
  return resolveAppDir({
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    cwd: process.cwd(),
    portableExecutableDir: process.env.PORTABLE_EXECUTABLE_DIR
  })
}

function canWrite(dir: string): boolean {
  try {
    fs.accessSync(dir, fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

let cachedResultsDirPath: string | null = null

/** 「結果」フォルダのパスを求める（フォルダの作成は行わない） */
function resolveResultsDirPath(): string {
  if (cachedResultsDirPath) return cachedResultsDirPath
  const appDir = candidateAppDir()
  const baseDir = canWrite(appDir) ? appDir : path.join(app.getPath('documents'), 'UniSearchNavi')
  cachedResultsDirPath = path.join(baseDir, '結果')
  return cachedResultsDirPath
}

/** 「結果」フォルダのパスを求め、存在しなければ作成して返す */
export function getResultsDir(): string {
  const dir = resolveResultsDirPath()
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function timestamp(): string {
  const d = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  )
}

export type OutputKind =
  | 'prompt'
  | 'university_list'
  | 'department_detail'
  | 'department_detail_merged'

export function buildOutputPath(kind: OutputKind, ext: 'txt' | 'xlsx'): string {
  const dir = getResultsDir()
  const fileName = `${kind}_${timestamp()}.${ext}`
  return path.join(dir, fileName)
}

const PROMPT_FILE_PATTERN = /^prompt_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.txt$/

export interface SavedPromptInfo {
  fileName: string
  savedAt: string
}

/**
 * 「結果」フォルダに保存済みのプロンプト（機能1）を新しい順に一覧化する。
 * まだ何も保存されていない場合（フォルダ自体が存在しない場合を含む）は空配列を返す。
 * 一覧表示のためだけに「結果」フォルダを新規作成することはしない。
 */
export function listSavedPrompts(): SavedPromptInfo[] {
  const dir = resolveResultsDirPath()
  if (!fs.existsSync(dir)) return []

  const files = fs
    .readdirSync(dir)
    .filter((f) => PROMPT_FILE_PATTERN.test(f))
    .sort()
    .reverse() // ファイル名にタイムスタンプが入っているため、文字列の降順＝新しい順になる

  return files.map((fileName) => {
    const match = fileName.match(PROMPT_FILE_PATTERN)
    let savedAt = fileName
    if (match) {
      const [, y, mo, d, h, mi, s] = match
      savedAt = `${y}/${mo}/${d} ${h}:${mi}:${s}`
    }
    return { fileName, savedAt }
  })
}

/**
 * 保存済みプロンプトの内容を読み込む。
 * パストラバーサル対策として、ファイル名は「結果」フォルダ内の
 * prompt_YYYYMMDD_HHMMSS.txt という命名規則に一致するものだけを許可する。
 */
export function readSavedPrompt(fileName: string): string {
  const safeName = path.basename(fileName)
  if (!PROMPT_FILE_PATTERN.test(safeName)) {
    throw new Error('不正なファイル名です。')
  }
  const filePath = path.join(resolveResultsDirPath(), safeName)
  if (!fs.existsSync(filePath)) {
    throw new Error('指定されたプロンプトファイルが見つかりません。「結果」フォルダから移動または削除された可能性があります。')
  }
  return fs.readFileSync(filePath, { encoding: 'utf-8' })
}
