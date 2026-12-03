import { resolveBackgroundSource } from '@/theme/settings'

/** CFSM 将后台背景注入 body / 手机端 body::after 的 CSS，主题读取当前视口实际生效的值。 */
export function readSiteBackground(documentRef: Document): string {
  if (!documentRef.body || !documentRef.defaultView) return ''
  const view = documentRef.defaultView
  for (const pseudo of ['::after', null]) {
    const image = view.getComputedStyle(documentRef.body, pseudo).backgroundImage
    const match = /^url\((["']?)(.*?)\1\)$/.exec(image)
    if (!match?.[2]) continue
    const source = resolveBackgroundSource(match[2])
    if (source) return source
  }
  return ''
}
