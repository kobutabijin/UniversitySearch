// scraper.tsの精度改善（Cookieジャー・手動リダイレクト追跡・空ページ検出）を
// ローカルテストサーバー（local-test-server.mjs）に対して直接検証するテスト。
// 河合塾Kei-Netの検索結果ページ（option_result）を実際にテストしたところ、
// ブラウザでの検索フォーム送信によるセッション情報がないとURL直接アクセスでは
// 本文がほぼ空で返ってくることが判明したため、その状況を正しく検出できること
// （isSparseContent）、および簡易なCookieベースのセッション制御には対応できる
// こと（createCookieJar・fetchPageTextでのリダイレクト追跡）を検証する。
import { fetchPageText, isAllowedByRobots, isSparseContent, createCookieJar } from '../src/main/scraper'

function assert(cond: boolean, label: string): void {
  if (!cond) throw new Error(`FAILED: ${label}`)
  console.log(`OK: ${label}`)
}

const port = process.env.TEST_SERVER_PORT || 8123
const base = `http://127.0.0.1:${port}`

async function main(): Promise<void> {
  // --- robots.txt確認・基本的な取得 ---
  assert(await isAllowedByRobots(`${base}/dept`), 'テストサーバーのrobots.txtでアクセスが許可される')
  const deptPage = await fetchPageText(`${base}/dept`)
  assert(deptPage.text.length > 0, '通常ページの本文を取得できる')

  // --- 空ページ（検索結果ページ等）の検出 ---
  const sparsePage = await fetchPageText(`${base}/uniE-search-result`)
  assert(
    isSparseContent(sparsePage.text),
    '検索結果ページ的な空のページはisSparseContentでtrueと判定される'
  )

  const normalPage = await fetchPageText(`${base}/dept-fac-eng-cs`)
  assert(
    !isSparseContent(normalPage.text),
    '通常の学科詳細ページはisSparseContentでfalseと判定される（本文が十分にある）'
  )

  // --- Cookieジャー・手動リダイレクト追跡 ---
  // Cookieジャーなし（毎回新規リクエスト扱い）の場合、リダイレクト先の
  // /uniD-gate にはCookieが付かないため、セッションなし扱いのページが返る。
  const withoutJar = await fetchPageText(`${base}/uniD-top`)
  assert(
    withoutJar.finalUrl.endsWith('/uniD-gate'),
    'リダイレクト先の最終URLが正しく記録される（finalUrl）'
  )
  assert(
    isSparseContent(withoutJar.text),
    'Cookieジャーを渡さない場合はセッションなし扱いの空ページが返る（前提条件の確認）'
  )

  // Cookieジャーを渡すと、初回アクセスで発行されたCookieがリダイレクト先への
  // リクエストにも引き継がれ、実際の学科情報を取得できる。
  const jar = createCookieJar()
  const withJar = await fetchPageText(`${base}/uniD-top`, jar)
  assert(
    !isSparseContent(withJar.text),
    'Cookieジャーを渡すとリダイレクト後のページでも実際の内容が取得できる（Cookie引き継ぎの検証）'
  )
  assert(
    withJar.text.includes('データサイエンス学科'),
    'Cookieジャーを使った取得で実際の学科名が本文に含まれる'
  )

  console.log(
    'OK: scraper.tsの精度改善（空ページ検出・Cookieジャー・リダイレクト追跡）はすべてのケースで正しく動作しました'
  )
}

main().catch((e) => {
  console.error('SCRAPER TEST FAILED:', e)
  process.exit(1)
})
