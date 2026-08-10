/**
 * 「勧め度」「勧め度の理由」を機械的に算出するロジック。
 *
 * 本アプリはAI APIキーを使わない設計のため、AIによる本当の意味での
 * 「おすすめ度判定」はできない。ここでは、抽出できた情報の充実度と、
 * 本文中に現れる志願倍率（数値）という2つの客観的なシグナルのみから
 * 機械的なスコアを算出し、その根拠を「勧め度の理由」に明記することで、
 * 利用者が判断材料の一つとして参考にできるようにしている。
 * あくまで機械的な目安であり、最終判断は利用者自身が公式サイト等を
 * 確認したうえで行うべきものである、という前提を理由文の中で明示する。
 */

export interface RecommendationInput {
  研究内容: string
  身につく力: string
  進路: string
  特徴: string
  場所: string
  人気度: string
}

export interface RecommendationResult {
  勧め度: string
  勧め度の理由: string
}

function extractRatio(text: string): number | null {
  const m = text.match(/([\d.]+)\s*倍/)
  if (!m) return null
  const value = Number(m[1])
  return Number.isFinite(value) ? value : null
}

export function computeRecommendation(input: RecommendationInput): RecommendationResult {
  const fields: Array<[string, string]> = [
    ['研究内容', input.研究内容],
    ['身につく力', input.身につく力],
    ['進路', input.進路],
    ['特徴', input.特徴],
    ['場所', input.場所]
  ]
  const filledLabels = fields.filter(([, v]) => v && v.trim().length > 0).map(([label]) => label)
  const infoScore = filledLabels.length // 0〜5

  const ratio = extractRatio(input.人気度)
  let ratioScore = 0
  let ratioNote = ''
  if (ratio !== null) {
    if (ratio >= 2.5) {
      ratioScore = 2
      ratioNote = `志願倍率${ratio}倍と高めの数値が確認できます`
    } else if (ratio >= 1.5) {
      ratioScore = 1
      ratioNote = `志願倍率${ratio}倍が確認できます`
    } else {
      ratioNote = `志願倍率${ratio}倍が確認できます`
    }
  }

  const totalScore = infoScore + ratioScore // 0〜7

  let 勧め度: string
  if (totalScore >= 6) {
    勧め度 = 'A（参考情報が多い）'
  } else if (totalScore >= 4) {
    勧め度 = 'B（参考情報がある程度ある）'
  } else if (totalScore >= 1) {
    勧め度 = 'C（参考情報が少ない）'
  } else {
    勧め度 = '要確認（参考情報がほぼ取得できず）'
  }

  const reasonParts: string[] = []
  if (filledLabels.length > 0) {
    reasonParts.push(`${filledLabels.join('・')}の情報が確認できました`)
  } else {
    reasonParts.push('研究内容・身につく力・進路・特徴・場所のいずれも本文から確認できませんでした')
  }
  if (ratioNote) reasonParts.push(ratioNote)
  reasonParts.push(
    'この評価は情報の充実度と志願倍率の数値のみをもとにした機械的な目安であり、教育的な優劣を判断したものではありません。最終的な検討は必ず公式サイトや募集要項でご確認ください'
  )

  return { 勧め度, 勧め度の理由: reasonParts.join('。') + '。' }
}
