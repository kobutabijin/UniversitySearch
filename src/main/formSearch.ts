// 「サイトの検索条件を指定して検索する」機能（機能3の条件検索モード）。
//
// 河合塾Kei-Netの「各種条件から探す」のような、複数のチェックボックス条件を
// 指定してフォームを送信するタイプの検索を、URLを直接指定するのではなく
// 実際にそのサイトの検索フォームへ「入力して送信」することで再現する。
//
// これは前回の改修で判明した「検索結果ページはブラウザでのフォーム送信による
// セッション情報がないと空の内容しか返ってこない」という問題への対応でもある。
// 本アプリ自身が実際にフォームを解析して送信することで、ブックマークした
// 結果ページのURLを渡すのではなく、実際のセッション付きの検索結果を取得できる。
import * as cheerio from 'cheerio'
import type { Element } from 'domhandler'
import {
  CookieJar,
  RequestOptions,
  ScrapeError,
  extractInternalLinks,
  fetchPageText
} from './scraper'

export interface FormOption {
  name: string
  value: string
  label: string
  kind: 'checkbox' | 'radio' | 'select-option'
}

export interface DiscoveredForm {
  method: 'GET' | 'POST'
  actionUrl: string
  options: FormOption[]
  hiddenFields: Array<{ name: string; value: string }>
}

export interface FormDiscoveryResult {
  form: DiscoveredForm
  formPageUrl: string
}

// 検索フォームとみなすための最低限のチェックボックス／ラジオ／セレクト選択肢の数。
// これより少ない場合は「ログインフォーム」等、検索条件とは無関係なフォームの
// 可能性が高いため候補から除外する。
const MIN_OPTIONS_FOR_FORM = 5

// 起点ページ自体に十分な数の選択肢を持つフォームが見つからなかった場合に、
// 検索フォームへのリンクとして辿ってみるキーワード（1階層のみ）。
// collectors.ts側のブラウザレンダリング版フォールバックでも同じキーワードで
// リンクを辿るため、exportしている。
export const SEARCH_LINK_KEYWORDS = [
  '条件',
  '検索',
  '絞り込み',
  '詳しく探す',
  '各種条件',
  'search',
  'filter',
  'advanced',
  'option'
]

function collectLabelMap($: cheerio.CheerioAPI): Map<string, string> {
  const map = new Map<string, string>()
  $('label[for]').each((_, el) => {
    const forId = $(el).attr('for')
    if (!forId) return
    const text = $(el).text().replace(/\s+/g, ' ').trim()
    if (text) map.set(forId, text)
  })
  return map
}

// テキスト境界の判定に使う「他の入力コントロール」のタグ名。
// これらに達したら、それ以上先（または手前）のテキストは別のコントロールの
// ラベルである可能性が高いため、そこで走査を打ち切る。
const CONTROL_TAG_NAMES = new Set(['input', 'select', 'textarea', 'button', 'label'])

/**
 * 兄弟ノードを一方向に走査し、他の入力コントロールに達する前までのテキストを
 * 連結して返す。「<input>国立<input>公立」のように、複数のチェックボックスが
 * 同じ親要素の直下に個別のラップ要素なしで並んでいる実際のサイトの構造
 * （河合塾Kei-Net等）に対応するため、親要素全体のテキストではなく、
 * 該当の入力要素の前後・かつ他の入力要素に達するまでの範囲だけを対象にする。
 */
function siblingTextUntilControl(
  $: cheerio.CheerioAPI,
  contents: unknown[],
  startIdx: number,
  direction: 1 | -1
): string {
  let text = ''
  for (let i = startIdx; i >= 0 && i < contents.length; i += direction) {
    const node = contents[i] as { type?: string; name?: string }
    if (node.type === 'tag' && node.name && CONTROL_TAG_NAMES.has(node.name.toLowerCase())) {
      break
    }
    const nodeText = $(node as never)
      .text()
      .replace(/\s+/g, ' ')
      .trim()
    if (nodeText) {
      text = direction === 1 ? `${text}${nodeText}` : `${nodeText}${text}`
    }
  }
  return text.trim()
}

/**
 * チェックボックス／ラジオ要素に対応するラベル文字列を推定する。
 * 1. id属性から<label for="...">を探す
 * 2. <label>で直接ラップされている場合はそのテキスト
 * 3. 直後の兄弟ノードのテキスト（他の入力コントロールに達するまで）
 * 4. 直前の兄弟ノードのテキスト（ラベルが入力要素より前に書かれている場合）
 * 5. それでも見つからなければ、親要素全体のテキスト（短い場合のみ）
 * 6. 最後の手段としてvalue属性
 *
 * 3・4は、親要素の直下に複数のチェックボックスが個別のラップ要素なしで
 * 並んでいる構造（例：<fieldset><input>国立<input>公立...）でも、
 * 全兄弟のテキストを連結してしまわないようにするための対応。
 */
function labelForInput(
  $: cheerio.CheerioAPI,
  el: Element,
  labelMap: Map<string, string>
): string {
  const id = $(el).attr('id')
  if (id && labelMap.has(id)) return labelMap.get(id) as string
  const wrappingLabel = $(el).closest('label')
  if (wrappingLabel.length > 0) {
    const text = wrappingLabel.text().replace(/\s+/g, ' ').trim()
    if (text) return text
  }

  const parent = $(el).parent()
  const contents = parent.contents().toArray()
  const idx = contents.indexOf(el as never)
  if (idx !== -1) {
    const forward = siblingTextUntilControl($, contents, idx + 1, 1)
    if (forward) return forward
    const backward = siblingTextUntilControl($, contents, idx - 1, -1)
    if (backward) return backward
  }

  const parentText = parent.text().replace(/\s+/g, ' ').trim()
  if (parentText && parentText.length <= 60) return parentText
  return $(el).attr('value') || ''
}

function parseForm($: cheerio.CheerioAPI, formEl: Element, pageUrl: string): DiscoveredForm {
  const $form = $(formEl)
  const methodAttr = ($form.attr('method') || 'GET').toUpperCase()
  const method: 'GET' | 'POST' = methodAttr === 'POST' ? 'POST' : 'GET'
  const actionAttr = $form.attr('action') || ''
  let actionUrl: string
  try {
    actionUrl = new URL(actionAttr || pageUrl, pageUrl).toString()
  } catch {
    actionUrl = pageUrl
  }

  const labelMap = collectLabelMap($)
  const options: FormOption[] = []
  const hiddenFields: Array<{ name: string; value: string }> = []

  $form.find('input[type="checkbox"], input[type="radio"]').each((_, el) => {
    const name = $(el).attr('name')
    if (!name) return
    const value = $(el).attr('value') ?? 'on'
    const label = labelForInput($, el, labelMap)
    const kind = ($(el).attr('type') || '').toLowerCase() === 'radio' ? 'radio' : 'checkbox'
    options.push({ name, value, label, kind })
  })

  $form.find('select').each((_, selEl) => {
    const name = $(selEl).attr('name')
    if (!name) return
    $(selEl)
      .find('option')
      .each((_, optEl) => {
        const label = $(optEl).text().replace(/\s+/g, ' ').trim()
        if (!label) return
        const value = $(optEl).attr('value') ?? label
        options.push({ name, value, label, kind: 'select-option' })
      })
  })

  $form.find('input[type="hidden"]').each((_, el) => {
    const name = $(el).attr('name')
    const value = $(el).attr('value') ?? ''
    if (name) hiddenFields.push({ name, value })
  })

  return { method, actionUrl, options, hiddenFields }
}

function parseAllDocumentOptions($: cheerio.CheerioAPI): FormOption[] {
  const labelMap = collectLabelMap($)
  const options: FormOption[] = []
  $('input[type="checkbox"], input[type="radio"]').each((_, el) => {
    const name = $(el).attr('name')
    if (!name) return
    options.push({
      name,
      value: $(el).attr('value') ?? 'on',
      label: labelForInput($, el as Element, labelMap),
      kind: ($(el).attr('type') || '').toLowerCase() === 'radio' ? 'radio' : 'checkbox'
    })
  })
  $('select').each((_, selEl) => {
    const name = $(selEl).attr('name')
    if (!name) return
    $(selEl)
      .find('option')
      .each((_, optEl) => {
        const label = $(optEl).text().replace(/\s+/g, ' ').trim()
        if (!label) return
        options.push({
          name,
          value: $(optEl).attr('value') ?? label,
          label,
          kind: 'select-option'
        })
      })
  })
  return options
}

/**
 * 与えられたHTMLの中から、条件検索フォームとみなせる<form>を探す。
 * 複数のフォームがある場合は、選択肢の数が最も多いものを採用する
 * （検索条件フォームは通常、他のフォーム＝ログイン等より選択肢が多いため）。
 * static fetchで取得したHTMLだけでなく、実ブラウザでJavaScript実行後に
 * 取得したHTML（browserFetch.ts経由）にも同じロジックを適用できるよう、
 * 外部（collectors.ts）から呼べるようにexportしている。
 */
export function findBestForm(html: string, pageUrl: string): DiscoveredForm | null {
  const $ = cheerio.load(html)
  const primaryForm = $('form#search_form, form[data-simple-search-form]').first()
  const allDocumentOptions = parseAllDocumentOptions($)
  if (primaryForm.length > 0 && allDocumentOptions.length >= MIN_OPTIONS_FOR_FORM) {
    const primary = parseForm($, primaryForm.get(0) as Element, pageUrl)
    return { ...primary, options: allDocumentOptions }
  }

  let best: DiscoveredForm | null = null
  $('form').each((_, formEl) => {
    const parsed = parseForm($, formEl as Element, pageUrl)
    if (parsed.options.length >= MIN_OPTIONS_FOR_FORM) {
      if (!best || parsed.options.length > best.options.length) best = parsed
    }
  })
  return best
}

/**
 * 起点URLから条件検索フォームを発見する。起点ページ自体にフォームがない場合は、
 * 「条件」「検索」等のキーワードを含むリンクを1階層だけ辿って再度探す
 * （例：大学検索システムのトップページ→「各種条件から探す」ページ）。
 */
export async function discoverSearchForm(
  startUrl: string,
  jar: CookieJar,
  onProgress?: (message: string) => void
): Promise<FormDiscoveryResult> {
  onProgress?.(`検索フォームを探しています: ${startUrl}`)
  const page = await fetchPageText(startUrl, jar)
  const direct = findBestForm(page.html, page.finalUrl)
  if (direct) return { form: direct, formPageUrl: page.finalUrl }

  const links = extractInternalLinks(page.html, page.finalUrl, SEARCH_LINK_KEYWORDS, 10)
  for (const link of links) {
    try {
      onProgress?.(`検索フォームのページを確認中: ${link.url}（リンク文言「${link.text}」）`)
      const linkedPage = await fetchPageText(link.url, jar)
      const found = findBestForm(linkedPage.html, linkedPage.finalUrl)
      if (found) return { form: found, formPageUrl: linkedPage.finalUrl }
    } catch {
      // このリンクが取得できなくても他の候補を試す
    }
  }

  throw new ScrapeError(
    `検索フォームが見つかりませんでした: ${startUrl} 。検索条件（チェックボックス等）が並ぶページのURLを直接指定してみてください。`
  )
}

export interface ConditionMatchResult {
  matchedOptions: FormOption[]
  unmatchedValues: string[]
  matchedPairs: Array<{ input: string; matchedLabel: string }>
}

function normalize(s: string): string {
  return s
    .trim()
    .normalize('NFKC')
    .replace(/[・･]/g, '・')
    .replace(/\s+/g, '')
}

const CONDITION_ALIASES: Record<string, string[]> = {
  関東: ['茨城', '栃木', '群馬', '埼玉', '千葉', '東京', '神奈川'],
  関東地方: ['茨城', '栃木', '群馬', '埼玉', '千葉', '東京', '神奈川'],
  近畿: ['滋賀', '京都', '大阪', '兵庫', '奈良', '和歌山'],
  近畿地方: ['滋賀', '京都', '大阪', '兵庫', '奈良', '和歌山'],
  関西: ['滋賀', '京都', '大阪', '兵庫', '奈良', '和歌山'],
  首都圏: ['埼玉', '千葉', '東京', '神奈川'],
  国公立: ['国立', '公立'],
  情報工学: ['通信・情報', '情報'],
  情報系: ['数学・数理情報', '通信・情報', '総課－情報', '情報'],
  理系: [
    '数学・数理情報',
    '物理',
    '化学',
    '生物',
    '地学・他',
    '機械',
    '航空・宇宙',
    '電気・電子',
    '通信・情報',
    '建築',
    '土木・環境',
    '応用化学',
    '材料・物質工',
    '応用物理',
    '資源・エネルギー',
    '生物工・生命工',
    '経営工・管理工',
    '船舶・海洋',
    'デザイン工・他',
    '生物生産・応用生命',
    '環境科学',
    '獣医',
    '水産',
    '医',
    '歯',
    '薬',
    '看護',
    '医療技術',
    '保健・福祉・他',
    '情報'
  ]
}

function uniqueOptions(options: FormOption[]): FormOption[] {
  const seen = new Set<string>()
  return options.filter((option) => {
    const key = `${option.name}\u0000${option.value}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function matchLabels(labels: string[], options: FormOption[]): FormOption[] {
  return uniqueOptions(
    labels.flatMap((label) => {
      const value = normalize(label)
      const exact = options.filter((option) => normalize(option.label) === value)
      if (exact.length > 0) return exact
      return options.filter((option) => {
        const optionLabel = normalize(option.label)
        return optionLabel.includes(value) || value.includes(optionLabel)
      })
    })
  )
}

function matchDeviationRange(raw: string, options: FormOption[]): FormOption[] | null {
  const normalized = normalize(raw)
  if (
    !normalized.includes('偏差値') &&
    !/^\d{2}(?:\.\d)?(?:前後|以上|以下|[～~-]\d)/.test(normalized)
  ) {
    return null
  }
  const numbers = normalized.match(/\d+(?:\.\d+)?/g)?.map(Number) ?? []
  if (numbers.length === 0) return null

  let min: number | null = null
  let max: number | null = null
  if (/[～~-]/.test(normalized) && numbers.length >= 2) {
    min = numbers[0]
    max = numbers[1]
  } else if (normalized.includes('前後')) {
    min = numbers[0] - 2.5
    max = numbers[0] + 2.4
  } else if (normalized.includes('以上')) {
    min = numbers[0]
  } else if (normalized.includes('以下')) {
    max = numbers[0] - 0.1
  } else {
    min = numbers[0]
    max = numbers[0] + 2.4
  }

  const selectOptions = options.filter((option) => option.kind === 'select-option')
  const result: FormOption[] = []
  const difficultyMode = options.find(
    (option) => option.kind === 'radio' && option.name === 'difficulty' && option.value === '1'
  )
  if (difficultyMode) result.push(difficultyMode)
  if (min !== null) {
    const candidates = selectOptions.filter((option) => /deviation_score_min/.test(option.name))
    const found = candidates.reduce<FormOption | null>((best, option) => {
      const number = Number.parseFloat(option.value)
      if (!Number.isFinite(number) || number > min!) return best
      if (!best || number > Number.parseFloat(best.value)) return option
      return best
    }, null)
    if (found) result.push(found)
  }
  if (max !== null) {
    const candidates = selectOptions.filter((option) => /deviation_score_max/.test(option.name))
    const found = candidates.reduce<FormOption | null>((best, option) => {
      const number = Number.parseFloat(option.value)
      if (!Number.isFinite(number) || number < max!) return best
      if (!best || number < Number.parseFloat(best.value)) return option
      return best
    }, null)
    if (found) result.push(found)
  }
  return uniqueOptions(result)
}

/**
 * 利用者が入力した条件文言（1つの条件枠に含まれる複数の値）を、
 * 発見したフォームの実際の選択肢（ラベル）と照合する。
 * 完全一致を優先し、見つからない場合のみ部分一致にフォールバックする
 * （「医」と「医療技術」のように紛らわしい選択肢を取り違えないため）。
 */
export function matchConditionsToOptions(
  values: string[],
  options: FormOption[]
): ConditionMatchResult {
  const matchedOptions: FormOption[] = []
  const unmatchedValues: string[] = []
  const matchedPairs: Array<{ input: string; matchedLabel: string }> = []
  for (const raw of values) {
    const value = normalize(raw)
    if (!value) continue
    const deviationMatches = matchDeviationRange(raw, options)
    const aliasLabels = CONDITION_ALIASES[value]
    const found = deviationMatches ?? matchLabels(aliasLabels ?? [raw], options)
    if (found.length > 0) {
      matchedOptions.push(...found)
      matchedPairs.push({
        input: raw,
        matchedLabel: found.map((option) => option.label).join('・')
      })
    } else {
      unmatchedValues.push(raw)
    }
  }
  return { matchedOptions: uniqueOptions(matchedOptions), unmatchedValues, matchedPairs }
}

/**
 * 条件が一つも一致しなかった場合のエラーメッセージに添えるための、
 * 実際にフォームから検出できた選択肢ラベルのサンプルを作る。
 * 「対象サイトの検索フォームの選択肢と一つも一致しませんでした」というエラーだけでは
 * 原因（フォームの発見自体が間違っている／ラベルの解析が崩れている等）を
 * 利用者側で判断できないため、実際に検出できた内容を提示して切り分けやすくする。
 */
export function sampleOptionLabels(options: FormOption[], limit = 20): string {
  const labels = options
    .map((o) => o.label.trim())
    .filter((l) => l.length > 0)
  const unique = Array.from(new Set(labels))
  if (unique.length === 0) return '（選択肢のラベルを一つも取得できませんでした）'
  const shown = unique.slice(0, limit)
  const suffix = unique.length > limit ? ` 他${unique.length - limit}件` : ''
  return shown.join('、') + suffix
}

/**
 * 発見したフォームの隠しフィールドと、各条件枠で一致した選択肢をあわせて
 * 送信用のリクエスト（GETのクエリ文字列／POSTの本文）を組み立てる。
 */
export function buildSubmission(
  form: DiscoveredForm,
  matchedOptionsPerFrame: FormOption[][]
): RequestOptions & { url: string } {
  const params = new URLSearchParams()
  for (const hf of form.hiddenFields) {
    params.append(hf.name, hf.value)
  }
  for (const frameOptions of matchedOptionsPerFrame) {
    for (const opt of frameOptions) {
      params.append(opt.name, opt.value)
    }
  }

  if (form.method === 'GET') {
    const url = new URL(form.actionUrl)
    for (const [key, value] of params.entries()) {
      url.searchParams.append(key, value)
    }
    return { url: url.toString(), method: 'GET' }
  }
  return { url: form.actionUrl, method: 'POST', body: params.toString() }
}
