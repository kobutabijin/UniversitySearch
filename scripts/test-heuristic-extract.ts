import {
  extractHeadingSections,
  extractDepartmentDetailsHeuristic,
  categorizeDepartment,
  guessUniversityName,
  guessPageAddress
} from '../src/main/heuristicExtract'

function assert(cond: boolean, label: string): void {
  if (!cond) throw new Error(`FAILED: ${label}`)
  console.log(`OK: ${label}`)
}

// --- 機能3: 見出し構造からの学科詳細抽出（見出しの直後に本文が同じ階層にある基本形） ---
const deptHtml = `
<html><body>
  <h2>情報工学科</h2>
  <p>AI・データサイエンス分野を中心に研究を行います。身につく力としてはプログラミングとデータ分析力です。企業連携PBLが特徴です。就職は大手IT企業への就職が中心で、大学院進学者も多くいます。倍率は例年2.3倍前後です。所在地は東京都新宿区西早稲田1-1-1です。</p>
  <h2>アクセス</h2>
  <p>最寄り駅から徒歩5分です。</p>
</body></html>
`
const sections = extractHeadingSections(deptHtml)
assert(sections.some((s) => s.heading === '情報工学科'), '見出し「情報工学科」を検出できる')

const deptItems = extractDepartmentDetailsHeuristic(sections)
assert(deptItems.length === 1, '学科詳細を1件抽出できる（「アクセス」は学科名として誤検出しない）')
assert(deptItems[0].学科名 === '情報工学科', '学科名が正しい')
assert(deptItems[0].研究内容.includes('研究'), '研究内容に「研究」を含む文が入る')
assert(deptItems[0].身につく力.length > 0, '身につく力が抽出される')
assert(deptItems[0].進路.length > 0, '進路が抽出される')
assert(deptItems[0].人気度.includes('倍率'), '人気度に倍率の記述が入る')
assert(deptItems[0].場所.includes('東京都'), '場所（住所）が抽出される')

// --- 見出しと本文が別々のラッパー要素に分かれた、実サイトでよくあるレイアウトへの対応 ---
// （<article><header><h3>見出し</h3></header><div>本文</div></article> のように、
// 見出しの「兄弟要素」を本文として拾う旧実装では本文を取得できなかった構造）
const nestedHtml = `
<html><body>
<article class="dept-card">
  <header class="card-head"><h3>環境デザイン学科</h3></header>
  <div class="card-body">
    <p>持続可能な都市設計について研究します。空間デザイン力を養成します。卒業後は建設・都市計画分野で活躍します。倍率は1.6倍です。</p>
  </div>
</article>
</body></html>
`
const nestedSections = extractHeadingSections(nestedHtml)
const nestedSection = nestedSections.find((s) => s.heading === '環境デザイン学科')
assert(!!nestedSection, '見出しと本文が別ラッパーに分かれた構造でも見出しを検出できる')
assert(
  !!nestedSection && nestedSection.body.includes('都市設計'),
  '見出しと本文が別ラッパーに分かれた構造でも本文を正しく取得できる（旧実装の既知の弱点の修正確認）'
)

const nestedItems = extractDepartmentDetailsHeuristic(nestedSections)
assert(nestedItems.length === 1, 'ネスト構造からも学科詳細を1件抽出できる')
assert(nestedItems[0].研究内容.includes('都市設計'), 'ネスト構造でも研究内容が抽出できる')
assert(nestedItems[0].身につく力.length > 0, 'ネスト構造でも身につく力が抽出できる')
assert(nestedItems[0].進路.length > 0, 'ネスト構造でも進路が抽出できる')
assert(nestedItems[0].人気度.includes('倍率'), 'ネスト構造でも人気度が抽出できる')

// --- 案内・ナビゲーション文言の見出しを学科として誤抽出しないことの確認 ---
const bogusHtml = `
<html><body>
<h2>オープンキャンパス開催中！学科相談コーナー</h2>
<p>入試や学科選びについて何でも相談できます。</p>
<h2>資料請求はこちら（学科別パンフレット）</h2>
<p>各学科のパンフレットを郵送します。</p>
</body></html>
`
const bogusSections = extractHeadingSections(bogusHtml)
const bogusItems = extractDepartmentDetailsHeuristic(bogusSections)
assert(bogusItems.length === 0, '案内・ナビゲーション文言の見出しは学科として誤抽出しない')

// --- スニペットが文単位で切り出され、単語の途中で千切れないことの確認 ---
const longHtml = `
<html><body>
<h2>宇宙工学科</h2>
<p>本学科では人工衛星やロケットの設計理論を基礎から学びます。研究室では実際に小型衛星の開発プロジェクトに参加できます。研究成果は国内外の学会でも発表されています。</p>
</body></html>
`
const longSections = extractHeadingSections(longHtml)
const longItems = extractDepartmentDetailsHeuristic(longSections)
assert(longItems.length === 1, '長文からも学科を抽出できる')
assert(
  longItems[0].研究内容.endsWith('。') || longItems[0].研究内容.endsWith('…'),
  '抽出したスニペットは文の区切りで終わる（固定文字数切り出しによる単語途中での千切れがない）'
)

// --- カテゴリ分類 ---
assert(categorizeDepartment('情報工学科', '工学部') === '情報・工学系', '情報工学科は情報・工学系に分類される')
assert(categorizeDepartment('経済学科', '経済学部') === '経済・経営・商学系', '経済学科は経済・経営・商学系に分類される')
assert(categorizeDepartment('日本文学科', '文学部') === '人文・教育系', '日本文学科は人文・教育系に分類される')
assert(categorizeDepartment('謎の学科', '') === 'その他', '判定できない学科は「その他」に分類される')

// --- 大学名の推定 ---
const titledText = '【タイトル】サンプル工業大学 工学部\n本文テキストです。'
assert(guessUniversityName(titledText) === 'サンプル工業大学', 'タイトルから大学名を推定できる')
assert(guessUniversityName('本文中に「サンプル工業大学」という記載がある場合') === 'サンプル工業大学', '本文からも大学名を推定できる')
assert(guessUniversityName('大学名らしき記載がない本文') === '', '該当がない場合は空文字を返す')

// --- 住所（ページ横断の場所ヒント）の推定 ---
// フッター等、学科ページ自体には出てこないことが多い情報のフォールバック元として使う想定。
const footerLikeText = 'ナビゲーション\n本文の内容です。\n〒169-8050 東京都新宿区西早稲田1-6-1\nCopyright (C) サンプル工業大学'
assert(guessPageAddress(footerLikeText).includes('東京都新宿区'), 'フッター相当のテキストから住所を推定できる')
assert(guessPageAddress('住所らしき記載がない本文') === '', '該当がない場合は空文字を返す（住所）')

console.log('OK: ヒューリスティック抽出（AI APIキー不要）はすべてのケースで正しく動作しました')
