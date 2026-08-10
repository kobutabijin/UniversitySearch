import { getSettings } from './settingsStore'

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages'
const ANTHROPIC_VERSION = '2023-06-01'

export class LlmError extends Error {}

function stripCodeFence(text: string): string {
  const trimmed = text.trim()
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/)
  return fenceMatch ? fenceMatch[1] : trimmed
}

/**
 * 取得済みのページ本文テキストを渡し、指定した抽出方針プロンプトに基づいて
 * 構造化JSON（配列）を返すよう、利用者自身のAPIキーでClaude APIを呼び出す。
 */
export async function extractStructuredData<T>(params: {
  instructionPrompt: string
  pageText: string
  sourceUrl: string
  jsonSchemaHint: string
}): Promise<T[]> {
  const { apiKey, model } = getSettings()
  if (!apiKey) {
    throw new LlmError(
      'AI APIキーが設定されていません。「設定」画面からご自身のAPIキーを登録してください。'
    )
  }

  const systemPrompt = [
    'あなたは大学リサーチの情報抽出アシスタントです。',
    '与えられたWebページ本文から、指示された項目を可能な範囲で抽出し、',
    '必ず有効なJSON配列のみを出力してください（説明文・前置き・コードフェンスは不要です）。',
    '該当する情報が見つからない項目は空文字列にしてください。推測で情報を作り出さないでください。',
    `期待するJSON配列の各要素のキー: ${params.jsonSchemaHint}`
  ].join('\n')

  const userPrompt = [
    params.instructionPrompt,
    '',
    `情報元URL: ${params.sourceUrl}`,
    '',
    '--- ページ本文（抜粋） ---',
    params.pageText
  ].join('\n')

  let res: Response
  try {
    res = await fetch(ANTHROPIC_API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION
      },
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }]
      })
    })
  } catch (e) {
    throw new LlmError('AI APIへの通信に失敗しました。ネットワーク接続を確認してください。')
  }

  if (!res.ok) {
    const bodyText = await res.text().catch(() => '')
    throw new LlmError(`AI APIの呼び出しに失敗しました（HTTP ${res.status}）: ${bodyText.slice(0, 300)}`)
  }

  const data = (await res.json()) as {
    content?: Array<{ type: string; text?: string }>
  }
  const textBlock = data.content?.find((b) => b.type === 'text')?.text ?? ''
  const jsonText = stripCodeFence(textBlock)

  try {
    const parsed = JSON.parse(jsonText)
    if (Array.isArray(parsed)) return parsed as T[]
    if (parsed && typeof parsed === 'object') return [parsed] as T[]
    throw new Error('unexpected shape')
  } catch {
    throw new LlmError('AIの応答をJSONとして解析できませんでした。抽出方針の見直しが必要です。')
  }
}
