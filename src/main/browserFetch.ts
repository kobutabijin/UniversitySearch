// 「JavaScriptで動的に検索条件（チェックボックス等）が生成・制御されるサイト」に
// 対応するための、Electron自身のBrowserWindow（非表示）を使った実ブラウザ
// レンダリング・フォーム操作。
//
// scraper.ts の fetchPageText / submitFormRequest は素のHTTP取得（fetch）のため、
// ページ読み込み後にJavaScriptがDOMへ追加・変更する要素（フレームワークで動的に
// 描画される検索条件チェックボックス、クリック時のみ内部状態が更新される送信処理等）
// を再現できない。河合塾Kei-Netのような「JavaScriptを有効にしてください」という
// 注意書きが出るサイトでは、これが検索フォームの発見・条件照合・送信の失敗原因と
// なりうる。
//
// このモジュールは、静的取得（formSearch.tsのdiscoverSearchForm、
// scraper.tsのsubmitFormRequest）で検索フォームの発見や条件照合、送信が
// 失敗した場合の「最後の手段」として、collectors.tsから呼び出される。
// 実際にElectronのChromiumでページを読み込み、JavaScript実行後のDOM
// （outerHTML）を取得したり、実際にチェックボックスをクリックしてフォームを
// 送信したりする。
//
// 通常の（JavaScript不要な）サイトではこのモジュールは一切使われないため、
// 動作速度やサイトへの負荷は従来どおり変わらない。
import { BrowserWindow } from 'electron'
import type { FormOption } from './formSearch'

const RENDER_TIMEOUT_MS = 20000
const NAVIGATION_TIMEOUT_MS = 15000
// ページ読み込み完了後、JavaScriptによる動的描画（Ajaxでの追加読み込み等）が
// 落ち着くまでの待機時間。
const SETTLE_DELAY_MS = 1500

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function withHiddenWindow<T>(fn: (win: BrowserWindow) => Promise<T>): Promise<T> {
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      images: false
    }
  })
  try {
    return await fn(win)
  } finally {
    if (!win.isDestroyed()) win.destroy()
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(message)), ms)
    })
  ])
}

export interface RenderedPage {
  html: string
  finalUrl: string
  text: string
}

async function extractRenderedPage(win: BrowserWindow): Promise<RenderedPage> {
  const html: string = await win.webContents.executeJavaScript(
    'document.documentElement.outerHTML'
  )
  const text: string = await win.webContents.executeJavaScript(
    '(function(){var b=document.body;return b?(b.innerText||""):"";})()'
  )
  const finalUrl = win.webContents.getURL()
  return { html, finalUrl, text }
}

/**
 * 指定URLを実ブラウザ（Electron自身のChromium）で読み込み、JavaScript実行後の
 * DOM（outerHTML）を取得する。動的に生成される検索フォームの発見に使う。
 */
export async function renderPage(
  url: string,
  onProgress?: (message: string) => void
): Promise<RenderedPage> {
  onProgress?.(`ブラウザでページを読み込んでいます（JavaScript実行を含む）: ${url}`)
  return withHiddenWindow(async (win) => {
    await withTimeout(
      win.loadURL(url),
      RENDER_TIMEOUT_MS,
      `ページの読み込みがタイムアウトしました: ${url}`
    )
    await delay(SETTLE_DELAY_MS)
    return extractRenderedPage(win)
  })
}

export interface AutomatedSubmissionResult extends RenderedPage {
  checkedCount: number
}

/**
 * 指定URLのページを実ブラウザで開き、matchedOptionsPerFrameに含まれる
 * name/valueに対応するチェックボックス・ラジオ・セレクトを実際にクリック／選択し、
 * 検索ボタンらしき要素をクリックして送信する。
 * .checked への直接代入ではなく click() を使うことで、React等のフレームワークが
 * ネイティブのclick/change/inputイベントを正しく検知できるようにしている
 * （プロパティを直接書き換えるとフレームワーク側の内部状態と食い違うことがあるため）。
 */
export async function submitFormByAutomation(
  pageUrl: string,
  matchedOptionsPerFrame: FormOption[][],
  onProgress?: (message: string) => void
): Promise<AutomatedSubmissionResult> {
  onProgress?.(`ブラウザで検索条件を入力しています: ${pageUrl}`)
  const targetOptions = matchedOptionsPerFrame.flat().map((o) => ({ name: o.name, value: o.value }))

  return withHiddenWindow(async (win) => {
    await withTimeout(
      win.loadURL(pageUrl),
      RENDER_TIMEOUT_MS,
      `ページの読み込みがタイムアウトしました: ${pageUrl}`
    )
    await delay(SETTLE_DELAY_MS)

    const checkedCount: number = await win.webContents.executeJavaScript(`
      (function() {
        var targets = ${JSON.stringify(targetOptions)};
        var checked = 0;
        targets.forEach(function(opt) {
          var els = document.getElementsByName(opt.name);
          for (var i = 0; i < els.length; i++) {
            var el = els[i];
            var tag = el.tagName;
            if (tag === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
              if (el.value === opt.value) {
                if (!el.checked) { el.click(); }
                checked++;
              }
            } else if (tag === 'SELECT') {
              for (var j = 0; j < el.options.length; j++) {
                if (el.options[j].value === opt.value) {
                  el.selectedIndex = j;
                  el.dispatchEvent(new Event('change', { bubbles: true }));
                  checked++;
                  break;
                }
              }
            }
          }
        });
        return checked;
      })()
    `)
    onProgress?.(
      `ブラウザ上で${checkedCount}/${targetOptions.length}件の条件をチェックしました。検索ボタンを探しています…`
    )
    if (new URL(pageUrl).hostname === 'search.keinet.ne.jp') {
      onProgress?.('Kei-Net側の検索件数更新を待っています…')
      await delay(3500)
    }

    const navigationPromise = new Promise<void>((resolve) => {
      let resolved = false
      const finish = (): void => {
        if (resolved) return
        resolved = true
        resolve()
      }
      win.webContents.once('did-navigate', finish)
      win.webContents.once('did-navigate-in-page', finish)
      setTimeout(finish, NAVIGATION_TIMEOUT_MS)
    })

    const clicked: boolean = await win.webContents.executeJavaScript(`
      (function() {
        if (location.hostname === 'search.keinet.ne.jp') {
          var searchForm = document.querySelector('#search_form');
          if (!searchForm) return false;
          searchForm.querySelectorAll('input[data-from="detail"]').forEach(function(el) {
            el.remove();
          });
          document.querySelectorAll('.simple-search-modal-content input, .simple-search-modal-content select')
            .forEach(function(el) {
              if (!el.name) return;
              var type = (el.type || '').toLowerCase();
              if ((type === 'checkbox' || type === 'radio') && !el.checked) return;
              var values = el.multiple
                ? Array.prototype.slice.call(el.selectedOptions).map(function(option) { return option.value; })
                : [el.value == null ? '' : el.value];
              values.forEach(function(value) {
                var hidden = document.createElement('input');
                hidden.type = 'hidden';
                hidden.name = el.multiple && !el.name.endsWith('[]') ? el.name + '[]' : el.name;
                hidden.value = value;
                hidden.setAttribute('data-from', 'detail');
                searchForm.appendChild(hidden);
              });
            });
          var searchClick = searchForm.querySelector('[name="search_click"]');
          if (searchClick) searchClick.value = 'on';
          searchForm.action = '/search/option_result';
          searchForm.submit();
          return true;
        }

        var preferred = document.querySelector(
          '#search_form [data-simple-search-submit], form[data-simple-search-form] [data-simple-search-submit]'
        );
        var candidates = Array.prototype.slice.call(
          document.querySelectorAll('button, input[type="submit"], input[type="button"], a')
        );
        var keywords = ['検索', '探す', '絞り込', 'search', 'submit'];
        function labelOf(el) {
          return (el.innerText || el.value || el.textContent || '').trim();
        }
        var target = preferred || candidates.find(function(el) {
          var text = labelOf(el);
          return text && (
            text.indexOf('この条件で検索・表示') !== -1 ||
            keywords.some(function(k) { return text.indexOf(k) !== -1; })
          );
        });
        if (target) {
          if ('disabled' in target) target.disabled = false;
          target.click();
          return true;
        }
        var form = document.querySelector('form');
        if (form) {
          if (typeof form.requestSubmit === 'function') form.requestSubmit();
          else form.submit();
          return true;
        }
        return false;
      })()
    `)
    if (!clicked) {
      throw new Error('検索ボタンらしき要素が見つかりませんでした（ブラウザ操作による送信）')
    }

    await navigationPromise
    await delay(SETTLE_DELAY_MS)
    const page = await extractRenderedPage(win)
    if (new URL(page.finalUrl).hostname !== 'search.keinet.ne.jp') {
      return { ...page, checkedCount }
    }

    const htmlPages = [page.html]
    const textPages = [page.text]
    for (let pageNumber = 2; pageNumber <= 20; pageNumber++) {
      const beforeHtml = htmlPages[htmlPages.length - 1]
      const nextClicked: boolean = await win.webContents.executeJavaScript(`
        (function() {
          var candidates = Array.prototype.slice.call(
            document.querySelectorAll('a, button, input[type="button"], input[type="submit"]')
          );
          var next = candidates.find(function(el) {
            var text = (el.innerText || el.textContent || el.value || '').replace(/\\s+/g, '');
            var aria = (el.getAttribute('aria-label') || '').replace(/\\s+/g, '');
            var disabled = el.disabled || el.getAttribute('aria-disabled') === 'true' ||
              /disabled|is-disabled/.test(el.className || '');
            return !disabled && (text === '次へ' || aria === '次へ' || aria.toLowerCase() === 'next');
          });
          if (!next) return false;
          next.click();
          return true;
        })()
      `)
      if (!nextClicked) break
      await delay(2000)
      const nextPage = await extractRenderedPage(win)
      if (nextPage.html === beforeHtml) break
      htmlPages.push(nextPage.html)
      textPages.push(nextPage.text)
      onProgress?.(`Kei-Net検索結果の${pageNumber}ページ目を取得しました。`)
    }
    return {
      ...page,
      html: htmlPages.join('\n<!-- KEINET_RESULT_PAGE -->\n'),
      text: textPages.join('\n'),
      checkedCount
    }
  })
}
