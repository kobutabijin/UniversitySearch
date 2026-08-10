import { useState } from 'react'
import { KeywordForm } from './components/KeywordForm'
import { DepartmentDetailForm } from './components/DepartmentDetailForm'
import { SettingsModal } from './components/SettingsModal'
import { ResultMergePanel } from './components/ResultMergePanel'

function App(): JSX.Element {
  const [settingsOpen, setSettingsOpen] = useState(false)

  async function handleOpenResultsFolder(): Promise<void> {
    await window.api.openResultsFolder()
  }

  return (
    <div className="app">
      <header className="app-header">
        <h1>UniSearch Navi</h1>
        <div className="header-actions">
          <button type="button" onClick={() => setSettingsOpen(true)}>
            設定
          </button>
          <button type="button" onClick={handleOpenResultsFolder}>
            結果フォルダを開く
          </button>
        </div>
      </header>

      <main className="app-main">
        <KeywordForm />
        <DepartmentDetailForm />
        <ResultMergePanel />
      </main>

      <footer className="app-footer">
        結果ファイルはアプリと同じフォルダの「結果」フォルダに保存されます。機能3はAI
        APIを使わず、ページの構造（表・見出し）から自動抽出するため、精度には限界があります。「勧め度」は情報の充実度と志願倍率のみに基づく機械的な目安です。取得した情報は各大学の公式サイトで必ず最終確認してください。
      </footer>
      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}
    </div>
  )
}

export default App
