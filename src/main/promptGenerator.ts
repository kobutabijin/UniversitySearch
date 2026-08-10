/**
 * 機能1：キーワードからプロンプトを生成するロジック。
 * Webアクセスは一切行わない、純粋なオフラインのテキスト処理。
 */

const REGION_WORDS = [
  '北海道',
  '東北',
  '関東',
  '中部',
  '東海',
  '近畿',
  '関西',
  '中国',
  '四国',
  '九州',
  '沖縄',
  '東京',
  '神奈川',
  '埼玉',
  '千葉',
  '大阪',
  '京都',
  '愛知',
  '福岡'
]

const FIELD_WORDS = [
  '理系',
  '文系',
  '情報工学',
  '情報',
  '工学',
  '医学',
  '看護',
  '薬学',
  '経済',
  '経営',
  '法学',
  '文学',
  '教育',
  '心理',
  '国際',
  '農学',
  '理学',
  '芸術',
  'デザイン'
]

const OWNERSHIP_WORDS = ['国立', '公立', '私立', '国公立']

function extractMatches(keyword: string, dictionary: string[]): string[] {
  return dictionary.filter((word) => keyword.includes(word))
}

function extractDeviation(keyword: string): string | null {
  const match = keyword.match(/偏差値\s*(\d{2})(?:[〜~\-−]\s*(\d{2}))?/)
  if (!match) return null
  if (match[2]) return `${match[1]}〜${match[2]}`
  return `${match[1]}前後`
}

export interface ParsedKeyword {
  regions: string[]
  fields: string[]
  ownership: string[]
  deviation: string | null
  raw: string
}

export function parseKeyword(keyword: string): ParsedKeyword {
  const trimmed = keyword.trim()
  return {
    regions: extractMatches(trimmed, REGION_WORDS),
    fields: extractMatches(trimmed, FIELD_WORDS),
    ownership: extractMatches(trimmed, OWNERSHIP_WORDS),
    deviation: extractDeviation(trimmed),
    raw: trimmed
  }
}

/**
 * 「AIエキスパート向け」の高品質なプロンプトを組み立てる。
 *
 * 単に条件を並べるだけでなく、(1)役割設定 (2)調査手順の明示
 * （リンク先の学部・学科ページまで実際にたどって深掘りすることを含む）
 * (3)出力形式の指定 (4)一次情報優先・不明点の扱いに関する注意事項、
 * という構成にすることで、ブラウジング機能を持つAIチャットツールに
 * 貼り付けたときに、精度の高い調査結果が得られるようにしている。
 */
export function buildKeywordPrompt(keyword: string): string {
  const parsed = parseKeyword(keyword)
  const condition = (label: string, value: string): string => `・${label}：${value}`

  const lines: string[] = []
  lines.push('あなたは大学受験・進路指導に精通したリサーチの専門家です。')
  lines.push('以下の条件に基づき、大学リサーチを行ってください。')
  lines.push('')
  lines.push('■ 調査条件')
  lines.push(condition('地域', parsed.regions.join('・') || '指定なし（全国から検討）'))
  lines.push(condition('文理・学部系統', parsed.fields.join('・') || '指定なし'))
  lines.push(condition('設置区分', parsed.ownership.join('・') || '指定なし（国公立・私立を問わない）'))
  lines.push(condition('共通テスト目安偏差値', parsed.deviation ?? '指定なし'))
  lines.push(condition('関心キーワード（原文）', parsed.raw || '（未入力）'))
  lines.push('')
  lines.push('■ 調査の進め方')
  lines.push('1. 上記条件に合致する大学を幅広く洗い出してください（目安として10校以上）。')
  lines.push(
    '2. 各大学の公式サイトを確認し、大学一覧・学部一覧ページだけで終わらせず、そこに掲載されている学部・学科・研究科ごとの紹介ページへのリンクも実際にたどって、研究内容・特徴・進路実績・人気度（倍率等）まで深掘りしてください。'
  )
  lines.push('3. 大学ポータルサイト等の二次情報だけに頼らず、大学公式サイト（一次情報）の記載を優先してください。')
  lines.push('4. 記載が見当たらない項目は、推測で埋めずに「不明」または「要確認」と明記してください。')
  lines.push('')
  lines.push('■ 出力形式')
  lines.push('以下の列を持つMarkdown表でまとめてください。')
  lines.push(
    '大学名／設置区分／所在地／学部・学科／共通テスト目安偏差値／学部・学科の特徴／主な進路／情報源URL／確認日'
  )
  lines.push('')
  lines.push('■ 注意事項')
  lines.push('進学先の検討に使う情報のため、正確性を最優先してください。断定できない情報は必ず「要確認」と明記し、根拠となる情報源URLを添えてください。')
  return lines.join('\n')
}
