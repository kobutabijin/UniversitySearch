import { useEffect, useState } from 'react'

interface SavedPrompt {
  fileName: string
  savedAt: string
}

export function KeywordForm(): JSX.Element {
  const [keyword, setKeyword] = useState('')
  const [prompt, setPrompt] = useState('')
  const [status, setStatus] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [savedPrompts, setSavedPrompts] = useState<SavedPrompt[]>([])
  const [selectedSaved, setSelectedSaved] = useState('')

  async function refreshSavedPrompts(preferFileName?: string): Promise<void> {
    const list = await window.api.listSavedPrompts()
    setSavedPrompts(list)
    if (preferFileName && list.some((p) => p.fileName === preferFileName)) {
      setSelectedSaved(preferFileName)
    } else if (list.length > 0 && !list.some((p) => p.fileName === selectedSaved)) {
      setSelectedSaved(list[0].fileName)
    }
  }

  useEffect(() => {
    refreshSavedPrompts()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function handleGenerate(): Promise<void> {
    const generated = await window.api.generateKeywordPrompt(keyword)
    setPrompt(generated)
    setStatus(null)
  }

  async function handleCreate(): Promise<void> {
    setBusy(true)
    setStatus(null)
    try {
      const text = prompt || (await window.api.generateKeywordPrompt(keyword))
      if (!prompt) setPrompt(text)
      const filePath = await window.api.savePromptText(text)
      setStatus(`結果フォルダに保存しました: ${filePath}`)
      const savedFileName = filePath.split(/[\\/]/).pop()
      await refreshSavedPrompts(savedFileName)
    } catch (e) {
      setStatus(`エラー: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  async function handleCopy(): Promise<void> {
    const text = prompt || (await window.api.generateKeywordPrompt(keyword))
    if (!prompt) setPrompt(text)
    await window.api.copyToClipboard(text)
    setStatus('クリップボードにコピーしました。')
  }

  async function handleLoadSaved(): Promise<void> {
    if (!selectedSaved) {
      setStatus('呼び出すプロンプトを選択してください。')
      return
    }
    try {
      const text = await window.api.loadSavedPrompt(selectedSaved)
      setPrompt(text)
      setStatus(`保存済みプロンプトを呼び出しました: ${selectedSaved}`)
    } catch (e) {
      setStatus(`エラー: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  return (
    <section className="panel">
      <h2>機能1：キーワード入力（プロンプト作成のみ）</h2>
      <p className="hint">
        Webアクセスは行いません。生成したプロンプトは、別途AIチャットツールに貼り付けて手動で検索する際にお使いください。
      </p>
      <label className="field-label" htmlFor="keyword-input">
        キーワード
      </label>
      <input
        id="keyword-input"
        type="text"
        placeholder="例：関東 理系 情報工学 偏差値55前後"
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
      />
      <div className="button-row">
        <button type="button" onClick={handleGenerate} disabled={busy}>
          プレビュー生成
        </button>
      </div>

      <label className="field-label" htmlFor="saved-prompt-select">
        保存済みのプロンプトを呼び出す
      </label>
      <div className="button-row">
        <select
          id="saved-prompt-select"
          value={selectedSaved}
          onChange={(e) => setSelectedSaved(e.target.value)}
          disabled={savedPrompts.length === 0}
        >
          {savedPrompts.length === 0 ? (
            <option value="">保存済みのプロンプトはまだありません</option>
          ) : (
            savedPrompts.map((p) => (
              <option key={p.fileName} value={p.fileName}>
                {p.savedAt}（{p.fileName}）
              </option>
            ))
          )}
        </select>
        <button
          type="button"
          onClick={handleLoadSaved}
          disabled={busy || savedPrompts.length === 0}
        >
          呼出
        </button>
      </div>

      <label className="field-label" htmlFor="keyword-prompt-output">
        生成結果（編集可能）
      </label>
      <textarea
        id="keyword-prompt-output"
        rows={12}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        placeholder="「プレビュー生成」「作成」、または保存済みプロンプトの「呼出」を押すとここに表示されます"
      />
      <div className="button-row">
        <button type="button" className="primary" onClick={handleCreate} disabled={busy}>
          作成（結果フォルダに保存）
        </button>
        <button type="button" onClick={handleCopy} disabled={busy}>
          コピー
        </button>
      </div>
      {status && <p className="status">{status}</p>}
    </section>
  )
}
