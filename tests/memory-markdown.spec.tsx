import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MemoryMarkdown } from '../src/client/MemoryMarkdown.tsx'

const render = (source: string) => renderToStaticMarkup(<MemoryMarkdown source={source} t={key => key} />)

describe('记忆正文预览', () => {
  it('渲染标题、嵌套列表、引用、行内格式、分隔线和换行', () => {
    const html = render(['# 主题', '', '> **粗体** *斜体* ~~删除~~ `code`', '', '1. 一', '   - 二', '', '---', '', '甲  ', '乙'].join('\n'))
    for (const tag of ['h1', 'blockquote', 'strong', 'em', 'del', 'code', 'ol', 'ul', 'hr', 'br']) {
      expect(html).toContain(`<${tag}`)
    }
  })

  it('兼容表格、只读任务列表、自动链接和脚注', () => {
    const html = render(['| 甲 | 乙 |', '| --- | ---: |', '| 1 | 2 |', '', '- [x] 已完成', '', 'https://example.org 说明[^1]', '', '[^1]: 注释'].join('\n'))
    expect(html).toContain('<table')
    expect(html).toContain('text-align:right')
    expect(html).toMatch(/<input [^>]*disabled[^>]*checked/)
    expect(html).toContain('href="https://example.org/"')
    expect(html).toContain('data-footnote-ref')
    expect(html).toContain('注释')
  })

  it('代码围栏保留原始缩进、转义标签并高亮常用语言', () => {
    const html = render('```js\n  const a = 1\n```\n\n```unknown-lang\n<em>text</em>\n```')
    expect(html).toContain('hljs-keyword')
    expect(html).toContain('  <span')
    expect(html).toContain('&lt;em&gt;text&lt;/em&gt;')
  })

  it('仅链接安全地址，不执行原始 HTML，不自动请求远程图片', () => {
    const html = render(['<script>alert(1)</script>', '', '[危险](javascript:alert(1)) [本地](file:///a) [网页](https://example.org)', '', '![示例](https://example.org/a.png)'].join('\n'))
    expect(html).not.toMatch(/<script|href="(?:javascript|file):|<img|<link /)
    expect(html).toContain('示例')
    expect(html).toContain('rel="noopener noreferrer"')
  })

  it('空正文保留占位符', () => {
    expect(render('   ')).toContain('—')
  })
})
