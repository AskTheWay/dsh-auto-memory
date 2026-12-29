import { memo, useId, useState } from 'react'
import Markdown from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import type { Translate } from './panel-model.tsx'

function RemoteImage({ src, alt, t }: { src: string; alt: string; t: Translate }) {
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle')
  if (state === 'loading') {
    return <img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer"
      onError={() => setState('failed')} />
  }
  return <button type="button" className="dam-btn dam-image" title={src} onClick={() => setState('loading')}>
    {state === 'failed' ? t('retry') : t('loadImage')} · {alt || new URL(src).hostname}
  </button>
}

// Memory links have no document base. Never resolve a local path against the DSH origin.
function webUrl(value: string): string | undefined {
  if (!/^https?:\/\//i.test(value)) return undefined
  try { return new URL(value).href } catch { return undefined }
}

export const MemoryMarkdown = memo(function MemoryMarkdown({ source, t }: { source: string; t: Translate }) {
  const prefix = `dam-${useId()}-`
  return <div className="dam-body dam-markdown">
    {!source.trim() ? '—' : <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]}
      remarkRehypeOptions={{ clobberPrefix: prefix, footnoteLabel: t('footnotes'), footnoteBackLabel: t('footnoteBack') }}
      components={{
        a({ href, children, node: _node, ...props }) {
          if (href?.startsWith(`#${prefix}`)) {
            return <a {...props} href={href} onClick={event => {
              event.preventDefault()
              document.getElementById(href.slice(1))?.scrollIntoView({ block: 'nearest' })
            }}>{children}</a>
          }
          const url = href && (/^mailto:/i.test(href) ? href : webUrl(href))
          return url ? <a {...props} href={url} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>
        },
        img({ src, alt }) {
          const url = typeof src === 'string' && webUrl(src)
          return url ? <RemoteImage key={url} src={url} alt={alt ?? ''} t={t} /> : <span>{alt}</span>
        },
        table({ children }) {
          return <div className="dam-table-scroll" tabIndex={0}><table>{children}</table></div>
        },
      }}>{source}</Markdown>}
  </div>
})
