import { afterEach, describe, expect, it, vi } from 'vitest'
import { readSiteBackground } from '@/theme/site-background'

afterEach(() => vi.unstubAllGlobals())

describe('CFSM 后台注入背景', () => {
  function page(desktop: string, mobile = 'none'): void {
    vi.stubGlobal('document', {
      body: {},
      defaultView: {
        getComputedStyle: (_element: unknown, pseudo: string | null) => ({
          backgroundImage: pseudo === '::after' ? mobile : desktop,
        }),
      },
    })
  }

  it('读取后台上传的内嵌桌面图片', () => {
    const image = 'data:image/png;base64,aGVsbG8='
    page(`url("${image}")`)
    expect(readSiteBackground(document)).toBe(image)
  })

  it('手机 CSS 生效时优先读取手机图片', () => {
    page('url("/desktop.webp")', 'url("/mobile.webp")')
    expect(readSiteBackground(document)).toBe('/mobile.webp')
  })

  it('未配置或不安全图片时保持为空', () => {
    page('none')
    expect(readSiteBackground(document)).toBe('')
    page('url("javascript:alert(1)")')
    expect(readSiteBackground(document)).toBe('')
    page('url("data:image/svg+xml;base64,AAAA")')
    expect(readSiteBackground(document)).toBe('')
  })
})
