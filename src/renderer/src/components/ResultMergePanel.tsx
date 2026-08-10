import { useState } from 'react'

export function ResultMergePanel(): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)

  async function handleMerge(): Promise<void> {
    setBusy(true)
    setStatus(null)
    try {
      const result = await window.api.mergeResultExcels()
      const skipped =
        result.skippedFileCount > 0
          ? ` 列構成が異なる${result.skippedFileCount}ファイルは対象外にしました。`
          : ''
      setStatus(
        `${result.sourceFileCount}ファイル・${result.inputRowCount}行を統合し、重複${result.duplicateCount}行を除外して${result.outputRowCount}行にまとめました。${skipped} 保存先: ${result.outputPath}`
      )
    } catch (error) {
      setStatus(`エラー: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel">
      <h2>結果を統合</h2>
      <p className="hint">
        結果フォルダ内の学科詳細Excelを1つにまとめます。同じ大学・学部・学科のデータが
        複数ある場合は、入力項目と内容が最も充実している1件だけを残します。
        元のExcelファイルは削除されません。
      </p>
      <div className="button-row">
        <button type="button" className="primary" onClick={handleMerge} disabled={busy}>
          {busy ? '統合中…' : '結果フォルダのExcelを統合する'}
        </button>
      </div>
      {status && <p className="status">{status}</p>}
    </section>
  )
}
