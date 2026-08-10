import { useEffect, useState } from 'react'

type Mode = 'url' | 'condition'

export function DepartmentDetailForm(): JSX.Element {
  const [mode, setMode] = useState<Mode>('url')

  // --- URL直接指定モード ---
  const [urls, setUrls] = useState<string[]>([''])

  // --- 条件検索モード ---
  const [siteUrl, setSiteUrl] = useState('')
  // 各枠は「改行またはカンマ区切りの条件文言」を1つの文字列として保持し、
  // 送信時に配列へ分割する（URLリストの行入力と同じ操作感にするため）。
  const [frames, setFrames] = useState<string[]>([''])

  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<string[]>([])
  const [status, setStatus] = useState<string | null>(null)

  useEffect(() => {
    const unsubscribe = window.api.onDepartmentDetailProgress((message) => {
      setProgress((prev) => [...prev, message])
    })
    return unsubscribe
  }, [])

  function handleUrlChange(index: number, value: string): void {
    setUrls((prev) => prev.map((u, i) => (i === index ? value : u)))
  }

  function handleAddUrl(): void {
    setUrls((prev) => [...prev, ''])
  }

  function handleRemoveUrl(index: number): void {
    setUrls((prev) => {
      if (prev.length <= 1) return ['']
      return prev.filter((_, i) => i !== index)
    })
  }

  function handleFrameChange(index: number, value: string): void {
    setFrames((prev) => prev.map((f, i) => (i === index ? value : f)))
  }

  function handleAddFrame(): void {
    setFrames((prev) => [...prev, ''])
  }

  function handleRemoveFrame(index: number): void {
    setFrames((prev) => {
      if (prev.length <= 1) return ['']
      return prev.filter((_, i) => i !== index)
    })
  }

  function splitFrameText(text: string): string[] {
    return text
      .split(/[\n、,]/)
      .map((v) => v.trim())
      .filter((v) => v.length > 0)
  }

  async function handleCreate(): Promise<void> {
    setBusy(true)
    setStatus(null)
    setProgress([])
    try {
      let filePath: string
      if (mode === 'url') {
        const targetUrls = urls.map((u) => u.trim()).filter((u) => u.length > 0)
        if (targetUrls.length === 0) {
          setStatus('URLを1件以上入力してください。')
          setBusy(false)
          return
        }
        filePath = await window.api.runDepartmentDetailCollection({ urls: targetUrls })
      } else {
        const trimmedSiteUrl = siteUrl.trim()
        if (!trimmedSiteUrl) {
          setStatus('検索対象のサイトURLを入力してください。')
          setBusy(false)
          return
        }
        const targetFrames = frames.map(splitFrameText).filter((f) => f.length > 0)
        if (targetFrames.length === 0) {
          setStatus('検索条件を1件以上入力してください。')
          setBusy(false)
          return
        }
        filePath = await window.api.runDepartmentDetailByConditionCollection({
          siteUrl: trimmedSiteUrl,
          frames: targetFrames
        })
      }
      setStatus(`結果フォルダに保存しました: ${filePath}`)
    } catch (e) {
      setStatus(`エラー: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel">
      <h2>機能3：大学個別URL（複数サイト対応・自動収集・Excel化）</h2>
      <p className="hint">
        指定したURL（複数可）にアプリが自動でアクセスし、関連する学部・学科ページも
        自動で巡回したうえで、学科ごとの内容を簡潔にまとめます。類似する学科は
        カテゴリごとに分類し、カテゴリ別にExcelの表（シート）を分けて結果フォルダへ
        保存します。研究内容・身につく力・進路・人気度・特徴・場所に加えて、
        機械的な目安としての「勧め度」とその理由も出力します。AI
        APIキーは不要です（見出しと本文の構造から自動抽出します）。抽出結果は取得ログとあわせて必ず公式サイトでご確認ください。
      </p>

      <div className="mode-toggle">
        <label>
          <input
            type="radio"
            name="dd-mode"
            checked={mode === 'url'}
            onChange={() => setMode('url')}
            disabled={busy}
          />
          URLを直接指定
        </label>
        <label>
          <input
            type="radio"
            name="dd-mode"
            checked={mode === 'condition'}
            onChange={() => setMode('condition')}
            disabled={busy}
          />
          サイトの検索条件を指定
        </label>
      </div>

      {mode === 'url' ? (
        <>
          <label className="field-label">大学個別サイトのURL（複数指定可・上限なし）</label>
          <div className="url-list">
            {urls.map((url, index) => (
              <div className="url-list-row" key={index}>
                <input
                  id={`dd-url-${index}`}
                  type="text"
                  placeholder="https://university-a.ac.jp/faculty/"
                  value={url}
                  onChange={(e) => handleUrlChange(index, e.target.value)}
                />
                <button
                  type="button"
                  className="url-remove-button"
                  onClick={() => handleRemoveUrl(index)}
                  aria-label="このURLを削除"
                  title="このURLを削除"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <div className="button-row">
            <button type="button" onClick={handleAddUrl} disabled={busy}>
              ＋ URLを追加
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="hint">
            大学検索サイトのトップページ等のURLを指定すると、アプリがそのサイトの検索フォームを
            見つけて、以下の「条件枠」の内容を実際にチェックボックス等へ入力・送信します。
            検索結果ページに含まれる大学・学部等へのリンクをそれぞれ巡回して学科詳細をまとめます。
            条件文言は、対象サイトの選択肢の表記（例：「国立」「医」など）に合わせて入力してください。
            Kei-Netでは「関東」「首都圏」「国公立」「理系」「情報工学」「情報系」「偏差値55前後」
            のような表現も、サイト上の複数選択肢や偏差値帯へ自動変換します。
            一致しなかった条件は取得ログに明記されます。
          </p>
          <label className="field-label">検索対象サイトのURL</label>
          <input
            id="dd-site-url"
            type="text"
            placeholder="https://search.keinet.ne.jp/"
            value={siteUrl}
            onChange={(e) => setSiteUrl(e.target.value)}
          />

          <label className="field-label">検索条件の枠（条件追加ボタンで増やせます・上限なし）</label>
          <div className="url-list">
            {frames.map((frame, index) => (
              <div className="url-list-row" key={index}>
                <textarea
                  id={`dd-frame-${index}`}
                  className="condition-frame-textarea"
                  placeholder={
                    index === 0
                      ? '例：国立、公立、私立、大学校（カンマまたは改行区切りで複数入力できます）'
                      : '例：医、歯、薬、看護、医療技術、保健・福祉・他'
                  }
                  value={frame}
                  onChange={(e) => handleFrameChange(index, e.target.value)}
                  rows={2}
                />
                <button
                  type="button"
                  className="url-remove-button"
                  onClick={() => handleRemoveFrame(index)}
                  aria-label="この条件枠を削除"
                  title="この条件枠を削除"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <div className="button-row">
            <button type="button" onClick={handleAddFrame} disabled={busy}>
              ＋ 条件を追加
            </button>
          </div>
        </>
      )}

      <div className="button-row">
        <button type="button" className="primary" onClick={handleCreate} disabled={busy}>
          {busy ? '作成中…' : '作成（サイトへアクセスしてExcelを結果フォルダへ保存）'}
        </button>
      </div>
      {progress.length > 0 && (
        <ul className="progress-log">
          {progress.map((line, idx) => (
            <li key={idx}>{line}</li>
          ))}
        </ul>
      )}
      {status && <p className="status">{status}</p>}
    </section>
  )
}
