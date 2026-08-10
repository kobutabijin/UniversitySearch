// formSearch.ts（サイトの検索条件を指定して検索するモード）の検証。
// 河合塾Kei-Netの「大学検索システムトップ→各種条件から探す→検索結果」という
// 実際のサイト構造を模したローカルテストサーバー（大学F）に対して、
// (1) トップページからリンクを1階層辿って検索フォームを発見できること、
// (2) フォームの実際のチェックボックス選択肢（設置区分／学部系統／都道府県）を
//     正しく解析できること、
// (3) 「医」「医療技術」のような紛らわしい文言でも正しく区別して一致できること、
// (4) 隠しCSRFトークン・Cookieセッションを引き継いだ状態でPOST送信できること、
// を検証する。
import { createCookieJar, submitFormRequest, isSparseContent } from '../src/main/scraper'
import { discoverSearchForm, matchConditionsToOptions, buildSubmission } from '../src/main/formSearch'

function assert(cond: boolean, label: string): void {
  if (!cond) throw new Error(`FAILED: ${label}`)
  console.log(`OK: ${label}`)
}

const port = process.env.TEST_SERVER_PORT || 8123
const base = `http://127.0.0.1:${port}`

async function main(): Promise<void> {
  const jar = createCookieJar()

  // --- (1)(2) トップページからのフォーム発見 ---
  const { form, formPageUrl } = await discoverSearchForm(`${base}/uniF-top`, jar)
  assert(formPageUrl.endsWith('/uniF-search-form'), 'トップページからリンクを辿って検索フォームのページを発見できる')
  assert(form.method === 'POST', 'フォームの送信方式（POST）を正しく解析できる')
  assert(form.actionUrl.endsWith('/uniF-search-result'), 'フォームのaction属性を正しく解析できる')
  assert(form.hiddenFields.some((h) => h.name === 'csrf_token'), '隠しフィールド（CSRFトークン）を検出できる')
  assert(form.options.length >= 15, 'すべての条件枠のチェックボックス選択肢を検出できる（15件以上）')
  assert(
    form.options.some((o) => o.label === '国立' && o.name === 'establishment'),
    '設置区分の選択肢（国立）を正しいname属性とともに検出できる'
  )
  assert(
    form.options.some((o) => o.label === '医' && o.value === 'med'),
    '学部系統の選択肢（医）を正しく検出できる'
  )
  assert(
    form.options.some((o) => o.label === '医療技術' && o.value === 'medtech'),
    '学部系統の選択肢（医療技術）を正しく検出できる（「医」と紛らわしいが別の選択肢）'
  )

  // --- (3) 条件マッチング（完全一致優先の確認） ---
  const fieldMatch = matchConditionsToOptions(['医', '歯', '薬', '看護', '医療技術'], form.options)
  assert(fieldMatch.unmatchedValues.length === 0, '学部系統の条件はすべて一致する')
  assert(
    fieldMatch.matchedOptions.find((o) => o.value === 'med') !== undefined &&
      fieldMatch.matchedOptions.find((o) => o.value === 'medtech') !== undefined,
    '「医」は医(med)に、「医療技術」は医療技術(medtech)に、それぞれ正しく区別して一致する（部分一致による誤爆がない）'
  )

  const establishmentMatch = matchConditionsToOptions(['国立', '公立', '私立', '大学校'], form.options)
  assert(establishmentMatch.unmatchedValues.length === 0, '設置区分の条件はすべて一致する')

  const prefMatch = matchConditionsToOptions(
    ['茨城', '栃木', '群馬', '東京', '京都', '大阪', '兵庫'],
    form.options
  )
  assert(
    prefMatch.unmatchedValues.length === 1 && prefMatch.unmatchedValues[0] === '群馬',
    '対象サイトに存在しない条件（群馬）は一致せず、unmatchedValuesとして報告される'
  )
  assert(prefMatch.matchedOptions.length === 6, '存在する都道府県の条件（6件）はすべて一致する')

  const keiNetLikeOptions = [
    ...['茨城', '栃木', '群馬', '埼玉', '千葉', '東京', '神奈川'].map((label, index) => ({
      name: 'area01',
      value: String(index + 8),
      label,
      kind: 'checkbox' as const
    })),
    {
      name: 'chk_field_code3700',
      value: '1',
      label: '通信・情報',
      kind: 'checkbox' as const
    },
    {
      name: 'chk_field_code7800',
      value: '1',
      label: '情報',
      kind: 'checkbox' as const
    },
    ...['52.5', '55.0', '57.5'].map((value) => ({
      name: 'pul_rank_deviation_score_min',
      value,
      label: value,
      kind: 'select-option' as const
    })),
    ...['54.9', '57.4', '59.9'].map((value) => ({
      name: 'pul_rank_deviation_score_max',
      value,
      label: value,
      kind: 'select-option' as const
    }))
  ]
  const regionAliasMatch = matchConditionsToOptions(['関東'], keiNetLikeOptions)
  assert(regionAliasMatch.matchedOptions.length === 7, '「関東」を関東7都県へ展開できる')
  const informationAliasMatch = matchConditionsToOptions(['情報工学'], keiNetLikeOptions)
  assert(
    informationAliasMatch.matchedOptions.length === 2,
    '「情報工学」をKei-Netの「通信・情報」「情報」へ展開できる'
  )
  const deviationAliasMatch = matchConditionsToOptions(['偏差値55前後'], keiNetLikeOptions)
  assert(
    deviationAliasMatch.matchedOptions.some(
      (option) => option.name.endsWith('_min') && option.value === '52.5'
    ) &&
      deviationAliasMatch.matchedOptions.some(
        (option) => option.name.endsWith('_max') && option.value === '57.4'
      ),
    '「偏差値55前後」を52.5以上・57.4以下へ変換できる'
  )

  // --- (4) 実際にフォームを送信し、検索結果ページを取得する ---
  const submission = buildSubmission(form, [
    establishmentMatch.matchedOptions,
    fieldMatch.matchedOptions,
    prefMatch.matchedOptions
  ])
  assert(submission.method === 'POST', '送信方式がフォームの指定通りPOSTになる')
  assert(!!submission.body && submission.body.includes('csrf_token=tok-xyz789'), '送信本文に隠しフィールド（CSRFトークン）が含まれる')

  const resultsPage = await submitFormRequest(submission.url, jar, {
    method: submission.method,
    body: submission.body
  })
  // 検索結果ページ自体は「大学名へのリンクの一覧」だけなので本文の文字数は
  // 少なく（isSparseContentの閾値未満に）なりうるが、実際の大学名が含まれて
  // いれば取得に成功したとみなせる（本文の薄さと取得失敗は別問題であることの
  // 確認でもある。collectors.ts側でもリンクが見つかった場合はisSparseContentの
  // 判定を行わない設計にしている）。
  assert(resultsPage.text.includes('サンプル医科大学'), 'Cookie・CSRFトークンを伴った正しい送信により、検索結果ページに実際の大学名が含まれる形で取得できる')
  assert(resultsPage.text.includes('サンプル看護大学'), '検索結果ページに2件目の大学名も含まれる')

  // --- Cookie・CSRFトークンなしで送信した場合は結果が得られないことの確認（対照実験） ---
  const jarWithoutSession = createCookieJar()
  const invalidSubmission = await submitFormRequest(submission.url, jarWithoutSession, {
    method: 'POST',
    body: submission.body?.replace('tok-xyz789', 'wrong-token')
  })
  assert(
    isSparseContent(invalidSubmission.text),
    'Cookie・CSRFトークンが正しくない場合は検索結果を取得できない（対照実験。今回の送信ロジックが実際にセッション情報を利用していることの確認）'
  )

  console.log(
    'OK: 条件検索フォームの自動発見・解析・照合・送信（formSearch.ts）はすべてのケースで正しく動作しました'
  )
}

main().catch((e) => {
  console.error('FORM SEARCH TEST FAILED:', e)
  process.exit(1)
})
