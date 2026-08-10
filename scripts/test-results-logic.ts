import path from 'path'
import { resolveAppDir } from '../src/main/results'

function assertEqual(actual: unknown, expected: unknown, label: string): void {
  if (actual !== expected) {
    throw new Error(`${label}: 期待値=${JSON.stringify(expected)} 実際=${JSON.stringify(actual)}`)
  }
  console.log(`OK: ${label}`)
}

// ケース1: 開発時はプロジェクトルート（cwd）を使う
assertEqual(
  resolveAppDir({ isPackaged: false, execPath: '/tmp/whatever/electron', cwd: '/home/user/project' }),
  '/home/user/project',
  '開発時はcwdを使う'
)

// ケース2: パッケージ版・ポータブル実行 → PORTABLE_EXECUTABLE_DIRを最優先する
// （NSIS portableは一時フォルダに自己解凍するため、execPathをそのまま使うと
//   結果フォルダがアプリ終了時に消える一時フォルダに作られてしまう不具合を防ぐ）
assertEqual(
  resolveAppDir({
    isPackaged: true,
    execPath: 'C:\\Users\\taro\\AppData\\Local\\Temp\\2Xg8f\\UniSearchNavi.exe',
    cwd: 'C:\\Users\\taro\\AppData\\Local\\Temp\\2Xg8f',
    portableExecutableDir: 'D:\\Tools\\UniSearchNavi'
  }),
  'D:\\Tools\\UniSearchNavi',
  'ポータブル版はPORTABLE_EXECUTABLE_DIR（実際にexeがある場所）を使う'
)

// ケース3: パッケージ版・インストーラー版など、PORTABLE_EXECUTABLE_DIRがない場合は
// 実行ファイルと同じフォルダにフォールバックする
assertEqual(
  resolveAppDir({
    isPackaged: true,
    execPath: '/Applications/UniSearchNavi.app/Contents/MacOS/UniSearchNavi',
    cwd: '/'
  }),
  path.dirname('/Applications/UniSearchNavi.app/Contents/MacOS/UniSearchNavi'),
  'インストーラー版はexecPathと同じフォルダにフォールバックする'
)

console.log('OK: 結果フォルダ解決ロジック（resolveAppDir）はすべてのケースで正しく動作しました')
