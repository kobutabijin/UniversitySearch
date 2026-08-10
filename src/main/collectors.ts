import {
  fetchPageText,
  extractInternalLinks,
  ScrapeError,
  isSparseContent,
  createCookieJar,
  submitFormRequest,
  extractKeinetUniversityLinks,
  diagnoseKeinetResultLinks
} from './scraper'
import {
  discoverSearchForm,
  matchConditionsToOptions,
  buildSubmission,
  findBestForm,
  sampleOptionLabels,
  SEARCH_LINK_KEYWORDS,
  FormOption,
  DiscoveredForm,
  ConditionMatchResult
} from './formSearch'
import { renderPage, submitFormByAutomation } from './browserFetch'
import {
  extractHeadingSections,
  extractDepartmentDetailsHeuristic,
  extractKeinetDepartmentDetails,
  categorizeDepartment,
  guessUniversityName,
  guessPageAddress
} from './heuristicExtract'
import { computeRecommendation } from './recommend'
import { writeDepartmentDetailExcel, DepartmentDetailRow, LogRow } from './excelWriter'
import { buildOutputPath } from './results'

export type ProgressReporter = (message: string) => void

function nowStr(): string {
  return new Date().toLocaleString('ja-JP')
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// 学院・学部・学科・研究科など、大学サイトでよく使われる名称のパターンを幅広くカバーする。
// 例：https://www.isct.ac.jp/ja/011/education/relationship のような、学院・系一覧ページから
// 各学部・学科ページへリンクが伸びている構成にも対応できるようにしている。
const DEPARTMENT_LINK_KEYWORDS = [
  '学院',
  '学部',
  '学科',
  '研究科',
  '専攻',
  'コース',
  'プログラム',
  '専修',
  '課程',
  '系',
  'faculty',
  'department',
  'graduate',
  'school',
  'course',
  'program',
  'major',
  'gakuin',
  'gakubu',
  'gakka',
  'kenkyuka',
  'senko'
]

const KEINET_DETAIL_LINK_KEYWORDS = [
  ...DEPARTMENT_LINK_KEYWORDS,
  '進学',
  '就職',
  '進路',
  '偏差値',
  'ボーダー',
  '入試結果',
  'キャンパス所在地',
  'admission_employment',
  'border_rate',
  'exam_result'
]

// 「すべて閲覧」の方針とサイトへの配慮（アクセス過多の回避）とのバランスをとるための上限。
// 上限に達した場合は取得ログに明記し、取りこぼしを黙って隠さないようにする。
const MAX_CRAWL_PAGES = 40
const MAX_CRAWL_DEPTH = 3
const CRAWL_DELAY_MS = 350

function departmentLinkPriority(url: string, text: string, parentUrl: string): number {
  let score = 0
  if (/学科|department|gakka/i.test(text)) score += 120
  if (/専攻|コース|course|major|program/i.test(text)) score += 80
  if (/学部|学院|研究科|faculty|school|graduate/i.test(text)) score += 50
  if (/学科|department|course|faculty|gakka/i.test(url)) score += 40
  try {
    if (new URL(url).host !== new URL(parentUrl).host) score += 150
  } catch {
    // extractInternalLinksで検証済みのため、URL解析失敗時は加点しない。
  }
  if (/入試|募集|出願|admission|exam/i.test(`${text} ${url}`)) score -= 100
  if (/ニュース|イベント|news|event/i.test(`${text} ${url}`)) score -= 80
  return score
}

function isIrrelevantDepartmentLink(url: string, text: string): boolean {
  if (/admission_employment|exam_result/.test(url)) return false
  return /入試|募集|出願|ニュース|イベント|寄附|採用|教員公募|admission|exam|application|news|event|donation|recruit/i.test(
    `${text} ${url}`
  )
}

interface CrawledPage {
  url: string
  html: string
  text: string
  /** このページに辿り着いたリンクのテキスト（学部名などの補完に使う） */
  linkText: string
  depth: number
  /** 親ページから引き継いだ学部・学院名のヒント（学科ページ自体には学部名が出てこない場合の補完に使う） */
  facultyHint: string
  /**
   * 親ページから引き継いだ住所のヒント。学科紹介ページ自体には所在地が
   * 書かれていないことが多いが、サイト共通のフッターに載っていることが多いため、
   * facultyHintと同様に巡回中に確定した値を子ページへ引き継ぐ。
   */
  addressHint: string
  /** このページが属する巡回起点（複数URL指定時に、どの起点から辿り着いたかを保持する） */
  rootUrl: string
  /** 巡回起点ページから推定した大学名 */
  universityName: string
}

// 学部名ヒントとして採用してよい見出し（学院・学部・研究科・系）。
// 学科・専攻・コースなど、より下位の名称は学部名としては採用しない。
const FACULTY_HEADING_PATTERN = /^[^\s、。]{1,20}(?:学院|学部|研究科|学系|〇〇系|系)$/

/**
 * ページ自身の主見出し（h1/h2）が「〇〇学部」「〇〇学院」のような
 * 学部・学院レベルの名称であれば、それを子ページへの学部名ヒントとして返す。
 * 学科ページ（例：「情報工学科」）は対象外。
 */
function guessPageTitleFaculty(html: string): string {
  const sections = extractHeadingSections(html)
  for (const section of sections.slice(0, 3)) {
    const heading = section.heading.trim()
    if (FACULTY_HEADING_PATTERN.test(heading)) return heading
  }
  return ''
}

/**
 * 指定URL（1件）を起点に、学院・学部・学科・研究科らしきリンクを幅にたどって
 * 関連ページをすべて巡回する（既定で深さ2・最大40ページまで）。
 * 例のような「学院・学部一覧ページ→各学部ページ→各学科ページ」という
 * 2階層以上のリンク構造にも対応するため、単純な1階層の巡回ではなく
 * 幅優先探索で辿る。あわせて、各ページ自身の見出しから学部名を検出できた場合は
 * 「学部名ヒント」として子ページに引き継ぎ、学科ページ単体では学部名が
 * わからない場合の補完に使えるようにする。
 */
async function crawlDepartmentPages(
  startUrl: string,
  onProgress: ProgressReporter,
  logs: LogRow[]
): Promise<CrawledPage[]> {
  const visited = new Set<string>([startUrl])
  const results: CrawledPage[] = []
  const queue: Array<{
    url: string
    depth: number
    linkText: string
    facultyHint: string
    addressHint: string
    priority: number
  }> = [{ url: startUrl, depth: 0, linkText: '', facultyHint: '', addressHint: '', priority: 0 }]
  let truncated = false
  let universityName = ''
  const rootHost = new URL(startUrl).host
  let focusedFacultyHost = ''
  // 同一起点の巡回中はCookieを引き継ぐ（簡易なCookieベースのセッション制御への対応）。
  const cookieJar = createCookieJar()

  while (queue.length > 0) {
    if (results.length >= MAX_CRAWL_PAGES) {
      truncated = queue.length > 0
      break
    }
    const current = queue.shift()
    if (!current) break
    const currentHost = new URL(current.url).host
    if (
      !focusedFacultyHost &&
      current.depth === 1 &&
      currentHost !== rootHost &&
      (/^https?:\/\//i.test(current.linkText) || /公式サイト|公式ページ/.test(current.linkText))
    ) {
      focusedFacultyHost = currentHost
      for (let i = queue.length - 1; i >= 0; i--) {
        if (new URL(queue[i].url).host !== focusedFacultyHost) queue.splice(i, 1)
      }
    }

    if (current.url !== startUrl) {
      onProgress(
        `関連ページを取得中…（${results.length + 1}/最大${MAX_CRAWL_PAGES}件）: ${current.url}`
      )
      await delay(CRAWL_DELAY_MS)
    }

    try {
      const page = await fetchPageText(current.url, cookieJar)
      if (current.depth === 0) {
        universityName = guessUniversityName(page.text)
      }
      const pageOwnFaculty = guessPageTitleFaculty(page.html)
      const effectiveFacultyHint = current.facultyHint || pageOwnFaculty
      // 住所はページ本文（見出しセクション）ではなく、フッター等も含めたページ全体の
      // テキストから推定する（extractHeadingSectionsはフッターを除去してしまうため）。
      const pageOwnAddress = guessPageAddress(page.text)
      const effectiveAddressHint = current.addressHint || pageOwnAddress
      // 「学部一覧ページ」のように本文自体は短くても、学部・学科ページへの
      // リンクを持つ正当な「入口ページ」まで警告扱いにしてしまわないよう、
      // 本文が短くてもリンクを辿れる場合は「空ページ」とはみなさない。
      // （本文が短く、かつリンクも見つからない場合のみ「空ページ」と判定する）
      const isKeinetUniversityPage =
        new URL(current.url).hostname === 'search.keinet.ne.jp' &&
        /^\/\d{4}(?:\/|$)/.test(new URL(current.url).pathname)
      const links =
        current.depth < MAX_CRAWL_DEPTH
          ? extractInternalLinks(
              page.html,
              current.url,
              isKeinetUniversityPage ? KEINET_DETAIL_LINK_KEYWORDS : DEPARTMENT_LINK_KEYWORDS,
              MAX_CRAWL_PAGES,
              current.depth === 0
            )
          : []
      const sparse = isSparseContent(page.text) && links.length === 0
      results.push({
        url: current.url,
        html: page.html,
        text: page.text,
        linkText: current.linkText,
        depth: current.depth,
        facultyHint: effectiveFacultyHint,
        addressHint: effectiveAddressHint,
        rootUrl: startUrl,
        universityName
      })
      if (sparse) {
        // 検索結果ページ等、ブラウザでの直前の操作によるセッション情報が
        // ないと空になってしまうページを取得した可能性が高い。取得自体は
        // 成功しているため「失敗」ではなく「警告」とし、原因を明記して
        // 利用者が「抽出精度が低い」のか「そもそも内容が取得できていない」の
        // かを区別できるようにする。
        const redirectNote =
          page.finalUrl !== current.url ? `（${page.finalUrl} へリダイレクトされました）` : ''
        logs.push({
          取得日時: nowStr(),
          URL: current.url,
          ステータス: '警告',
          詳細:
            `取得はできましたが本文がほとんど空でした${redirectNote}。検索結果ページなど、` +
            'ブラウザでの直前の操作によるセッション情報（Cookieだけでなく、検索条件をサーバー側に' +
            '送信した状態そのもの）が必要なページの場合、URLを直接指定してアクセスしただけでは' +
            '内容を取得できないことがあります。都道府県一覧や絞り込み条件がURLのパラメータに' +
            '含まれている形式の検索結果ページであれば、直接指定して取得できる場合があります。'
        })
      } else {
        logs.push({
          取得日時: nowStr(),
          URL: current.url,
          ステータス: '成功',
          詳細:
            current.depth === 0
              ? 'メインページ取得OK'
              : `関連ページ取得OK（リンクの深さ${current.depth}、リンク文言「${current.linkText || '(不明)'}」）`
        })
      }

      if (current.depth < MAX_CRAWL_DEPTH) {
        for (const link of links) {
          if (focusedFacultyHost && new URL(link.url).host !== focusedFacultyHost) continue
          if (isIrrelevantDepartmentLink(link.url, link.text)) continue
          if (visited.has(link.url)) continue
          visited.add(link.url)
          // 子ページ自身のページ見出しが学部名・住所なら次の巡回時に上書きされるため、
          // ここでは現時点で分かっているヒント（自ページの情報を優先）を引き継いでおく。
          queue.push({
            url: link.url,
            depth: current.depth + 1,
            linkText: link.text,
            facultyHint: pageOwnFaculty || current.facultyHint,
            addressHint: pageOwnAddress || current.addressHint,
            priority: departmentLinkPriority(link.url, link.text, current.url)
          })
        }
        queue.sort((a, b) => b.priority - a.priority || a.depth - b.depth)
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      logs.push({ 取得日時: nowStr(), URL: current.url, ステータス: '失敗', 詳細: message })
      if (current.url === startUrl) throw e // メインページの取得失敗は致命的として中断する
      // 関連ページの取得失敗は致命的ではないため、他のページの巡回を続ける
    }
  }

  if (truncated) {
    logs.push({
      取得日時: nowStr(),
      URL: startUrl,
      ステータス: '成功',
      詳細: `関連ページの候補が多かったため、上限${MAX_CRAWL_PAGES}件までの取得としました（一部のページは未取得です）。`
    })
  }

  // results内のuniversityNameは巡回途中で確定するため、最終的な値で統一しておく
  return results.map((r) => ({ ...r, universityName }))
}

/** 見出しから学科名相当の名称が拾えなかった場合の学部名の補完に使う */
function guessFacultyFromLinkText(linkText: string): string {
  if (/学院|学部|研究科|系/.test(linkText)) return linkText
  return ''
}

/** 抽出できた項目数（情報の充実度）を数える。重複行の優劣判定に使う。 */
function countFilledFields(row: DepartmentDetailRow): number {
  return [row.研究内容, row.身につく力, row.進路, row.人気度, row.特徴, row.場所].filter(
    (v) => v && v.trim().length > 0
  ).length
}

function departmentLookupNames(row: DepartmentDetailRow): string[] {
  const withoutSuffix = row.学科名.replace(/(?:学科|専攻|コース|専修|課程)$/, '')
  return Array.from(new Set([row.学科名, withoutSuffix])).filter((name) => name.length >= 2)
}

function textAfterDepartment(text: string, names: string[], maxLength = 500): string {
  const normalized = text.replace(/\s+/g, ' ')
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const index = normalized.indexOf(name)
    if (index !== -1) return normalized.slice(index, index + maxLength)
  }
  return ''
}

function enrichKeinetRows(rows: DepartmentDetailRow[], pages: CrawledPage[]): void {
  const careerPages = pages.filter((page) => /\/outline\/admission_employment\/?$/.test(page.url))
  const borderPages = pages.filter((page) => /\/general\/border_rate\/?$/.test(page.url))
  const examResultPages = pages.filter((page) => /\/general\/exam_result\/?$/.test(page.url))

  for (const row of rows) {
    const names = departmentLookupNames(row)
    for (const page of careerPages) {
      const segment = textAfterDepartment(page.text, names)
      if (!segment) continue
      const ratio = segment.match(
        /進学者[：:\s]*(\d+(?:\.\d+)?)％.*?就職者[：:\s]*(\d+(?:\.\d+)?)％.*?その他[：:\s]*(\d+(?:\.\d+)?)％/
      )
      if (ratio) {
        row.進路 = `進学者${ratio[1]}％、就職者${ratio[2]}％、その他${ratio[3]}％`
        break
      }
    }

    const popularityParts: string[] = []
    for (const page of borderPages) {
      const segment = textAfterDepartment(page.text, names, 260)
      if (!segment) continue
      const score = segment.match(/(?:前期|後期)\s+(\d{1,3})％\s+(\d{2}(?:\.\d)?|-)/)
      if (score) {
        popularityParts.push(
          `共通テスト得点率${score[1]}％` + (score[2] !== '-' ? `、ボーダー偏差値${score[2]}` : '')
        )
        break
      }
    }
    for (const page of examResultPages) {
      const segment = textAfterDepartment(page.text, names, 400)
      if (!segment) continue
      const result = segment.match(
        /2026\s+([\d,]+)\s+([\d,]+)\s+([\d,]+)\s+(\d+(?:\.\d+)?)\s/
      )
      if (result) {
        popularityParts.push(
          `2026年度 志願者${result[1]}人、受験者${result[2]}人、合格者${result[3]}人、倍率${result[4]}倍`
        )
        break
      }
    }
    if (popularityParts.length > 0) row.人気度 = popularityParts.join('／')
  }
}

/**
 * 同一学科が複数ページ（例：学部トップページの簡易紹介と、学科自身の詳細ページ）
 * から重複して抽出された場合に、大学名・学部・学科名をキーとして1件に統合する。
 * 情報がより充実している方（抽出できた項目数が多い方）を優先して残す。
 */
function dedupeRows(rows: DepartmentDetailRow[]): DepartmentDetailRow[] {
  const map = new Map<string, DepartmentDetailRow>()
  const order: string[] = []
  for (const row of rows) {
    const normalizedDepartment = row.学科名.replace(/^[■●◆・\s]+/, '').replace(/\s+/g, '')
    row.学科名 = row.学科名.replace(/^[■●◆・\s]+/, '').trim()
    const key = `${row.大学名}|${row.学部}|${normalizedDepartment}`
    const existing = map.get(key)
    if (!existing) {
      map.set(key, row)
      order.push(key)
      continue
    }
    if (countFilledFields(row) > countFilledFields(existing)) {
      map.set(key, row)
    }
  }
  return order.map((key) => map.get(key)!)
}

function filterRowsForSelectedFields(
  rows: DepartmentDetailRow[],
  selectedFieldLabels: string[],
  logs: LogRow[]
): DepartmentDetailRow[] {
  const concreteDepartmentKeys = new Set(
    rows
      .filter((row) => !/^(学部・学科|設置学部・学科|学部)$/.test(row.学部.trim()))
      .map((row) => `${row.大学名}|${row.学科名.replace(/\s+/g, '')}`)
  )
  const validRows = rows.filter(
    (row) =>
      row.大学名.trim() !== '' &&
      row.学部.trim() !== '' &&
      row.学科名.trim() !== '' &&
      !/^設置学部・学科/.test(row.学科名.trim()) &&
      !(
        /^(学部・学科|設置学部・学科|学部)$/.test(row.学部.trim()) &&
        concreteDepartmentKeys.has(`${row.大学名}|${row.学科名.replace(/\s+/g, '')}`)
      )
  )
  const normalizedLabels = [...new Set(selectedFieldLabels.map((label) => label.trim()).filter(Boolean))]
  if (normalizedLabels.length === 0) return validRows

  const patterns = normalizedLabels.map((label) => {
    if (/通信・情報|情報/.test(label)) return /情報|通信|データサイエンス|コンピュータ|知能/
    return new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  })
  const filtered = validRows.filter((row) => {
    // 紹介本文には「情報を扱う」などの一般語が頻出するため、分野判定には使わない。
    // Kei-Net上で選択した学問分野と、出力する学部・学科の名称を一致させる。
    const target = `${row.学部} ${row.学科名}`
    return patterns.some((pattern) => pattern.test(target))
  })
  const excludedCount = rows.length - filtered.length
  if (excludedCount > 0) {
    logs.push({
      取得日時: nowStr(),
      URL: '',
      ステータス: '成功',
      詳細: `指定分野（${normalizedLabels.join('、')}）に一致しない行・見出し行を${excludedCount}件除外しました。`
    })
  }
  return filtered
}

/**
 * 巡回で集めたページ群から学科詳細を抽出し、重複統合・カテゴリ分けした上で
 * Excelへ保存する（URL直接指定モード・条件検索モードの両方から共通で使う処理）。
 */
async function buildRowsAndWriteExcel(
  allPages: CrawledPage[],
  logs: LogRow[],
  onProgress: ProgressReporter,
  emptyResultUrlLabel: string,
  selectedFieldLabels: string[] = []
): Promise<string> {
  onProgress(
    `ページの構造を解析して学科詳細を抽出中…（取得した${allPages.length}ページ・AI APIは使用しません）`
  )
  let rows: DepartmentDetailRow[] = []
  for (const page of allPages) {
    const sections = extractHeadingSections(page.html)
    const items = [
      ...extractDepartmentDetailsHeuristic(sections),
      ...extractKeinetDepartmentDetails(page.html)
    ]
    for (const item of items) {
      const 学部 = item.学部 || page.facultyHint || guessFacultyFromLinkText(page.linkText)
      // 学科ページ自体に住所が書かれていない場合は、巡回中に引き継いだ
      // ページ横断の住所ヒント（フッター等から検出）で補完する。
      const 場所 = item.場所 || page.addressHint
      const recommendation = computeRecommendation({
        研究内容: item.研究内容,
        身につく力: item.身につく力,
        進路: item.進路,
        特徴: item.特徴,
        場所,
        人気度: item.人気度
      })
      rows.push({
        大学名: page.universityName,
        学部,
        学科名: item.学科名,
        研究内容: item.研究内容,
        身につく力: item.身につく力,
        進路: item.進路,
        人気度: item.人気度,
        特徴: item.特徴,
        場所,
        勧め度: recommendation.勧め度,
        勧め度の理由: recommendation.勧め度の理由,
        取得日時: nowStr(),
        情報元URL: page.url
      })
    }
  }

  enrichKeinetRows(rows, allPages)
  for (const row of rows) {
    const recommendation = computeRecommendation({
      研究内容: row.研究内容,
      身につく力: row.身につく力,
      進路: row.進路,
      特徴: row.特徴,
      場所: row.場所,
      人気度: row.人気度
    })
    row.勧め度 = recommendation.勧め度
    row.勧め度の理由 = recommendation.勧め度の理由
  }

  // 学部一覧ページの簡易紹介と、学科自身の詳細ページなど、複数ページから
  // 同一学科が重複して抽出されるケースがあるため、大学名・学部・学科名で統合する。
  rows = filterRowsForSelectedFields(dedupeRows(rows), selectedFieldLabels, logs)

  if (rows.length === 0) {
    const hasSparseWarning = logs.some((l) => l.ステータス === '警告')
    logs.push({
      取得日時: nowStr(),
      URL: emptyResultUrlLabel,
      ステータス: '失敗',
      詳細: hasSparseWarning
        ? '学科名らしき見出しを検出できませんでした。「警告」の行があるページは本文がほとんど空でした。検索結果ページ等、直前のブラウザ操作によるセッション情報が必要なページの可能性がありますので、上の「警告」の行の詳細をご確認ください。'
        : '学科名らしき見出しを検出できませんでした。ページの構成上、自動抽出が難しい可能性があります。'
    })
  }

  // 条件検索で学問分野が明示されている場合は、その指定を利用者の意図した
  // 1カテゴリとして扱う。抽出後に汎用キーワード分類をかけ直すと、
  // 例：「生活科学」が人文系、「医療技術」が工学系へ散るため。
  const selectedFieldCategory =
    selectedFieldLabels.length > 0 ? `指定分野（${selectedFieldLabels.join('・')}）` : ''

  // URL直接指定時など分野指定がない場合は、従来どおり類似学科ごとに分類する。
  const categoryOrder: string[] = []
  const grouped = new Map<string, DepartmentDetailRow[]>()
  for (const row of rows) {
    const category = selectedFieldCategory || categorizeDepartment(row.学科名, row.学部)
    if (!grouped.has(category)) {
      grouped.set(category, [])
      categoryOrder.push(category)
    }
    grouped.get(category)!.push(row)
  }
  // 「その他」は最後に表示する
  categoryOrder.sort((a, b) => {
    if (a === 'その他') return 1
    if (b === 'その他') return -1
    return 0
  })
  const categorizedRows = categoryOrder.map((category) => ({
    category,
    rows: grouped.get(category) ?? []
  }))

  onProgress(
    `Excelファイルを作成中…（${rows.length}件検出・${categorizedRows.length}カテゴリ、${allPages.length}ページを分析）`
  )
  const outputPath = buildOutputPath('department_detail', 'xlsx')
  await writeDepartmentDetailExcel(outputPath, categorizedRows, logs)
  onProgress(`保存が完了しました: ${outputPath}`)
  return outputPath
}

/**
 * 機能3：大学個別サイトを1件以上指定し、学部・学科ページを自動巡回して
 * 学科詳細を抽出、類似学科ごとにカテゴリ分けしてExcelへ保存する。
 * 複数URLが指定された場合は、それぞれを起点に独立して巡回する
 * （＝複数の大学・サイトをまとめて1つのExcelに集約できる）。
 */
export async function collectDepartmentDetail(
  urls: string[],
  onProgress: ProgressReporter
): Promise<string> {
  const targetUrls = urls.map((u) => u.trim()).filter((u) => u.length > 0)
  if (targetUrls.length === 0) {
    throw new ScrapeError('URLを1件以上入力してください。')
  }

  const logs: LogRow[] = []
  const allPages: CrawledPage[] = []
  const failedUrls: string[] = []

  for (let i = 0; i < targetUrls.length; i++) {
    const targetUrl = targetUrls[i]
    onProgress(`【${i + 1}/${targetUrls.length}件目】ページを取得中: ${targetUrl}`)
    try {
      const pages = await crawlDepartmentPages(targetUrl, onProgress, logs)
      allPages.push(...pages)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      failedUrls.push(targetUrl)
      onProgress(`【${i + 1}/${targetUrls.length}件目】取得に失敗しました: ${message}`)
    }
  }

  if (allPages.length === 0) {
    throw new ScrapeError(
      `指定されたURLのページをすべて取得できませんでした（${failedUrls.length}件失敗）。URLやネットワーク接続をご確認ください。`
    )
  }

  return buildRowsAndWriteExcel(allPages, logs, onProgress, targetUrls.join(', '))
}

// 検索結果一覧ページから、各大学・学部のページへのリンクを見つけるためのキーワード。
// 「大学」を含む点が、通常の学科ページ巡回用キーワード（DEPARTMENT_LINK_KEYWORDS）との違い
// （結果一覧ページのリンク文言は「〇〇大学」のように大学名そのものであることが多いため）。
const RESULT_LIST_LINK_KEYWORDS = [...DEPARTMENT_LINK_KEYWORDS, '大学', 'university']

// 検索結果として見つかった大学・学部ページを実際に巡回する上限件数。
// 条件が緩いと該当件数が非常に多くなることがあるため、サイトへの配慮と
// 処理時間のバランスを取るために上限を設ける（超過分は取得ログに明記する）。
const MAX_RESULT_LINKS = 15

/**
 * discoverSearchForm（素のHTTP取得）と同じロジックだが、実ブラウザ
 * （Electron自身のChromium・非表示ウィンドウ）でJavaScript実行後のDOMを
 * 取得したうえでフォームを探す。河合塾Kei-Netのように検索条件（チェックボックス等）が
 * JavaScriptで動的に生成されるサイトで、静的取得ではフォームが見つからない・
 * 見つかったフォームの選択肢が条件と一致しない場合の「最後の手段」として使う。
 */
async function discoverSearchFormViaBrowser(
  startUrl: string,
  onProgress: ProgressReporter
): Promise<{ form: DiscoveredForm; formPageUrl: string }> {
  const page = await renderPage(startUrl, onProgress)
  const direct = findBestForm(page.html, page.finalUrl)
  if (direct) return { form: direct, formPageUrl: page.finalUrl }

  const links = extractInternalLinks(page.html, page.finalUrl, SEARCH_LINK_KEYWORDS, 10)
  for (const link of links) {
    try {
      onProgress(`（ブラウザで）検索フォームのページを確認中: ${link.url}（リンク文言「${link.text}」）`)
      const linkedPage = await renderPage(link.url, onProgress)
      const found = findBestForm(linkedPage.html, linkedPage.finalUrl)
      if (found) return { form: found, formPageUrl: linkedPage.finalUrl }
    } catch {
      // このリンクが取得できなくても他の候補を試す
    }
  }
  throw new ScrapeError(`ブラウザでの取得でも検索フォームを見つけられませんでした: ${startUrl}`)
}

/** 各条件枠を、発見したフォームの選択肢と照合する。 */
function matchAllFrames(frames: string[][], options: FormOption[]): ConditionMatchResult[] {
  return frames.map((frame) => matchConditionsToOptions(frame, options))
}

/**
 * 機能3（条件検索モード）：サイトのURL（トップページ等）と、複数の「条件枠」
 * （それぞれ自由記述のテキストの配列）を受け取り、
 * (1) 対象サイトから条件検索フォームを発見し、
 * (2) 各条件枠のテキストを実際のフォームの選択肢（チェックボックス等）と照合し、
 * (3) 一致した条件でフォームを実際に送信して検索結果ページを取得し、
 * (4) 結果ページに含まれる大学・学部等へのリンクをそれぞれ通常のURL巡回と
 *     同じ処理（crawlDepartmentPages）で辿って学科詳細を抽出する。
 * URLを直接指定するのではなく実際にフォームを送信するため、検索結果が
 * ブラウザでの操作によるセッション情報を前提とするサイトでも、正しい
 * セッション状態を伴った結果を取得できる。
 */
export async function collectDepartmentDetailByCondition(
  siteUrl: string,
  frames: string[][],
  onProgress: ProgressReporter
): Promise<string> {
  const trimmedSiteUrl = siteUrl.trim()
  if (!trimmedSiteUrl) {
    throw new ScrapeError('検索対象のサイトURLを入力してください。')
  }
  const nonEmptyFrames = frames
    .map((frame) => frame.map((v) => v.trim()).filter((v) => v.length > 0))
    .filter((frame) => frame.length > 0)
  if (nonEmptyFrames.length === 0) {
    throw new ScrapeError('検索条件を1つ以上入力してください。')
  }

  const logs: LogRow[] = []
  const cookieJar = createCookieJar()

  onProgress(`検索フォームを発見しています: ${trimmedSiteUrl}`)
  let form: DiscoveredForm
  let formPageUrl: string
  let viaBrowser = false
  try {
    const staticResult = await discoverSearchForm(trimmedSiteUrl, cookieJar, onProgress)
    form = staticResult.form
    formPageUrl = staticResult.formPageUrl
  } catch (e) {
    // 静的取得でフォームが見つからない場合、JavaScriptで動的に生成される
    // 検索フォームの可能性があるため、実ブラウザでの取得を試みる。
    onProgress(
      `静的な取得では検索フォームが見つかりませんでした。JavaScriptで動的に生成されている可能性があるため、ブラウザでの取得を試みます…`
    )
    const browserResult = await discoverSearchFormViaBrowser(trimmedSiteUrl, onProgress)
    form = browserResult.form
    formPageUrl = browserResult.formPageUrl
    viaBrowser = true
  }

  // 各条件枠のテキストを、フォームの実際の選択肢と照合する。
  // 一つでも一致しない条件枠があった場合、静的取得の結果ではラベルの解析が
  // 崩れている、あるいはそもそも別の（無関係な）フォームを拾ってしまっている
  // 可能性があるため、まだブラウザでの取得を試していなければ、そちらでも
  // 再度フォームを発見・照合を試みる（JavaScriptで動的に生成される検索条件への対応）。
  let matches = matchAllFrames(nonEmptyFrames, form.options)
  let failedIndex = matches.findIndex((m) => m.matchedOptions.length === 0)

  if (failedIndex !== -1 && !viaBrowser) {
    onProgress(
      `条件枠${failedIndex + 1}が、発見した検索フォームの選択肢と一致しませんでした。JavaScriptで動的に生成される検索フォームの可能性があるため、ブラウザでの再取得を試みます…`
    )
    try {
      const browserResult = await discoverSearchFormViaBrowser(trimmedSiteUrl, onProgress)
      const browserMatches = matchAllFrames(nonEmptyFrames, browserResult.form.options)
      const browserFailedIndex = browserMatches.findIndex((m) => m.matchedOptions.length === 0)
      if (browserFailedIndex === -1) {
        form = browserResult.form
        formPageUrl = browserResult.formPageUrl
        matches = browserMatches
        failedIndex = -1
        viaBrowser = true
        logs.push({
          取得日時: nowStr(),
          URL: formPageUrl,
          ステータス: '警告',
          詳細:
            '静的な取得では検索フォームの選択肢が条件と一致しなかったため、ブラウザでの取得（JavaScript実行後のDOM）に切り替えました。'
        })
      } else {
        throw new ScrapeError(
          `条件枠${browserFailedIndex + 1}（${nonEmptyFrames[browserFailedIndex].join('、')}）が、対象サイトの検索フォームの選択肢と一つも一致しませんでした。` +
            '選択肢の文言を対象サイトの表記に合わせてご確認ください（静的取得・ブラウザでの取得のどちらでも一致しませんでした）。' +
            `ブラウザで検出できた選択肢の例：${sampleOptionLabels(browserResult.form.options)}`
        )
      }
    } catch (e) {
      if (e instanceof ScrapeError) throw e
      const message = e instanceof Error ? e.message : String(e)
      throw new ScrapeError(
        `条件枠${failedIndex + 1}（${nonEmptyFrames[failedIndex].join('、')}）が、対象サイトの検索フォームの選択肢と一つも一致しませんでした。` +
          '選択肢の文言を対象サイトの表記に合わせてご確認ください。' +
          `検出できた選択肢の例：${sampleOptionLabels(form.options)}　` +
          `※JavaScriptで動的に生成される検索フォームの可能性があるため、ブラウザでの再取得も試みましたが失敗しました（${message}）。`
      )
    }
  } else if (failedIndex !== -1) {
    throw new ScrapeError(
      `条件枠${failedIndex + 1}（${nonEmptyFrames[failedIndex].join('、')}）が、対象サイトの検索フォームの選択肢と一つも一致しませんでした。` +
        '選択肢の文言を対象サイトの表記に合わせてご確認ください。' +
        `検出できた選択肢の例：${sampleOptionLabels(form.options)}`
    )
  }

  logs.push({
    取得日時: nowStr(),
    URL: formPageUrl,
    ステータス: '成功',
    詳細: `検索フォームを発見しました（選択肢${form.options.length}件、送信方式${form.method}${viaBrowser ? '、ブラウザでの取得（JavaScript実行後のDOM）を使用' : ''}）`
  })

  const matchedOptionsPerFrame: FormOption[][] = []
  const unmatchedSummaries: string[] = []
  nonEmptyFrames.forEach((frame, index) => {
    const { matchedOptions, unmatchedValues, matchedPairs } = matches[index]
    matchedOptionsPerFrame.push(matchedOptions)
    const matchedNote = matchedPairs
      .map((p) => (p.input === p.matchedLabel ? p.input : `${p.input}→${p.matchedLabel}`))
      .join('、')
    logs.push({
      取得日時: nowStr(),
      URL: formPageUrl,
      ステータス: unmatchedValues.length > 0 ? '警告' : '成功',
      詳細:
        `条件枠${index + 1}：一致した条件＝${matchedNote}` +
        (unmatchedValues.length > 0
          ? `／一致しなかった条件＝${unmatchedValues.join('、')}（対象サイトの選択肢に見当たらないため、この条件は検索に反映されていません）`
          : '')
    })
    if (unmatchedValues.length > 0) {
      unmatchedSummaries.push(`条件枠${index + 1}：${unmatchedValues.join('、')}`)
    }
  })

  // 実際にフォームを送信し、検索結果ページを取得する。まずは軽量な素のHTTP送信を試み、
  // 結果ページの本文がほとんど空、あるいは大学・学部等へのリンクが検出できない場合は、
  // JavaScriptによる送信処理が必要なサイトの可能性があるため、実ブラウザでの
  // チェック操作・送信操作に切り替える（「最後の手段」のため、通常のサイトでは使われない）。
  const submission = buildSubmission(form, matchedOptionsPerFrame)
  const formHost = new URL(formPageUrl).hostname.toLowerCase()
  const requiresBrowserAutomation = formHost === 'search.keinet.ne.jp'
  let resultsPage =
    requiresBrowserAutomation
      ? { url: formPageUrl, html: '', text: '', finalUrl: formPageUrl }
      : await submitFormRequest(submission.url, cookieJar, {
          method: submission.method,
          body: submission.body
        })
  let resultLinks = requiresBrowserAutomation
    ? []
    : extractInternalLinks(
        resultsPage.html,
        resultsPage.finalUrl,
        RESULT_LIST_LINK_KEYWORDS,
        MAX_RESULT_LINKS + 1
      )

  if (requiresBrowserAutomation || resultLinks.length === 0) {
    onProgress(
      requiresBrowserAutomation
        ? 'Kei-Netの検索条件を実ブラウザで選択し、「この条件で検索・表示」を実行します…'
        : `送信結果から大学・学部等へのリンクを検出できませんでした。JavaScriptによる送信処理が必要な可能性があるため、ブラウザでの操作（チェック・送信）を試みます…`
    )
    try {
      const areaNames = [
        ...new Set(
          matchedOptionsPerFrame.flat().map((option) => option.name).filter((name) => /^area\d+$/.test(name))
        )
      ]
      // Kei-Netは異なる地域ブロック（area01=関東、area03=近畿など）を
      // 1回で送ると先頭ブロックしか検索へ反映しないため、地域ごとに検索して結果を合流する。
      const automationSets =
        requiresBrowserAutomation && areaNames.length > 1
          ? areaNames.map((areaName) =>
              matchedOptionsPerFrame.map((frameOptions) =>
                frameOptions.filter(
                  (option) => !/^area\d+$/.test(option.name) || option.name === areaName
                )
              )
            )
          : [matchedOptionsPerFrame]
      const combinedLinks = new Map<string, { url: string; text: string }>()
      const combinedHtml: string[] = []
      const combinedText: string[] = []

      for (let setIndex = 0; setIndex < automationSets.length; setIndex++) {
        const optionSet = automationSets[setIndex]
        if (automationSets.length > 1) {
          onProgress(`Kei-Netの地域条件を分割して検索しています（${setIndex + 1}/${automationSets.length}地域）…`)
        }
        const automated = await submitFormByAutomation(formPageUrl, optionSet, onProgress)
        const expectedCheckedCount = new Set(
          optionSet.flat().map((option) => `${option.name}\u0000${option.value}`)
        ).size
        if (automated.checkedCount !== expectedCheckedCount) {
          throw new ScrapeError(
            `ブラウザ上で検索条件をすべて選択できませんでした（${automated.checkedCount}/${expectedCheckedCount}件）。`
          )
        }
        if (
          requiresBrowserAutomation &&
          !/\/search\/option_result(?:[/?#]|$)/.test(automated.finalUrl)
        ) {
          throw new ScrapeError(
            `Kei-Netの検索結果ページへ遷移できませんでした（現在のURL: ${automated.finalUrl}）。`
          )
        }
        const automatedLinks = requiresBrowserAutomation
          ? extractKeinetUniversityLinks(automated.html, automated.finalUrl, MAX_RESULT_LINKS + 1)
          : extractInternalLinks(
              automated.html,
              automated.finalUrl,
              RESULT_LIST_LINK_KEYWORDS,
              MAX_RESULT_LINKS + 1
            )
        automatedLinks.forEach((link) => combinedLinks.set(link.url, link))
        combinedHtml.push(automated.html)
        combinedText.push(automated.text)
        resultsPage = {
          url: formPageUrl,
          html: combinedHtml.join('\n'),
          text: combinedText.join('\n'),
          finalUrl: automated.finalUrl
        }
        logs.push({
          取得日時: nowStr(),
          URL: automated.finalUrl,
          ステータス: requiresBrowserAutomation ? '成功' : '警告',
          詳細: requiresBrowserAutomation
            ? `Kei-Net上で${automated.checkedCount}件の条件を実際に選択し、検索結果ページへの遷移を確認しました${automationSets.length > 1 ? `（地域検索${setIndex + 1}/${automationSets.length}）` : ''}。`
            : '素のHTTP送信では検索結果を取得できなかったため、ブラウザでの操作（チェック・送信）に切り替えました。'
        })
      }
      resultLinks = [...combinedLinks.values()]
    } catch (e) {
      if (requiresBrowserAutomation) {
        if (e instanceof ScrapeError) throw e
        throw new ScrapeError(
          `Kei-Netのブラウザ検索に失敗しました: ${e instanceof Error ? e.message : String(e)}`
        )
      }
      // 一般サイトのブラウザ送信失敗は、下の既存エラーで報告する。
    }
  }

  if (resultLinks.length === 0) {
    const sparse = isSparseContent(resultsPage.text)
    throw new ScrapeError(
      sparse
        ? `検索は送信できましたが、結果ページの本文がほとんど空でした。対象サイトが本アプリからの検索送信に対応していない可能性があります（結果ページURL: ${resultsPage.finalUrl}）。`
        : `検索結果ページから、大学・学部等へのリンクを検出できませんでした（結果ページURL: ${resultsPage.finalUrl}）。` +
          (requiresBrowserAutomation
            ? `Kei-Net結果DOMの候補：${diagnoseKeinetResultLinks(resultsPage.html)}`
            : '該当する検索結果が0件だった可能性があります。')
    )
  }

  const truncatedLinks = resultLinks.slice(0, MAX_RESULT_LINKS)
  if (resultLinks.length > MAX_RESULT_LINKS) {
    logs.push({
      取得日時: nowStr(),
      URL: resultsPage.finalUrl,
      ステータス: '警告',
      詳細: `検索結果のリンクが多数見つかったため、上限${MAX_RESULT_LINKS}件までを巡回対象としました（${resultLinks.length}件中）。`
    })
  }

  onProgress(
    `検索結果ページから${truncatedLinks.length}件のリンクを検出しました。それぞれの大学・学部ページを巡回します…`
  )

  const allPages: CrawledPage[] = []
  for (let i = 0; i < truncatedLinks.length; i++) {
    const link = truncatedLinks[i]
    onProgress(`【検索結果 ${i + 1}/${truncatedLinks.length}件目】ページを取得中: ${link.url}`)
    try {
      const pages = await crawlDepartmentPages(link.url, onProgress, logs)
      allPages.push(...pages)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      onProgress(`【検索結果 ${i + 1}/${truncatedLinks.length}件目】取得に失敗しました: ${message}`)
    }
  }

  if (allPages.length === 0) {
    throw new ScrapeError(
      `検索結果として見つかったリンク（${truncatedLinks.length}件）のページをすべて取得できませんでした。`
    )
  }

  if (unmatchedSummaries.length > 0) {
    onProgress(
      `注意：一部の条件が対象サイトの選択肢と一致しませんでした（${unmatchedSummaries.join('／')}）。検索結果・取得ログをご確認ください。`
    )
  }

  const selectedFieldLabels = matchedOptionsPerFrame
    .flat()
    .filter((option) => /chk_(?:field|small_syscode)|field_code|small_syscode/.test(option.name))
    .map((option) => option.label)
  return buildRowsAndWriteExcel(
    allPages,
    logs,
    onProgress,
    resultsPage.finalUrl,
    selectedFieldLabels
  )
}

export { ScrapeError }
