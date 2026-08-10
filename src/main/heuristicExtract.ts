import * as cheerio from 'cheerio'
import { isText, type Element } from 'domhandler'

/**
 * AI APIキーを使わずに、HTMLの構造とキーワードの近接関係から
 * 学科詳細の情報を推定抽出するルールベースのロジック。
 *
 * AIによる抽出に比べて精度は落ちるため、抽出結果には必ず
 * 「取得日時」「情報元URL」を添えて、利用者に一次情報での確認を
 * 促す設計にしている（企画書の非機能要件を参照）。
 */

export interface DepartmentDetailItem {
  学部: string
  学科名: string
  研究内容: string
  身につく力: string
  進路: string
  人気度: string
  特徴: string
  場所: string
}

export interface HeadingSection {
  heading: string
  level: number
  body: string
}

const UNIVERSITY_NAME_PATTERN = /(?:[^\s、。・「」（）()【】0-9]{2,20}?(?:大学院大学|大学校|短期大学|大学))/
const ADDRESS_PATTERN =
  /(?:〒\s*\d{3}-?\d{4}\s*)?(北海道|青森県|岩手県|宮城県|秋田県|山形県|福島県|茨城県|栃木県|群馬県|埼玉県|千葉県|東京都|神奈川県|新潟県|富山県|石川県|福井県|山梨県|長野県|岐阜県|静岡県|愛知県|三重県|滋賀県|京都府|大阪府|兵庫県|奈良県|和歌山県|鳥取県|島根県|岡山県|広島県|山口県|徳島県|香川県|愛媛県|高知県|福岡県|佐賀県|長崎県|熊本県|大分県|宮崎県|鹿児島県|沖縄県)[^\s、。]{0,20}/
// 見出しから「学科名らしき部分」だけを切り出すための厳しめのパターン。
// 学科・専攻・コース・専修・課程の各表記に対応する。プレフィックスの文字クラスからは
// 句読点・記号類を除外し、「オープンキャンパス！学科相談コーナー」のような
// 案内文の一部を学科名として誤抽出しないようにしている。
const DEPARTMENT_NAME_PATTERN =
  /[^\s、。「」（）()【】!！?？:：;；&＆*＊'"0-9]{1,20}(?:学科|専攻|コース|専修|課程)/
const GENERIC_DEPARTMENT_NAME_PATTERN =
  /^(?:教育|学士|修士|博士|教職|専門|一貫|カリキュラム|履修)(?:課程|コース)$/
// 見出し自体が学科紹介ではなく、案内・ナビゲーション文言である可能性が高いものを除外する。
const NEGATIVE_HEADING_PATTERN =
  /募集|お問い?合わせ|こちら|詳しくは|一覧に戻る|トップページ|サイトマップ|キャンパスマップ|よくある質問|Q&A|ニュース|新着|イベント情報|オープンキャンパス|資料請求|入試情報|出願/

function uniqBy<T>(items: T[], keyFn: (item: T) => string): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const item of items) {
    const key = keyFn(item)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

// -------------------- 学科詳細（機能3） --------------------

const HEADING_LEVEL: Record<string, number> = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6, dt: 6 }

// ページのデコレーション要素（広告・パンくず等）を除去する。
// 住所推定（guessPageAddress）はこれらを除去する前のテキストに対して行うため、
// フッターに書かれがちな所在地情報を失わずに済む。
const NOISE_SELECTOR =
  'script, style, noscript, svg, iframe, form, ' +
  '[class*="cookie" i], [id*="cookie" i], [class*="pagination" i], [class*="breadcrumb" i], ' +
  '[class*="sidebar" i], [class*="gnav" i], [class*="global-nav" i], [class*="ad-" i]'

// <nav>/<header>/<footer>/<aside>はサイト全体のナビゲーションに使われる一方、
// 「学科カード」のように見出し1つだけを軽く包むラッパーとしても使われることが多い。
// リンク数が多い（＝メニューらしい）場合のみサイト共通のナビ・チェコレーションと
// みなして除去し、リンクが少ない場合はコンテンツの一部として残す。
const CHROME_LIKE_TAGS = ['nav', 'header', 'footer', 'aside']
const CHROME_LINK_THRESHOLD = 3

function removeSiteChrome($: cheerio.CheerioAPI): void {
  CHROME_LIKE_TAGS.forEach((tag) => {
    $(tag).each((_, el) => {
      if ($(el).find('a').length >= CHROME_LINK_THRESHOLD) {
        $(el).remove()
      }
    })
  })
}

/** 要素の「直接の子」テキストノードのみを結合して返す（子孫要素のテキストは含めない）。 */
function ownText($: cheerio.CheerioAPI, el: Element): string {
  return $(el)
    .contents()
    .filter((_, node) => isText(node))
    .text()
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * HTMLを「見出し」と「本文テキスト」のブロック列に分解し、見出しごとに
 * アウトライン構造（次に同レベル以下の見出しが現れるまで）で本文をまとめる。
 *
 * 従来は見出し要素の直接の兄弟要素だけを本文として拾っていたため、
 * 「見出しと本文が別々のラッパーdivに入っている」ような一般的なレイアウト
 * （例：<article><header><h3>学科名</h3></header><div class="body"><p>...</p></div></article>）
 * では本文を取得できない、という精度上の問題があった。
 * 本実装では文書順（DOM順）でブロックを走査し、見出しの兄弟かどうかに関係なく
 * 「次の同格以上の見出しが出てくるまで」を本文として扱うことで、この問題を解消している。
 */
export function extractHeadingSections(html: string): HeadingSection[] {
  const $ = cheerio.load(html)
  $(NOISE_SELECTOR).remove()
  removeSiteChrome($)

  type Block =
    | { type: 'heading'; level: number; text: string }
    | { type: 'text'; text: string }
  const blocks: Block[] = []
  const consumed = new Set<Element>()

  $('body *').each((_, el) => {
    if (consumed.has(el)) return
    const tag = el.type === 'tag' ? el.tagName.toLowerCase() : ''
    const level = HEADING_LEVEL[tag]
    if (level) {
      const text = $(el).text().replace(/\s+/g, ' ').trim()
      // 見出し内の子孫要素は既にここでテキストを回収済みのため、
      // 二重にテキストブロックとして拾わないよう「消費済み」にする。
      $(el)
        .find('*')
        .each((_, child) => {
          consumed.add(child)
        })
      if (text && text.length <= 80) blocks.push({ type: 'heading', level, text })
      return
    }
    const text = ownText($, el)
    if (text) blocks.push({ type: 'text', text })
  })

  const sections: HeadingSection[] = []
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (b.type !== 'heading') continue
    let body = ''
    for (let j = i + 1; j < blocks.length; j++) {
      const nb = blocks[j]
      if (nb.type === 'heading' && nb.level <= b.level) break
      body += (body ? ' ' : '') + nb.text
      if (body.length > 2000) break
    }
    sections.push({ heading: b.text, level: b.level, body: body.slice(0, 2000) })
  }
  return sections
}

/** 句点・感嘆符・疑問符の直後で文を区切る（日本語の簡易センテンス分割）。 */
function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[。！？])/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * キーワードにマッチした文を起点に、1〜2文をまとめて返す。
 * 固定文字数での切り出し（旧実装）は文の途中で千切れて読みにくくなりがちだったため、
 * 文単位で抜き出すことで自然な日本語のまま要約に使えるようにしている。
 */
function pickSentencesNear(text: string, pattern: RegExp, maxSentences = 2, maxLen = 160): string {
  const sentences = splitSentences(text)
  const idx = sentences.findIndex((s) => pattern.test(s))
  if (idx === -1) return ''
  let picked = sentences.slice(idx, idx + maxSentences).join('')
  if (picked.length > maxLen) picked = `${picked.slice(0, maxLen).trim()}…`
  return picked
}

/** 住所文字列の末尾に付きがちな丁寧語・助動詞を取り除く。 */
function cleanAddress(raw: string): string {
  return raw.replace(/(です|でした|ます|だ|である)$/, '').trim()
}

function extractAddress(text: string): string {
  const m = text.match(ADDRESS_PATTERN)
  return m ? cleanAddress(m[0]) : ''
}

export function extractDepartmentDetailsHeuristic(sections: HeadingSection[]): DepartmentDetailItem[] {
  const items: DepartmentDetailItem[] = []

  for (const sec of sections) {
    if (sec.body.length === 0) continue
    if (NEGATIVE_HEADING_PATTERN.test(sec.heading)) continue
    const nameMatch = sec.heading.match(DEPARTMENT_NAME_PATTERN)
    if (!nameMatch) continue
    if (GENERIC_DEPARTMENT_NAME_PATTERN.test(nameMatch[0])) continue

    // 見出し自体にも「〇〇学科の学び」のようにキーワードが含まれることがあるため、
    // 見出し＋本文を対象にスニペットを探す。
    const combinedText = `${sec.heading} ${sec.body}`
    const 研究内容 =
      pickSentencesNear(combinedText, /研究|専門分野|学び|学ぶ|カリキュラム|学習内容/) ||
      splitSentences(sec.body)[0] ||
      sec.body.slice(0, 140)
    const 身につく力 = pickSentencesNear(combinedText, /身につく|習得|能力|スキル|力を養|養成|磨く/)
    const 特徴 = pickSentencesNear(combinedText, /特徴|特色|ポイント|強み|魅力/)
    const 進路 = pickSentencesNear(combinedText, /進路|就職|進学|資格|活躍|卒業後/)
    const 人気度 = pickSentencesNear(combinedText, /倍率|志願者|人気|定員|合格者/)
    const 場所 = extractAddress(combinedText)

    items.push({
      学部: '',
      学科名: nameMatch[0],
      研究内容,
      身につく力,
      進路,
      人気度,
      特徴,
      場所
    })
  }

  // 同一学科が複数の見出し（例：概要見出しと詳細見出し）から重複して抽出された場合は、
  // 文書順で先に現れたもの（通常はより広い範囲の本文を含む＝情報量が多い）を優先する。
  return uniqBy(items, (i) => i.学科名)
}

function normalizeKeinetFacultyName(raw: string): string {
  const name = raw.replace(/\s+/g, '').trim()
  if (!name) return ''
  return /学部|学院|研究科$/.test(name) ? name : `${name}学部`
}

function splitKeinetDepartmentNames(raw: string): string[] {
  return raw
    .replace(/\(\s*\d+\s*\)/g, '')
    .split(/[、，,]/)
    .map((name) => name.replace(/\s+/g, ' ').trim())
    .filter((name) => name.length > 0 && !/^(?:次へ|学科（入学定員）)$/.test(name))
}

/**
 * Kei-Net大学個別ページの「設置学部・学科一覧」を構造的に抽出する。
 * 同ページは学科名を見出しではなくtableまたはdt/ddで表現するため、
 * 通常の見出し抽出だけでは0件になる。
 */
export function extractKeinetDepartmentDetails(html: string): DepartmentDetailItem[] {
  const $ = cheerio.load(html)
  const facultyDescriptions = new Map<string, string>()
  const descriptionList = $('#anchor03').nextAll('dl').first()
  descriptionList.children('dt').each((_, dt) => {
    const faculty = normalizeKeinetFacultyName($(dt).text())
    const description = $(dt).next('dd').text().replace(/\s+/g, ' ').trim()
    if (faculty && description) facultyDescriptions.set(faculty, description)
  })

  const pairs: Array<{ faculty: string; names: string[] }> = []
  $('table').each((_, table) => {
    const headers = $(table)
      .find('thead th')
      .map((__, th) => $(th).text().replace(/\s+/g, '').trim())
      .get()
    if (!headers.some((header) => header === '学部') || !headers.some((header) => /学科/.test(header))) {
      return
    }
    $(table)
      .find('tbody tr')
      .each((__, row) => {
        const cells = $(row).find('td')
        if (cells.length < 2) return
        const faculty = normalizeKeinetFacultyName(cells.eq(0).text())
        const names = splitKeinetDepartmentNames(cells.eq(1).text())
        if (faculty && names.length > 0) pairs.push({ faculty, names })
      })
  })

  $('#link01 + ul.kn-list > li').each((_, row) => {
    const faculty = normalizeKeinetFacultyName($(row).find('dt.title').first().text())
    const names = splitKeinetDepartmentNames($(row).find('dd.contents').first().text())
    if (faculty && names.length > 0) pairs.push({ faculty, names })
  })

  const items: DepartmentDetailItem[] = []
  for (const pair of pairs) {
    const description = facultyDescriptions.get(pair.faculty) ?? ''
    const detailedNames = Array.from(
      description.matchAll(/■\s*([^■【】]{1,30}(?:学科|課程|コース|専攻))/g),
      (match) => match[1].trim()
    )
    const research =
      pickSentencesNear(description, /研究|専門|学び|学ぶ|カリキュラム|教育/) ||
      splitSentences(description)[0] ||
      description.slice(0, 160)
    const skills = pickSentencesNear(
      description,
      /身につく|能力|資質|実践的|専門性|人材|養成|育成/
    )
    for (const originalName of pair.names) {
      const compactOriginal = originalName.replace(/\s+/g, '')
      const name =
        detailedNames.find((detailed) => {
          const compactDetailed = detailed.replace(/\s+/g, '')
          const base = compactDetailed.replace(/(?:学科|課程|コース|専攻)$/, '')
          return base === compactOriginal || compactDetailed === compactOriginal
        }) ?? originalName
      items.push({
        学部: pair.faculty,
        学科名: name,
        研究内容: research,
        身につく力: skills,
        進路: '',
        人気度: '',
        特徴: description.slice(0, 300),
        場所: ''
      })
    }
  }
  return uniqBy(items, (item) => `${item.学部}|${item.学科名}`)
}

// -------------------- 学科カテゴリ分類（機能3・簡易ルールベース） --------------------

// 学科名・学部名に含まれるキーワードから、大まかな系統（カテゴリ）に分類する。
// AI APIキーを使わないため意味的な分類はできず、あくまでキーワード一致による
// 簡易的な仕分けである点に留意（判定できない場合は「その他」に分類する）。
const CATEGORY_KEYWORDS: Array<{ category: string; pattern: RegExp }> = [
  {
    category: '情報・工学系',
    pattern: /情報|工学|システム|機械|電気|電子|建築|土木|材料|ロボット|通信|エネルギー|航空|機構/
  },
  { category: '理学系', pattern: /理学|数学|物理|化学|生物学|地学|地球科学/ },
  { category: '経済・経営・商学系', pattern: /経済|経営|商学|会計|ファイナンス|マーケティング/ },
  { category: '法学・政治・国際系', pattern: /法学|法律|政治|国際関係|国際教養|国際学/ },
  {
    category: '人文・教育系',
    pattern: /文学|心理|教育|歴史|哲学|言語|外国語|日本語|社会学|人間科学/
  },
  {
    category: '医療・看護・保健系',
    pattern: /医学|看護|保健|薬学|歯学|リハビリ|栄養|臨床/
  },
  { category: '農学・生命科学系', pattern: /農学|生命科学|獣医|水産|環境科学|バイオ/ },
  { category: '芸術・デザイン系', pattern: /芸術|デザイン|音楽|美術|造形/ },
  { category: 'スポーツ・健康系', pattern: /スポーツ|体育|健康科学/ }
]

export function categorizeDepartment(departmentName: string, facultyName = ''): string {
  const haystack = `${departmentName} ${facultyName}`
  for (const { category, pattern } of CATEGORY_KEYWORDS) {
    if (pattern.test(haystack)) return category
  }
  return 'その他'
}

// -------------------- 大学名・所在地の推定 --------------------

/**
 * ページのタイトルや見出しから大学名らしき文字列を推定する。
 * fetchPageText() が返すテキストは先頭に「【タイトル】...」を含むため、
 * それを含めて渡すと精度が上がる（渡さなくても本文から拾える場合がある）。
 */
export function guessUniversityName(text: string): string {
  const titleMatch = text.match(/【タイトル】([^\n]*)/)
  const titleText = titleMatch ? titleMatch[1] : ''
  const fromTitle = titleText.match(UNIVERSITY_NAME_PATTERN)
  if (fromTitle) return fromTitle[0]
  const fromBody = text.match(UNIVERSITY_NAME_PATTERN)
  return fromBody ? fromBody[0] : ''
}

/**
 * ページ全体のテキスト（フッター・ナビ等を含む、fetchPageText()が返す生のテキスト）から
 * 住所らしき文字列を推定する。学科紹介ページ自体には住所が書かれていないことが多いが、
 * サイト共通のフッターに大学本部・キャンパスの住所が載っているケースは多いため、
 * extractHeadingSections()側では除去してしまうフッター等も含めた「ページ全体のテキスト」を
 * 別途この関数に渡すことで、フォールバック用の住所ヒントとして利用できるようにしている。
 */
export function guessPageAddress(text: string): string {
  return extractAddress(text)
}
