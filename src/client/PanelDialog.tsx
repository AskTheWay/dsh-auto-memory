import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Icon, type Translate } from './panel-model.tsx'

export function PanelDialog({ t, title, wide, children, onClose }: {
  t: Translate
  title: string
  wide?: boolean
  children: ReactNode
  onClose: () => void
}): ReactNode {
  const titleId = useId()
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  return <dialog ref={ref} className={wide ? 'dam-dialog dam-dialog-wide' : 'dam-dialog'} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose() }}>
    <header className="dam-dialog-head">
      <h2 id={titleId}>{title}</h2>
      <button type="button" className="dam-icon-btn" aria-label={t('closeDialog')} onClick={onClose}><Icon name="close" /></button>
    </header>
    <div className="dam-dialog-body">{children}</div>
  </dialog>
}
