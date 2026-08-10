import { useEffect, useState } from 'react'

export function SettingsModal({ onClose }: { onClose: () => void }): JSX.Element {
  const [apiKey, setApiKey] = useState('')
  const [model, setModel] = useState('')
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    window.api.getSettings().then((s) => {
      setApiKey(s.apiKey)
      setModel(s.model)
    })
  }, [])

  async function handleSave(): Promise<void> {
    await window.api.setSettings({ apiKey, model })
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>設定</h2>
        <p className="hint">
          AI（Claude）を利用する抽出機能向けの設定です。APIキーはこのPC内に保存され、
          AI抽出を実行した場合にのみAnthropic APIへの認証に使用されます。
          現在の機能3（ページ構造からの自動抽出）にはAPIキーは不要です。
        </p>
        <label className="field-label" htmlFor="settings-api-key">
          Claude APIキー
        </label>
        <input
          id="settings-api-key"
          type="password"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder="sk-ant-..."
        />
        <label className="field-label" htmlFor="settings-model">
          モデル名
        </label>
        <input
          id="settings-model"
          type="text"
          value={model}
          onChange={(e) => setModel(e.target.value)}
        />
        <div className="button-row">
          <button type="button" className="primary" onClick={handleSave}>
            保存
          </button>
          <button type="button" onClick={onClose}>
            閉じる
          </button>
        </div>
        {saved && <p className="status">保存しました。</p>}
      </div>
    </div>
  )
}
