import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SuccessorLink } from '../src/client/MemoryLibrary.tsx'
import { zh } from '../src/client/locales.ts'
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

it('旧记忆显示取代日期并跳到同组的后继版本', () => {
  const base = { description: '部署超时', type: 'project', pinned: false, disabled: false,
    stale: false, expired: false, aging: false, reads: 0, bytes: 1 }
  const memory = { ...base, name: 'timeout', status: 'superseded', supersededBy: 'timeout-v2',
    supersededMs: Date.parse('2026-12-01T00:00:00Z') }
  const successor = { ...base, name: 'timeout-v2', supersedes: memory.name }
  const group = { key: 'project', slug: 'project', scope: 'project', indexBytes: 0, memories: [memory, successor] }
  const onLocate = vi.fn()
  const button = SuccessorLink({ entry: { group, memory }, disabled: false, onLocate,
    t: (_key, params) => zh.historyReplacedBy.replace('{name}', String(params?.name)) })
  expect(renderToStaticMarkup(button)).toContain('⟳ 已被 timeout-v2 取代 (2026-12-01)')
  button!.props.onClick()
  expect(onLocate).toHaveBeenCalledWith(successor)
})
