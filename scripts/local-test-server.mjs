// スクレイピング先として使う簡易テスト用HTTPサーバー。
// サンドボックス環境では外部の実サイトへのアクセスが制限されているため、
// localhost上にテスト用ページを立てて、機能3の「複数URL取得→抽出→カテゴリ分け
// →Excel保存」の一連の流れを実際に検証するために使う。
//
// /dept 以下は、東京科学大学の「学院、学部・研究科」ページのように
// 一覧ページ→各学部ページ→各学科ページ、という2階層のリンク構造を模した
// 「大学A」。/uniB 以下は、複数URL指定機能を検証するための「大学B」で、
// 大学Aとは異なる系統（人文系）の学科を含む。
//
// 精度改善の検証のため、以下のような「実サイトにありがちな難しさ」を
// あえて含めている。
// - 学部ページに、各学科の見出しと本文が別々のラッパー要素（header/div）に
//   分かれた「学科カード」の簡易紹介を配置し、そこから少し先に学科自身の
//   詳細ページへのリンクを置く（ネスト構造での抽出、および同一学科が
//   複数ページから重複抽出された場合の統合ロジックの検証用）。
// - 学科の詳細ページ自体には所在地を書かず、トップページのフッターにのみ
//   住所を記載する（ページ横断の住所ヒントの引き継ぎの検証用）。
// - 学科紹介と紛らわしいが実際には学科ではない案内見出し（オープンキャンパス等）
//   を混ぜる（誤抽出防止の検証用）。
// - 「大学D」：初回アクセス時にCookieを発行してリダイレクトし、Cookieを持っている
//   場合のみ実際の内容を返す簡易セッション制御（Cookieジャー・手動リダイレクト
//   追跡の検証用）。
// - 「大学E」：検索結果ページ等、直前のブラウザ操作によるセッション情報がないと
//   本文がほぼ空で返ってくるページ（河合塾Kei-Netの検索結果ページで実際に
//   確認された現象を再現したもの。「警告」ステータスでの検出の検証用）。
// - 「大学F」：条件検索フォームの自動入力・送信機能の検証用。トップページ→
//   「各種条件から探す」リンク→実際のチェックボックス形式の検索フォーム
//   （設置区分／学部系統／都道府県の3枠、隠しCSRFトークン、Cookieセッション）
//   →POST送信→検索結果ページ（複数大学へのリンク）という、河合塾Kei-Netを
//   模した一連の流れを再現する。
import http from 'http'

// ================= 大学A（工学部・経済学部） =================

// 階層1：学部一覧ページ（各学部ページへのリンクを持つ）。
// フッターに大学本部の所在地を記載し、学科ページ自体には所在地を書かない
// ことで、ページ横断での住所ヒントの引き継ぎを検証できるようにしている。
const DEPT_TOP_HTML = `<!doctype html><html><head><title>学院・学部一覧 | サンプル工業大学</title></head><body>
<h1>学院・学部一覧</h1>
<ul>
  <li><a href="/dept-fac-eng">工学部</a></li>
  <li><a href="/dept-fac-econ">経済学部</a></li>
</ul>
<h2>オープンキャンパス開催中！学科相談コーナー</h2>
<p>入試や学科選びについて何でも相談できる催しです。学科ではないため、抽出結果には含まれないはずです。</p>
<footer>
  <p>〒169-8555 東京都新宿区大久保3-4-1</p>
  <p><a href="/dept">Copyright サンプル工業大学</a></p>
</footer>
</body></html>`

// 階層2：各学部ページ（さらに各学科ページへのリンクを持つ）。
// 各学科は「見出し＋本文が別ラッパーに分かれたカード」形式の簡易紹介として
// 掲載し（実サイトでよくあるレイアウト）、そのあとに詳細ページへのリンクを置く。
const DEPT_FAC_ENG_HTML = `<!doctype html><html><body>
<h1>工学部</h1>
<p>工学分野を広く扱う学部です。</p>

<article class="dept-card">
  <header class="card-head"><h3>情報工学科</h3></header>
  <div class="card-body"><p>AIやデータサイエンスの研究に取り組みます。</p></div>
</article>
<article class="dept-card">
  <header class="card-head"><h3>電気電子工学科</h3></header>
  <div class="card-body"><p>電力・エネルギー分野を学びます。</p></div>
</article>

<ul>
  <li><a href="/dept-fac-eng-cs">情報工学科の詳細を見る</a></li>
  <li><a href="/dept-fac-eng-ee">電気電子工学科の詳細を見る</a></li>
</ul>
</body></html>`

const DEPT_FAC_ECON_HTML = `<!doctype html><html><body>
<h1>経済学部</h1>
<ul>
  <li><a href="/dept-fac-econ-econ">経済学科</a></li>
</ul>
</body></html>`

// 階層3：各学科ページ（実際に抽出したい詳細情報。所在地はあえて書かない）
const DEPT_FAC_ENG_CS_HTML = `<!doctype html><html><body>
<h2>情報工学科</h2>
<p>AI・データサイエンス分野を中心に研究を行います。身につく力としてプログラミング力とデータ分析力が養えます。企業連携PBLが特徴です。就職は大手IT企業への就職が中心で、大学院進学者も多くいます。倍率は例年2.6倍前後です。</p>
</body></html>`

const DEPT_FAC_ENG_EE_HTML = `<!doctype html><html><body>
<h2>電気電子工学科</h2>
<p>電力・エネルギー分野の研究に強みがあります。特徴として実験科目が豊富です。身につく力は回路設計力です。進路は電機メーカーへの就職が中心です。志願者倍率は1.8倍程度です。</p>
</body></html>`

const DEPT_FAC_ECON_ECON_HTML = `<!doctype html><html><body>
<h2>経済学科</h2>
<p>ミクロ・マクロ経済学の研究を行います。特徴は少人数ゼミです。身につく力は統計分析力です。進路は金融機関への就職が中心です。倍率は3.1倍程度です。</p>
</body></html>`

// ================= 大学B（文学部：カテゴリ分けの検証用） =================
// こちらもフッターにのみ住所を記載し、学科ページ自体には書かない。

const UNIB_TOP_HTML = `<!doctype html><html><head><title>学部紹介 | サンプル国際大学</title></head><body>
<h1>学部紹介</h1>
<ul>
  <li><a href="/uniB-fac-lit">文学部</a></li>
</ul>
<footer>
  <p>〒606-8501 京都府京都市左京区吉田本町</p>
  <p><a href="/uniB-top">Copyright サンプル国際大学</a></p>
</footer>
</body></html>`

const UNIB_FAC_LIT_HTML = `<!doctype html><html><body>
<h1>文学部</h1>
<p>言語・文学・歴史を幅広く学ぶ学部です。</p>
<ul>
  <li><a href="/uniB-fac-lit-jp">日本文学科</a></li>
</ul>
</body></html>`

const UNIB_FAC_LIT_JP_HTML = `<!doctype html><html><body>
<h2>日本文学科</h2>
<p>近現代日本文学の研究を行います。身につく力は文献の読解力と論理的な文章力です。特徴は少人数の演習授業です。進路は出版・教育業界への就職が中心です。倍率は1.4倍程度です。</p>
</body></html>`

// ================= 大学E（検索結果ページ的な「空ページ」の検証用） =================
// 河合塾Kei-Netの「各種条件から探す」検索結果ページ（option_result）を試したところ、
// 直接URLでアクセスしても本文がほぼ空で返ってくることが判明した（＝実サイト側が
// ブラウザでの検索フォーム送信によるセッション状態を前提にしており、URLだけでは
// 検索条件を再現できない、POST/セッション依存の検索結果ページだったため）。
// これはヒューリスティック抽出の精度の問題ではなく、そもそも本文が取得できない
// ケースであるため、「警告」として明確に区別して検出できることを検証する。
const UNIE_SEARCH_RESULT_HTML = `<!doctype html><html><head><title>検索結果</title></head><body>
<p>しばらくお待ちください。</p>
</body></html>`

// ================= 大学D（Cookieベースの簡易セッション制御の検証用） =================
// トップページへの初回アクセス時にCookieを発行して案内ページへリダイレクトし、
// 案内ページはそのCookieを持っている場合のみ実際の学科情報を返す、という
// 簡易的なセッション制御を模したサイト。手動リダイレクト追跡＋Cookieジャーの
// 実装で正しく学科情報まで取得できることを検証する。
const UNID_GATE_HTML_WITH_CONTENT = `<!doctype html><html><body>
<h2>データサイエンス学科</h2>
<p>データサイエンス分野の研究を行います。身につく力は統計解析力とプログラミング力です。特徴は企業との共同研究です。進路はIT・コンサル業界への就職が中心です。倍率は2.1倍程度です。</p>
</body></html>`
const UNID_GATE_HTML_NO_SESSION = `<!doctype html><html><body>
<p>セッションが切れました。</p>
</body></html>`

// ================= 大学F（条件検索フォームの自動入力・送信の検証用） =================
// 河合塾Kei-Netの「大学検索システムトップ→各種条件から探す→検索結果」という
// 実際のサイト構造を模したフィクスチャ。トップページには検索フォームがなく、
// 「各種条件から探す」というリンク文言のページに実際のチェックボックス形式の
// 検索フォーム（設置区分／学部系統／都道府県の3つの条件枠、隠しCSRFトークン、
// Cookieセッション）があり、そこへ実際にPOST送信することで検索結果ページを
// 取得できる、という一連の流れを検証する。
const UNIF_TOP_HTML = `<!doctype html><html><head><title>大学検索システムトップ | サンプル大学検索</title></head><body>
<h1>大学検索システムトップ</h1>
<ul>
  <li><a href="/uniF-search-form">各種条件から探す</a></li>
</ul>
</body></html>`

const UNIF_SEARCH_FORM_HTML = `<!doctype html><html><head><title>各種条件から探す | サンプル大学検索</title></head><body>
<h1>各種条件から探す</h1>
<form method="post" action="/uniF-search-result">
  <input type="hidden" name="csrf_token" value="tok-xyz789">
  <fieldset>
    <legend>設置区分</legend>
    <label><input type="checkbox" name="establishment" value="national"> 国立</label>
    <label><input type="checkbox" name="establishment" value="public"> 公立</label>
    <label><input type="checkbox" name="establishment" value="private"> 私立</label>
    <label><input type="checkbox" name="establishment" value="college"> 大学校</label>
  </fieldset>
  <fieldset>
    <legend>学部系統</legend>
    <label><input type="checkbox" name="field" value="med"> 医</label>
    <label><input type="checkbox" name="field" value="dentistry"> 歯</label>
    <label><input type="checkbox" name="field" value="pharmacy"> 薬</label>
    <label><input type="checkbox" name="field" value="nursing"> 看護</label>
    <label><input type="checkbox" name="field" value="medtech"> 医療技術</label>
  </fieldset>
  <fieldset>
    <legend>都道府県</legend>
    <label><input type="checkbox" name="pref" value="ibaraki"> 茨城</label>
    <label><input type="checkbox" name="pref" value="tochigi"> 栃木</label>
    <label><input type="checkbox" name="pref" value="tokyo"> 東京</label>
    <label><input type="checkbox" name="pref" value="kyoto"> 京都</label>
    <label><input type="checkbox" name="pref" value="osaka"> 大阪</label>
    <label><input type="checkbox" name="pref" value="hyogo"> 兵庫</label>
  </fieldset>
  <button type="submit">検索</button>
</form>
</body></html>`

const UNIF_RESULT_HTML = `<!doctype html><html><head><title>検索結果 | サンプル大学検索</title></head><body>
<h1>検索結果</h1>
<ul>
  <li><a href="/uniF-univ-a">サンプル医科大学</a></li>
  <li><a href="/uniF-univ-b">サンプル看護大学</a></li>
</ul>
</body></html>`

const UNIF_RESULT_INVALID_HTML = `<!doctype html><html><body>
<p>セッションが無効です。</p>
</body></html>`

const UNIF_UNIV_A_HTML = `<!doctype html><html><head><title>医学科 | サンプル医科大学</title></head><body>
<h2>医学科</h2>
<p>基礎医学から臨床医学までを研究します。身につく力は臨床推論力と患者対応力です。特徴は早期からの臨床実習です。進路は臨床医・研究医が中心です。倍率は4.2倍程度です。所在地は茨城県つくば市天王台1-1-1です。</p>
</body></html>`

const UNIF_UNIV_B_HTML = `<!doctype html><html><head><title>看護学科 | サンプル看護大学</title></head><body>
<h2>看護学科</h2>
<p>看護理論と臨床実践を研究します。身につく力は看護実践力とコミュニケーション力です。特徴は病院実習の充実です。進路は病院看護師が中心です。倍率は2.0倍程度です。所在地は東京都文京区本郷7-3-1です。</p>
</body></html>`

// ================= 大学G（JavaScriptで動的に生成される検索フォームの検証用） =================
// 実際に「検索文言は対象サイトのものに合わせているのに、条件枠が対象サイトの
// 選択肢と一つも一致しない」という不具合が報告されたため、その原因として
// 考えられる「検索条件（チェックボックス）がJavaScriptで動的に生成される」
// ケースを再現するフィクスチャ。
// - 静的HTML（JavaScriptを実行しない素のHTTP取得で見えるもの）には
//   検索フォームの中身（チェックボックス）が一切含まれておらず、<noscript>で
//   「JavaScriptを有効にしてください」という注意書きが出る（河合塾Kei-Netで
//   実際に見られた注意書きを模したもの）。
// - チェックボックスは<script>によってページ読み込み後にDOMへ挿入される。
//   また、<label>で個別にラップされておらず、"<input>国立<input>公立..."という
//   フラットな兄弟構造になっている（labelForInputの兄弟テキスト走査の検証用）。
// - 隠しトークンの値は、実際に検索ボタンがクリックされて（＝formのsubmitイベントが
//   発火して）初めてJavaScriptにより最新の値へ更新される。素のHTTPで
//   フォームを再送信しただけでは古い値のまま送信されてしまい、サーバー側で
//   拒否される（＝ブラウザでの実際のクリック操作による送信が必要になる
//   ケースの検証用）。
const UNIG_TOP_HTML = `<!doctype html><html><head><title>大学検索システムトップ | サンプル大学検索G</title></head><body>
<h1>大学検索システムトップ</h1>
<ul>
  <li><a href="/uniG-search-form">各種条件から探す</a></li>
</ul>
</body></html>`

const UNIG_SEARCH_FORM_HTML = `<!doctype html><html><head><title>各種条件から探す | サンプル大学検索G</title></head><body>
<h1>各種条件から探す</h1>
<noscript><p>このページの検索条件はJavaScriptを有効にしてください。</p></noscript>
<div id="uniG-conditions"></div>
<script>
(function () {
  var container = document.getElementById('uniG-conditions');
  var html = ''
    + '<form id="uniG-form" method="post" action="/uniG-search-result">'
    + '<input type="hidden" id="uniG-token" name="token" value="stale">'
    + '<fieldset><legend>設置区分</legend>'
    + '<input type="checkbox" name="establishment" value="national">国立'
    + '<input type="checkbox" name="establishment" value="public">公立'
    + '<input type="checkbox" name="establishment" value="private">私立'
    + '<input type="checkbox" name="establishment" value="college">大学校'
    + '</fieldset>'
    + '<fieldset><legend>学部系統</legend>'
    + '<input type="checkbox" name="field" value="med">医'
    + '<input type="checkbox" name="field" value="dentistry">歯'
    + '<input type="checkbox" name="field" value="medtech">医療技術'
    + '</fieldset>'
    + '<fieldset><legend>都道府県</legend>'
    + '<input type="checkbox" name="pref" value="tokyo">東京'
    + '<input type="checkbox" name="pref" value="kyoto">京都'
    + '</fieldset>'
    + '<button type="submit" id="uniG-submit">検索</button>'
    + '</form>';
  container.innerHTML = html;
  document.getElementById('uniG-form').addEventListener('submit', function () {
    document.getElementById('uniG-token').value = 'fresh-token';
  });
})();
</script>
</body></html>`

const UNIG_RESULT_HTML = `<!doctype html><html><head><title>検索結果 | サンプル大学検索G</title></head><body>
<h1>検索結果</h1>
<ul>
  <li><a href="/uniG-univ-a">サンプル理科大学</a></li>
</ul>
</body></html>`

const UNIG_RESULT_INVALID_HTML = `<!doctype html><html><body>
<p>不正な検索リクエストです。</p>
</body></html>`

const UNIG_UNIV_A_HTML = `<!doctype html><html><head><title>物理学科 | サンプル理科大学</title></head><body>
<h2>物理学科</h2>
<p>素粒子物理から宇宙物理までを研究します。身につく力は数理解析力と実験力です。特徴は研究室配属が早いことです。進路は研究職・技術職が中心です。倍率は2.3倍程度です。所在地は東京都文京区西片1-1-1です。</p>
</body></html>`

const ROUTES = {
  '/dept': DEPT_TOP_HTML,
  '/dept-fac-eng': DEPT_FAC_ENG_HTML,
  '/dept-fac-econ': DEPT_FAC_ECON_HTML,
  '/dept-fac-eng-cs': DEPT_FAC_ENG_CS_HTML,
  '/dept-fac-eng-ee': DEPT_FAC_ENG_EE_HTML,
  '/dept-fac-econ-econ': DEPT_FAC_ECON_ECON_HTML,
  '/uniB-top': UNIB_TOP_HTML,
  '/uniB-fac-lit': UNIB_FAC_LIT_HTML,
  '/uniB-fac-lit-jp': UNIB_FAC_LIT_JP_HTML,
  '/uniE-search-result': UNIE_SEARCH_RESULT_HTML,
  '/uniF-top': UNIF_TOP_HTML,
  '/uniF-univ-a': UNIF_UNIV_A_HTML,
  '/uniF-univ-b': UNIF_UNIV_B_HTML,
  '/uniG-top': UNIG_TOP_HTML,
  '/uniG-search-form': UNIG_SEARCH_FORM_HTML,
  '/uniG-univ-a': UNIG_UNIV_A_HTML
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', (chunk) => {
      data += chunk
    })
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}

const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  if (req.url === '/robots.txt') {
    res.writeHead(200)
    res.end('User-agent: *\nAllow: /\n')
    return
  }
  if (req.url === '/uniD-top') {
    // 初回アクセス：Cookieを発行して案内ページへリダイレクトする
    res.setHeader('Set-Cookie', 'uniD_session=granted; Path=/')
    res.writeHead(302, { Location: '/uniD-gate' })
    res.end()
    return
  }
  if (req.url === '/uniD-gate') {
    const cookieHeader = req.headers.cookie || ''
    const hasSession = cookieHeader.includes('uniD_session=granted')
    res.writeHead(200)
    res.end(hasSession ? UNID_GATE_HTML_WITH_CONTENT : UNID_GATE_HTML_NO_SESSION)
    return
  }
  if (req.url === '/uniF-search-form') {
    // 検索フォームページへの初回アクセスでCookieセッションを発行する。
    res.setHeader('Set-Cookie', 'uniF_session=granted; Path=/')
    res.writeHead(200)
    res.end(UNIF_SEARCH_FORM_HTML)
    return
  }
  if (req.url === '/uniF-search-result' && req.method === 'POST') {
    readRequestBody(req).then((body) => {
      const params = new URLSearchParams(body)
      const cookieHeader = req.headers.cookie || ''
      const hasSession = cookieHeader.includes('uniF_session=granted')
      const hasCsrf = params.get('csrf_token') === 'tok-xyz789'
      // 3つの条件枠（設置区分・学部系統・都道府県）すべてから、
      // 少なくとも1つずつ値が送信されていることを確認する
      // （3つの条件枠すべてが正しくフォームへ反映されたことの検証）。
      const hasEstablishment = params.getAll('establishment').length > 0
      const hasField = params.getAll('field').length > 0
      const hasPref = params.getAll('pref').length > 0
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      if (hasSession && hasCsrf && hasEstablishment && hasField && hasPref) {
        res.writeHead(200)
        res.end(UNIF_RESULT_HTML)
      } else {
        res.writeHead(200)
        res.end(UNIF_RESULT_INVALID_HTML)
      }
    })
    return
  }
  if (req.url === '/uniG-search-result' && req.method === 'POST') {
    readRequestBody(req).then((body) => {
      const params = new URLSearchParams(body)
      // 「トークンが最新の値（＝実際にフォームのsubmitイベントが発火した証拠）で
      // なければ拒否する」という、JavaScriptによる実際のクリック操作を経ないと
      // 正しく検索できないサイトを模した検証用ロジック。
      const hasFreshToken = params.get('token') === 'fresh-token'
      const hasEstablishment = params.getAll('establishment').length > 0
      const hasField = params.getAll('field').length > 0
      const hasPref = params.getAll('pref').length > 0
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      if (hasFreshToken && hasEstablishment && hasField && hasPref) {
        res.writeHead(200)
        res.end(UNIG_RESULT_HTML)
      } else {
        res.writeHead(200)
        res.end(UNIG_RESULT_INVALID_HTML)
      }
    })
    return
  }
  const body = ROUTES[req.url]
  if (body) {
    res.writeHead(200)
    res.end(body)
    return
  }
  res.writeHead(404)
  res.end('not found')
})

const port = process.env.TEST_SERVER_PORT || 8123
server.listen(port, '127.0.0.1', () => {
  console.log(`test server listening on http://127.0.0.1:${port}`)
})
