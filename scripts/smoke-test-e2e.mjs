// 機能3の「複数URL指定 → 多階層のリンク巡回 → ヒューリスティック抽出（AI APIキー不要）
// → カテゴリ分け → Excel保存（カテゴリごとに別シート）」を、実際にHTTP経由で
// （localhostのテストサーバーに対して）最初から最後まで検証するスクリプト。
import { _electron as electron } from 'playwright'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'
import ExcelJS from 'exceljs'
import { spawn } from 'child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')
const resultsDir = path.join(projectRoot, '結果')
const PORT = 8123

if (fs.existsSync(resultsDir)) {
  fs.rmSync(resultsDir, { recursive: true, force: true })
}

function waitForServer(url, timeoutMs = 10000) {
  const start = Date.now()
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      fetch(url)
        .then(() => resolve())
        .catch(() => {
          if (Date.now() - start > timeoutMs) reject(new Error('test server did not start in time'))
          else setTimeout(tryOnce, 200)
        })
    }
    tryOnce()
  })
}

function readSheetRows(sheet) {
  const rows = []
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return
    rows.push({
      大学名: row.getCell(1).value,
      学部: row.getCell(2).value,
      学科名: row.getCell(3).value,
      研究内容: row.getCell(4).value,
      身につく力: row.getCell(5).value,
      進路: row.getCell(6).value,
      人気度: row.getCell(7).value,
      特徴: row.getCell(8).value,
      場所: row.getCell(9).value,
      勧め度: row.getCell(10).value,
      勧め度の理由: row.getCell(11).value
    })
  })
  return rows
}

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, 'local-test-server.mjs')], {
    env: { ...process.env, TEST_SERVER_PORT: String(PORT) },
    stdio: 'pipe'
  })
  server.stdout.on('data', (d) => process.stdout.write(`[test-server] ${d}`))
  server.stderr.on('data', (d) => process.stderr.write(`[test-server] ${d}`))

  await waitForServer(`http://127.0.0.1:${PORT}/dept`)
  console.log('OK: ローカルテストサーバーが起動しました')

  const app = await electron.launch({
    args: [path.join(projectRoot, 'out/main/index.js')],
    cwd: projectRoot,
    env: { ...process.env, NODE_ENV: 'production' }
  })
  app.process().stderr.on('data', (d) => process.stderr.write(`[main stderr] ${d}`))

  const window = await app.firstWindow()
  window.on('pageerror', (err) => console.log('[renderer pageerror]', String(err)))
  await window.waitForLoadState('domcontentloaded')

  try {
    // ---- 機能3: 複数URL（大学A・大学B）を指定して一括収集 ----
    const deptPanel = window.locator('section.panel', { hasText: '機能3' })

    // 1件目のURL欄に大学A、追加ボタンで2件目の欄を作って大学Bを入力する。
    // さらに3件目に「大学D」（Cookie＋リダイレクトが必要なページ）、
    // 4件目に「大学E」（河合塾Kei-Netの検索結果ページで実際に確認された、
    // セッション情報が必要で本文がほぼ空になるページを再現したもの）を追加し、
    // 複数URL中の1件が空・要注意な場合でも他のURLの処理に影響しないこと、
    // Cookie・リダイレクトが必要なページからも正しく情報を取得できることを検証する。
    await deptPanel.locator('#dd-url-0').fill(`http://127.0.0.1:${PORT}/dept`)
    await deptPanel.locator('button:has-text("＋ URLを追加")').click()
    await deptPanel.locator('#dd-url-1').fill(`http://127.0.0.1:${PORT}/uniB-top`)
    await deptPanel.locator('button:has-text("＋ URLを追加")').click()
    await deptPanel.locator('#dd-url-2').fill(`http://127.0.0.1:${PORT}/uniD-top`)
    await deptPanel.locator('button:has-text("＋ URLを追加")').click()
    await deptPanel.locator('#dd-url-3').fill(`http://127.0.0.1:${PORT}/uniE-search-result`)

    await deptPanel.locator('button.primary').click()
    await deptPanel.locator('.status').waitFor({ timeout: 30000 })
    const ddStatus = await deptPanel.locator('.status').textContent()
    console.log('機能3 status:', ddStatus)
    if (!ddStatus || !ddStatus.includes('結果フォルダに保存しました')) {
      throw new Error(`機能3が失敗しました: ${ddStatus}`)
    }

    const deptFiles = fs.readdirSync(resultsDir).filter((f) => f.startsWith('department_detail_'))
    if (deptFiles.length !== 1) throw new Error('学科詳細のExcelファイルが1件生成されていません')
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.readFile(path.join(resultsDir, deptFiles[0]))

    const sheetNames = wb.worksheets.map((s) => s.name)
    console.log('生成されたシート一覧:', sheetNames)

    // ---- 多階層の巡回（大学A・工学部→情報工学科/電気電子工学科、経済学部→経済学科） ----
    for (const expected of ['サマリー', '情報・工学系', '経済・経営・商学系', '取得ログ']) {
      if (!sheetNames.includes(expected)) {
        throw new Error(`期待するシート「${expected}」がありません（多階層の巡回・カテゴリ分けに失敗している可能性）`)
      }
    }

    // ---- 複数URL指定（大学B・人文系）が正しく別カテゴリの表として分かれているか ----
    const humanitiesSheetName = sheetNames.find((n) => n.includes('人文'))
    if (!humanitiesSheetName) {
      throw new Error('大学B（複数URL指定の2件目）の学科が人文系カテゴリの表として作成されていません')
    }

    const engSheet = wb.getWorksheet('情報・工学系')
    const engRows = readSheetRows(engSheet)
    const engNames = engRows.map((r) => r.学科名)
    console.log('情報・工学系カテゴリの学科:', engNames)
    if (!engNames.includes('情報工学科') || !engNames.includes('電気電子工学科')) {
      throw new Error('情報・工学系カテゴリに期待した学科（情報工学科・電気電子工学科）が含まれていません')
    }

    // ---- 重複統合（学部ページ上の簡易カード紹介と、学科自身の詳細ページの両方から
    // 同一学科が抽出されても、Excel上では1件に統合されているか） ----
    const csCount = engNames.filter((n) => n === '情報工学科').length
    const eeCount = engNames.filter((n) => n === '電気電子工学科').length
    if (csCount !== 1) {
      throw new Error(
        `情報工学科が重複して出力されています（${csCount}件）。学部ページの簡易カードと詳細ページの統合に問題がある可能性`
      )
    }
    if (eeCount !== 1) {
      throw new Error(
        `電気電子工学科が重複して出力されています（${eeCount}件）。学部ページの簡易カードと詳細ページの統合に問題がある可能性`
      )
    }

    const econSheet = wb.getWorksheet('経済・経営・商学系')
    const econRows = readSheetRows(econSheet)
    console.log('経済・経営・商学系カテゴリの学科:', econRows.map((r) => r.学科名))
    if (!econRows.some((r) => r.学科名 === '経済学科')) {
      throw new Error('経済・経営・商学系カテゴリに経済学科が含まれていません')
    }

    const humanitiesSheet = wb.getWorksheet(humanitiesSheetName)
    const humanitiesRows = readSheetRows(humanitiesSheet)
    console.log('人文系カテゴリの学科:', humanitiesRows.map((r) => r.学科名))
    if (!humanitiesRows.some((r) => r.学科名 === '日本文学科')) {
      throw new Error('人文系カテゴリに日本文学科（大学B・2件目のURL由来）が含まれていません')
    }

    // ---- 学部名の引き継ぎ（親ページの見出しから学部名ヒントを補完できているか） ----
    const csRow = engRows.find((r) => r.学科名 === '情報工学科')
    const eeRow = engRows.find((r) => r.学科名 === '電気電子工学科')
    if (!csRow || csRow.学部 !== '工学部') {
      throw new Error(`情報工学科の学部列が「工学部」になっていません（実際: ${csRow?.学部}）`)
    }
    if (!eeRow || eeRow.学部 !== '工学部') {
      throw new Error(`電気電子工学科の学部列が「工学部」になっていません（実際: ${eeRow?.学部}）`)
    }
    const jpLitRow = humanitiesRows.find((r) => r.学科名 === '日本文学科')
    if (!jpLitRow || jpLitRow.学部 !== '文学部') {
      throw new Error(`日本文学科の学部列が「文学部」になっていません（実際: ${jpLitRow?.学部}）`)
    }

    // ---- 重複統合が「情報量の多い方」を正しく残せているか
    // （学部ページの簡易カードは研究内容の一文のみで、身につく力・進路・人気度・特徴は
    // 空のはず。統合後に残っているのが detail ページ由来のリッチな内容であることを確認する） ----
    for (const [label, row] of [
      ['情報工学科', csRow],
      ['電気電子工学科', eeRow]
    ]) {
      if (!row.研究内容) throw new Error(`${label}の「研究内容」が空です`)
      if (!row.身につく力) throw new Error(`${label}の「身につく力」が空です（簡易カード側が残ってしまっている可能性）`)
      if (!row.進路) throw new Error(`${label}の「進路」が空です（簡易カード側が残ってしまっている可能性）`)
      if (!row.人気度) throw new Error(`${label}の「人気度」が空です（簡易カード側が残ってしまっている可能性）`)
    }

    // ---- 案内・ナビゲーション文言（オープンキャンパス等）が学科として誤抽出されていないか ----
    const allDeptNames = wb.worksheets
      .filter((s) => s.name !== 'サマリー' && s.name !== '取得ログ')
      .flatMap((s) => readSheetRows(s).map((r) => r.学科名))
    console.log('全カテゴリの学科名一覧:', allDeptNames)
    const bogusName = allDeptNames.find((n) => /オープンキャンパス|相談コーナー|資料請求/.test(n ?? ''))
    if (bogusName) {
      throw new Error(`案内文言が学科として誤抽出されています: 「${bogusName}」`)
    }

    // ---- 大学名の推定（複数URLそれぞれで正しい大学名が識別できているか） ----
    if (csRow.大学名 !== 'サンプル工業大学') {
      throw new Error(`情報工学科の大学名が「サンプル工業大学」になっていません（実際: ${csRow.大学名}）`)
    }
    if (jpLitRow.大学名 !== 'サンプル国際大学') {
      throw new Error(`日本文学科の大学名が「サンプル国際大学」になっていません（実際: ${jpLitRow.大学名}）`)
    }

    // ---- 新規追加項目（身につく力・進路・場所・勧め度・勧め度の理由）が埋まっているか ----
    for (const [label, row] of [
      ['情報工学科', csRow],
      ['日本文学科', jpLitRow]
    ]) {
      if (!row.身につく力) throw new Error(`${label}の「身につく力」が空です`)
      if (!row.進路) throw new Error(`${label}の「進路」が空です`)
      if (!row.場所) throw new Error(`${label}の「場所」が空です`)
      if (!row.勧め度) throw new Error(`${label}の「勧め度」が空です`)
      if (!row.勧め度の理由) throw new Error(`${label}の「勧め度の理由」が空です`)
    }
    console.log('情報工学科の勧め度:', csRow.勧め度, '/ 理由:', csRow.勧め度の理由)
    console.log('日本文学科の勧め度:', jpLitRow.勧め度, '/ 理由:', jpLitRow.勧め度の理由)

    // ---- 精度改善：Cookie＋リダイレクトが必要なページ（大学D）から
    // 正しく学科情報を取得できているか ----
    if (!allDeptNames.includes('データサイエンス学科')) {
      throw new Error(
        '大学D（Cookie発行→リダイレクト後のページ）からデータサイエンス学科が取得できていません（Cookieジャー・リダイレクト追跡に問題がある可能性）'
      )
    }
    console.log('OK: Cookie＋リダイレクトが必要なページ（大学D）からも学科情報を取得できました')

    // ---- 精度改善：検索結果ページ的な空のページ（大学E）を「警告」として
    // 明確に検出できているか（河合塾Kei-Netの検索結果ページを直接URL指定した際に
    // 実際に確認された現象の再現） ----
    const logSheet = wb.getWorksheet('取得ログ')
    const logRows = []
    logSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return
      logRows.push({
        URL: row.getCell(2).value,
        ステータス: row.getCell(3).value,
        詳細: row.getCell(4).value
      })
    })
    const warningRow = logRows.find(
      (r) => typeof r.URL === 'string' && r.URL.includes('uniE-search-result')
    )
    if (!warningRow) {
      throw new Error('大学E（空の検索結果ページ）の取得ログが見つかりません')
    }
    if (warningRow.ステータス !== '警告') {
      throw new Error(
        `大学Eの取得ログのステータスが「警告」になっていません（実際: ${warningRow.ステータス}）。本文がほぼ空のページを「成功」として黙って扱ってしまっている可能性`
      )
    }
    if (!warningRow.詳細 || !warningRow.詳細.includes('本文がほとんど空')) {
      throw new Error('大学Eの取得ログの詳細に、空ページである旨の説明が含まれていません')
    }
    console.log('OK: 検索結果ページ的な空のページ（大学E）は「警告」として明確に検出されました')
    console.log('取得ログの警告内容:', warningRow.詳細)

    // 大学Eからは学科情報が抽出されないはず（案内文言等を誤って学科として拾っていないか）
    if (allDeptNames.some((n) => typeof n === 'string' && /検索結果|お待ちください/.test(n))) {
      throw new Error('空の検索結果ページ（大学E）から誤って学科名が抽出されています')
    }

    console.log(
      'OK: 機能3（複数URL指定・多階層巡回・カテゴリ別シート・勧め度算出込みの実際のHTTP取得→Excel保存）は正しく動作しました'
    )

    // ---- 機能3（条件検索モード）：サイトの検索フォームへ自動入力して送信し、
    // 検索結果ページに含まれる大学へのリンクを巡回して学科詳細をまとめる機能の検証 ----
    const filesBeforeConditionSearch = new Set(fs.readdirSync(resultsDir))

    await deptPanel.locator('label:has-text("サイトの検索条件を指定")').click()
    await deptPanel.locator('#dd-site-url').fill(`http://127.0.0.1:${PORT}/uniF-top`)
    await deptPanel.locator('#dd-frame-0').fill('国立、公立、私立、大学校')
    await deptPanel.locator('button:has-text("＋ 条件を追加")').click()
    await deptPanel.locator('#dd-frame-1').fill('医、歯、薬、看護、医療技術')
    await deptPanel.locator('button:has-text("＋ 条件を追加")').click()
    // 「群馬」は大学Fのテストフォームの都道府県選択肢に存在しないため、
    // 一致しなかった条件として取得ログに明記されることをあわせて検証する。
    await deptPanel.locator('#dd-frame-2').fill('茨城、栃木、群馬、東京、京都、大阪、兵庫')

    await deptPanel.locator('button.primary').click()
    await deptPanel.locator('.status').waitFor({ timeout: 30000 })
    const conditionStatus = await deptPanel.locator('.status').textContent()
    console.log('機能3（条件検索モード） status:', conditionStatus)
    if (!conditionStatus || !conditionStatus.includes('結果フォルダに保存しました')) {
      throw new Error(`機能3（条件検索モード）が失敗しました: ${conditionStatus}`)
    }

    const filesAfterConditionSearch = fs.readdirSync(resultsDir)
    const newDeptFile = filesAfterConditionSearch.find(
      (f) => f.startsWith('department_detail_') && !filesBeforeConditionSearch.has(f)
    )
    if (!newDeptFile) throw new Error('条件検索モードで新しいExcelファイルが生成されていません')
    const condWb = new ExcelJS.Workbook()
    await condWb.xlsx.readFile(path.join(resultsDir, newDeptFile))
    const condSheetNames = condWb.worksheets.map((s) => s.name)
    console.log('条件検索モードで生成されたシート一覧:', condSheetNames)

    const condMedicalSheetName = condSheetNames.find((n) => n.includes('医療'))
    if (!condMedicalSheetName) {
      throw new Error('条件検索モードの結果に医療・看護・保健系カテゴリの表が作成されていません')
    }
    const condMedicalRows = readSheetRows(condWb.getWorksheet(condMedicalSheetName))
    const condDeptNames = condMedicalRows.map((r) => r.学科名)
    console.log('条件検索モードで検出された学科（医療系）:', condDeptNames)
    if (!condDeptNames.includes('医学科')) {
      throw new Error(
        '条件検索モードの検索結果（サンプル医科大学）から医学科が取得できていません（検索フォームの自動送信に問題がある可能性）'
      )
    }
    if (!condDeptNames.includes('看護学科')) {
      throw new Error(
        '条件検索モードの検索結果（サンプル看護大学）から看護学科が取得できていません（検索結果ページのリンク巡回に問題がある可能性）'
      )
    }
    const medRow = condMedicalRows.find((r) => r.学科名 === '医学科')
    if (!medRow || medRow.大学名 !== 'サンプル医科大学') {
      throw new Error(`医学科の大学名が「サンプル医科大学」になっていません（実際: ${medRow?.大学名}）`)
    }
    console.log('OK: 条件検索モードで検索フォームへ自動入力・送信し、検索結果の複数大学から学科情報を取得できました')

    // 一致しなかった条件（群馬）が取得ログに明記されているかの確認
    const condLogSheet = condWb.getWorksheet('取得ログ')
    const condLogRows = []
    condLogSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return
      condLogRows.push({ 詳細: row.getCell(4).value })
    })
    const unmatchedLog = condLogRows.find(
      (r) => typeof r.詳細 === 'string' && r.詳細.includes('一致しなかった条件') && r.詳細.includes('群馬')
    )
    if (!unmatchedLog) {
      throw new Error('対象サイトに存在しない条件（群馬）が取得ログに明記されていません')
    }
    console.log('OK: 対象サイトの選択肢に一致しなかった条件（群馬）が取得ログに明記されました')

    // ---- 機能3（条件検索モード）：検索条件（チェックボックス）がJavaScriptで
    // 動的に生成されるサイト（大学G）でも、実ブラウザでの取得・自動クリック送信に
    // 切り替えて正しく検索できることの検証。
    // 実際に「検索文言は対象サイトのものに合わせているのに条件枠が対象サイトの
    // 選択肢と一つも一致しない」という不具合が報告されたことを受けて追加した
    // フィクスチャ・検証。大学Gの検索フォームは静的HTML（JavaScript実行なし）には
    // 一切現れず、ラベルも<label>で個別ラップされていない兄弟構造で、かつ
    // 素のHTTP再送信では検索が拒否される（実際のクリックによるフォーム送信が
    // 必要）という、三重の難しさを持たせている。 ----
    const filesBeforeUniG = new Set(fs.readdirSync(resultsDir))

    await deptPanel.locator('#dd-site-url').fill(`http://127.0.0.1:${PORT}/uniG-top`)
    await deptPanel.locator('#dd-frame-1').fill('医、歯、医療技術')
    await deptPanel.locator('#dd-frame-2').fill('東京、京都')

    await deptPanel.locator('button.primary').click()
    await deptPanel.locator('.status').waitFor({ timeout: 45000 })
    const uniGStatus = await deptPanel.locator('.status').textContent()
    console.log('機能3（条件検索モード・大学G） status:', uniGStatus)
    if (!uniGStatus || !uniGStatus.includes('結果フォルダに保存しました')) {
      throw new Error(`機能3（条件検索モード・JavaScript動的フォーム）が失敗しました: ${uniGStatus}`)
    }

    const filesAfterUniG = fs.readdirSync(resultsDir)
    const uniGFile = filesAfterUniG.find(
      (f) => f.startsWith('department_detail_') && !filesBeforeUniG.has(f)
    )
    if (!uniGFile) throw new Error('大学G（JavaScript動的フォーム）で新しいExcelファイルが生成されていません')
    const uniGWb = new ExcelJS.Workbook()
    await uniGWb.xlsx.readFile(path.join(resultsDir, uniGFile))
    const uniGAllNames = uniGWb.worksheets
      .filter((s) => s.name !== 'サマリー' && s.name !== '取得ログ')
      .flatMap((s) => readSheetRows(s).map((r) => r.学科名))
    console.log('大学G経由で検出された学科:', uniGAllNames)
    if (!uniGAllNames.includes('物理学科')) {
      throw new Error(
        '大学G（JavaScriptで動的に生成される検索フォーム）から物理学科が取得できていません（ブラウザでの発見・送信フォールバックに問題がある可能性）'
      )
    }
    console.log(
      'OK: 検索条件がJavaScriptで動的に生成される・実際のクリック操作でのフォーム送信が必要なサイト（大学G）でも、' +
        'ブラウザでの発見・自動送信フォールバックにより正しく検索できました'
    )

    const uniGLogSheet = uniGWb.getWorksheet('取得ログ')
    const uniGLogRows = []
    uniGLogSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return
      uniGLogRows.push({ 詳細: row.getCell(4).value })
    })
    const browserDiscoveryLog = uniGLogRows.find(
      (r) => typeof r.詳細 === 'string' && r.詳細.includes('ブラウザでの取得')
    )
    if (!browserDiscoveryLog) {
      throw new Error('大学Gの取得ログに、ブラウザでの取得に切り替えた旨の記載がありません')
    }
    console.log('OK: 静的取得の失敗→ブラウザでの取得への切り替えが取得ログに記録されました')

    // ---- 機能1: 保存済みプロンプトの「呼出」機能 ----
    const keywordPanel = window.locator('section.panel', { hasText: '機能1' })
    await keywordPanel.locator('#keyword-input').fill('関東 理系 情報工学 偏差値55前後')
    await keywordPanel.locator('button.primary').click()
    await keywordPanel.locator('.status').waitFor({ timeout: 20000 })
    const savedStatus = await keywordPanel.locator('.status').textContent()
    console.log('機能1 保存 status:', savedStatus)
    if (!savedStatus || !savedStatus.includes('結果フォルダに保存しました')) {
      throw new Error(`機能1のプロンプト保存が失敗しました: ${savedStatus}`)
    }

    // 生成結果欄をいったんクリアし、「呼出」で保存済みプロンプトが復元されることを確認する
    await keywordPanel.locator('#keyword-prompt-output').fill('')
    await keywordPanel.locator('#saved-prompt-select').selectOption({ index: 0 })
    await keywordPanel.locator('button:has-text("呼出")').click()
    await keywordPanel.locator('.status', { hasText: '保存済みプロンプトを呼び出しました' }).waitFor({ timeout: 10000 })
    const loadedPrompt = await keywordPanel.locator('#keyword-prompt-output').inputValue()
    if (!loadedPrompt || !loadedPrompt.includes('リサーチの専門家')) {
      throw new Error('呼出ボタンで保存済みプロンプトの内容が復元されていません')
    }
    if (!loadedPrompt.includes('情報工学')) {
      throw new Error('呼び出したプロンプトに入力したキーワードの内容が含まれていません')
    }
    console.log('OK: 機能1（保存済みプロンプトの選択→呼出→編集欄への復元）は正しく動作しました')
  } finally {
    await app.close()
    server.kill()
  }

  console.log('OK: AI APIキーなしでの機能1・3の一連の動作をすべて確認しました')
}

main().catch((err) => {
  console.error('E2E SMOKE TEST FAILED:', err)
  process.exit(1)
})
