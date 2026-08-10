import * as cheerio from 'cheerio'
// robots-parserはCommonJS実装のため、TypeScriptからはrequire経由で読み込む
// eslint-disable-next-line @typescript-eslint/no-var-requires
const robotsParser = require('robots-parser')

const USER_AGENT = 'UniSearchNaviBot/1.0 (+local desktop app; university research assistant)'
const REQUEST_TIMEOUT_MS = 15000
const MAX_TEXT_LENGTH = 20000
const MAX_REDIRECTS = 5
// 本文の実質的な文字数がこれ未満の場合は「内容がほとんど空のページ」とみなす。
// 検索結果ページ等、直前のブラウザ操作によるセッション情報がないと空になる
// ページ（例：条件検索の結果ページを直接URLで開いた場合）を検出するための閾値。
const SPARSE_CONTENT_THRESHOLD = 60

export class ScrapeError extends Error {}

/**
 * Cookieを使ったセッション管理が必要な簡易なページ（訪問時にCookieを発行し、
 * 以降のリクエストでそのCookieを要求するタイプのサイト）に対応するための、
 * ホストごとの簡易Cookieジャー。ページ内の検索条件をサーバー側セッションに
 * 保持するタイプの高度な検索フォーム（POST送信が前提のもの）までは再現できないが、
 * Cookieの有無だけでコンテンツが変わるサイトには効果がある。
 */
export interface CookieJar {
  store: Map<string, Map<string, string>>
}

export function createCookieJar(): CookieJar {
  return { store: new Map() }
}

function cookieHeaderFor(jar: CookieJar | undefined, host: string): string {
  if (!jar) return ''
  const cookies = jar.store.get(host)
  if (!cookies || cookies.size === 0) return ''
  return Array.from(cookies.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ')
}

function updateCookieJar(jar: CookieJar | undefined, host: string, res: Response): void {
  if (!jar) return
  const setCookieValues: string[] =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (() => {
          const raw = res.headers.get('set-cookie')
          return raw ? [raw] : []
        })()
  if (setCookieValues.length === 0) return
  let cookies = jar.store.get(host)
  if (!cookies) {
    cookies = new Map()
    jar.store.set(host, cookies)
  }
  for (const setCookie of setCookieValues) {
    const firstPart = setCookie.split(';')[0]
    const eqIdx = firstPart.indexOf('=')
    if (eqIdx === -1) continue
    const name = firstPart.slice(0, eqIdx).trim()
    const value = firstPart.slice(eqIdx + 1).trim()
    if (name) cookies.set(name, value)
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST'
  /** POST時の application/x-www-form-urlencoded 形式の本文 */
  body?: string
}

/**
 * リダイレクトを手動で追跡しながら取得する。標準のfetch（redirect: 'follow'）だと
 * リダイレクト途中のSet-Cookieを取りこぼしてしまう（最終レスポンスのヘッダーしか
 * 見えない）ため、Cookieを使うサイトに対応できるよう自前でリダイレクトを辿る。
 * POST送信（検索フォームの送信）にも対応する。ただし、POST送信後にリダイレクトが
 * 発生した場合、以降のホップはGETで辿る（ブラウザの一般的な303系動作に合わせる）。
 */
async function fetchWithTimeout(
  url: string,
  timeoutMs = REQUEST_TIMEOUT_MS,
  jar?: CookieJar,
  requestOptions?: RequestOptions
): Promise<{ res: Response; finalUrl: string }> {
  let currentUrl = url
  let method = requestOptions?.method ?? 'GET'
  let body = requestOptions?.body
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const host = new URL(currentUrl).host
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let res: Response
    try {
      const cookieHeader = cookieHeaderFor(jar, host)
      res = await fetch(currentUrl, {
        method,
        body: method === 'POST' ? body : undefined,
        headers: {
          'User-Agent': USER_AGENT,
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          ...(method === 'POST'
            ? { 'Content-Type': 'application/x-www-form-urlencoded' }
            : {})
        },
        redirect: 'manual',
        signal: controller.signal
      })
    } finally {
      clearTimeout(timer)
    }
    updateCookieJar(jar, host, res)
    const location = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && location) {
      currentUrl = new URL(location, currentUrl).toString()
      // POSTの結果のリダイレクトは、以降GETで辿る（PRGパターンへの対応）
      method = 'GET'
      body = undefined
      continue
    }
    return { res, finalUrl: currentUrl }
  }
  throw new ScrapeError(`リダイレクトが多すぎます（${MAX_REDIRECTS}回超）: ${url}`)
}

/**
 * 取得した本文の実質的な文字数が極端に少ないかどうかを判定する。
 * 検索結果ページ等、ブラウザでの直前の操作によるセッション情報がないと
 * 空になってしまうページを検出するために使う（詳細はfetchPageText参照）。
 */
export function isSparseContent(text: string): boolean {
  const stripped = text.replace(/【タイトル】[^\n]*\n?/, '').replace(/\s+/g, '')
  return stripped.length < SPARSE_CONTENT_THRESHOLD
}

/**
 * robots.txtを確認し、対象URLへの自動アクセスが許可されているか判定する。
 * robots.txtが取得できない場合は「明示的な禁止はない」とみなして続行する。
 */
export async function isAllowedByRobots(targetUrl: string): Promise<boolean> {
  try {
    const u = new URL(targetUrl)
    const robotsUrl = `${u.protocol}//${u.host}/robots.txt`
    const { res } = await fetchWithTimeout(robotsUrl, 8000)
    if (!res.ok) return true
    const body = await res.text()
    const robots = robotsParser(robotsUrl, body)
    return robots.isAllowed(targetUrl, USER_AGENT) !== false
  } catch {
    // robots.txtが存在しない／取得失敗の場合は許可されているものとして扱う
    return true
  }
}

function extractVisibleText(html: string): string {
  const $ = cheerio.load(html)
  $('script, style, noscript, svg, iframe').remove()
  const title = $('title').text().trim()
  const bodyText = $('body').text()
  const collapsed = bodyText
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n')
  const combined = title ? `【タイトル】${title}\n${collapsed}` : collapsed
  return combined.slice(0, MAX_TEXT_LENGTH)
}

export interface FoundLink {
  url: string
  text: string
}

function registrableUniversityDomain(hostname: string): string {
  const labels = hostname.toLowerCase().split('.').filter(Boolean)
  if (labels.length <= 2) return labels.join('.')
  const japaneseInstitutionalDomains = new Set(['ac.jp', 'ed.jp', 'go.jp', 'or.jp'])
  const lastTwo = labels.slice(-2).join('.')
  return japaneseInstitutionalDomains.has(lastTwo)
    ? labels.slice(-3).join('.')
    : labels.slice(-2).join('.')
}

/**
 * 学院・学部・学科・研究科紹介など、関連しそうな内部リンクをページから収集する
 * （機能3の学科詳細巡回用）。同一ページ内アンカー（#...）は正規化し、
 * メール・電話・JavaScriptリンクなどは除外する。
 */
export function extractInternalLinks(
  html: string,
  baseUrl: string,
  keywords: string[],
  limit = 40,
  allowRelatedUniversitySubdomains = false
): FoundLink[] {
  const $ = cheerio.load(html)
  const base = new URL(baseUrl)
  const baseNormalized = `${base.origin}${base.pathname}`
  const found = new Map<string, string>()

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href')
    const text = $(el).text().replace(/\s+/g, ' ').trim()
    if (!href) return
    try {
      const abs = new URL(href, base)
      if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return
      const sameHost = abs.host === base.host
      const relatedUniversityHost =
        allowRelatedUniversitySubdomains &&
        registrableUniversityDomain(abs.hostname) === registrableUniversityDomain(base.hostname)
      if (!sameHost && !relatedUniversityHost) return

      abs.hash = ''
      const normalized = abs.toString()
      if (normalized === baseNormalized || normalized === base.toString()) return
      if (/\.(pdf|jpg|jpeg|png|gif|zip|docx?|xlsx?|pptx?)$/i.test(abs.pathname)) return

      let decodedPath = abs.pathname
      try {
        decodedPath = decodeURIComponent(abs.pathname)
      } catch {
        // デコードできないパスはそのまま使う
      }
      const haystack = `${text} ${decodedPath}`
      const isOfficialSiteUrlLink =
        relatedUniversityHost &&
        !sameHost &&
        (/^https?:\/\//i.test(text) || /^www\./i.test(text) || /公式サイト|公式ページ/.test(text))
      if (
        (keywords.some((k) => haystack.includes(k)) || isOfficialSiteUrlLink) &&
        !found.has(normalized)
      ) {
        found.set(normalized, text)
      }
    } catch {
      // 不正なURLは無視
    }
  })

  return Array.from(found.entries())
    .slice(0, limit)
    .map(([url, text]) => ({ url, text }))
}

/**
 * Kei-Netの検索結果ページから大学個別ページだけを抽出する。
 * 個別大学URLは「/1170」のような4桁IDで、共通ナビゲーションの
 * 「大学を探す」等とは明確に区別できる。
 */
export function extractKeinetUniversityLinks(
  html: string,
  baseUrl: string,
  limit = 40
): FoundLink[] {
  const $ = cheerio.load(html)
  const base = new URL(baseUrl)
  const found = new Map<string, string>()
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href')
    if (!href) return
    try {
      const absolute = new URL(href, base)
      if (absolute.host !== base.host || !/^\/\d{4}\/?$/.test(absolute.pathname)) return
      absolute.hash = ''
      const text = $(el).text().replace(/\s+/g, ' ').trim()
      if (!text || /大学トップ$/.test(text)) return
      if (!found.has(absolute.toString())) found.set(absolute.toString(), text)
    } catch {
      // 不正なURLは無視する。
    }
  })
  $('a[onclick*="to_univ_info"]').each((_, el) => {
    const onclick = $(el).attr('onclick') ?? ''
    const match = onclick.match(/to_univ_info\(\s*['"][^'"]+['"]\s*,\s*['"](\d{4})\d*['"]/)
    if (!match) return
    const url = new URL(`/${match[1]}`, base.origin).toString()
    const text = $(el).text().replace(/\s+/g, ' ').trim()
    if (text && !found.has(url)) found.set(url, text)
  })
  return Array.from(found.entries())
    .slice(0, limit)
    .map(([url, text]) => ({ url, text }))
}

export function diagnoseKeinetResultLinks(html: string, limit = 30): string {
  const $ = cheerio.load(html)
  const candidates: string[] = []
  $('a, button, input, [data-url], [data-href], [onclick]').each((_, el) => {
    const text = $(el).text().replace(/\s+/g, ' ').trim().slice(0, 80)
    const attrs = ['href', 'value', 'data-url', 'data-href', 'onclick']
      .map((name) => {
        const value = $(el).attr(name)
        return value ? `${name}=${value.slice(0, 160)}` : ''
      })
      .filter(Boolean)
      .join(' ')
    if (!attrs) return
    if (/\d{4}|大学/.test(`${text} ${attrs}`)) {
      candidates.push(`<${el.tagName}> ${text} ${attrs}`.trim())
    }
  })
  return candidates.slice(0, limit).join(' || ') || '候補属性なし'
}

export interface FetchedPage {
  url: string
  text: string
  html: string
  /** リダイレクトを辿った場合の最終URL（元のURLと異なる場合がある） */
  finalUrl: string
}

/**
 * URLを取得する（GET）。検索フォームの送信（POST）が必要な場合は
 * submitFormRequest() を使う。
 */
export async function fetchPageText(url: string, jar?: CookieJar): Promise<FetchedPage> {
  return fetchPage(url, jar)
}

/**
 * 検索フォームの送信結果ページを取得する。GET（クエリ文字列に条件を含めて
 * アクセス）／POST（フォーム本文として条件を送信）のいずれにも対応する。
 * フォームの発見・パース時に確立したCookie（セッション情報）を引き継げるよう、
 * 同じCookieジャーを渡すこと。
 */
export async function submitFormRequest(
  url: string,
  jar: CookieJar,
  options: RequestOptions
): Promise<FetchedPage> {
  return fetchPage(url, jar, options)
}

async function fetchPage(
  url: string,
  jar?: CookieJar,
  requestOptions?: RequestOptions
): Promise<FetchedPage> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new ScrapeError(`URLの形式が正しくありません: ${url}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ScrapeError('http または https で始まるURLを指定してください。')
  }

  const allowed = await isAllowedByRobots(url)
  if (!allowed) {
    throw new ScrapeError(
      `対象サイトのrobots.txtにより自動アクセスが許可されていません: ${url}`
    )
  }

  let res: Response
  let finalUrl: string
  try {
    const fetched = await fetchWithTimeout(url, REQUEST_TIMEOUT_MS, jar, requestOptions)
    res = fetched.res
    finalUrl = fetched.finalUrl
  } catch (e) {
    throw new ScrapeError(`ページの取得に失敗しました（タイムアウトまたは通信エラー）: ${url}`)
  }
  if (!res.ok) {
    throw new ScrapeError(`ページの取得に失敗しました（HTTP ${res.status}）: ${url}`)
  }
  const html = await res.text()
  return { url, text: extractVisibleText(html), html, finalUrl }
}
