import * as cheerio from 'cheerio'

const html = await (await fetch('https://search.keinet.ne.jp/search/option/')).text()
const $ = cheerio.load(html)
const targets = new Set(['茨城', '東京', '滋賀', '京都', '大阪', '兵庫', '奈良', '和歌山'])
$('label').each((_, element) => {
  const label = $(element).text().replace(/\s+/g, '').trim()
  if (!targets.has(label)) return
  let input = $(element).find('input').first()
  if (!input.length) input = $(`#${$(element).attr('for')}`)
  console.log(
    JSON.stringify({
      label,
      name: input.attr('name'),
      value: input.attr('value'),
      form: input.closest('form').attr('id'),
      parentClasses: input.parents().map((_, parent) => $(parent).attr('class')).get().filter(Boolean).slice(0, 5)
    })
  )
})
console.log(
  'SCRIPTS',
  $('script[src]')
    .map((_, element) => $(element).attr('src'))
    .get()
)
