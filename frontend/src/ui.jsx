import { useEffect, useRef, useState } from 'react'
import Icon from './Icon.jsx'

// ---------- dialogs (replace window.prompt / confirm) ----------
let host = null
export const ask = (o) => new Promise((res) => (host ? host({ type: 'ask', res, ...o }) : res(null)))
export const confirmDialog = (o) => new Promise((res) => (host ? host({ type: 'confirm', res, ...o }) : res(false)))

export function DialogHost() {
  const [d, setD] = useState(null)
  const [val, setVal] = useState('')
  useEffect(() => { host = (x) => { setD(x); setVal(x.value || '') }; return () => { host = null } }, [])
  useEffect(() => {
    if (!d) return
    const k = (e) => { if (e.key === 'Escape') { d.res(d.type === 'ask' ? null : false); setD(null) } }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [d])
  if (!d) return null
  const close = (r) => { d.res(r); setD(null) }
  const cancel = () => close(d.type === 'ask' ? null : false)
  return (
    <div className="modal-bg" onMouseDown={cancel}>
      <form className="dialog" onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => { e.preventDefault(); if (d.type === 'ask') { if (val.trim()) close(val.trim()) } else close(true) }}>
        <h2>{d.title}</h2>
        {d.type === 'ask'
          ? <label className="field"><span>{d.label || 'Name'}</span>
              <input className="input" autoFocus value={val} placeholder={d.placeholder} onChange={(e) => setVal(e.target.value)} onFocus={(e) => e.target.select()} /></label>
          : <p className="dlg-body">{d.body}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={cancel}>Cancel</button>
          <button className={'btn ' + (d.danger ? 'danger' : 'primary')} autoFocus={d.type === 'confirm'}>{d.confirm || 'OK'}</button>
        </div>
      </form>
    </div>
  )
}

// ---------- popover / menus ----------
export function Popover({ trigger, children, align = 'right', onOpenChange }) {
  const [open, setOpen] = useState(false)
  const ref = useRef()
  const set = (v) => { setOpen(v); onOpenChange && onOpenChange(v) }
  useEffect(() => {
    if (!open) return
    const f = (e) => { if (ref.current && !ref.current.contains(e.target)) set(false) }
    const k = (e) => { if (e.key === 'Escape') set(false) }
    document.addEventListener('pointerdown', f); document.addEventListener('keydown', k)
    return () => { document.removeEventListener('pointerdown', f); document.removeEventListener('keydown', k) }
  }, [open])
  return (
    <div className="pop" ref={ref} onClick={(e) => e.stopPropagation()}>
      {trigger({ open, toggle: () => set(!open) })}
      {open && <div className={'menu ' + align} onClick={() => set(false)}>{children}</div>}
    </div>
  )
}

export function KebabMenu({ items, onOpenChange }) {
  return (
    <Popover onOpenChange={onOpenChange} trigger={({ toggle, open }) => (
      <button className={'icon-btn' + (open ? ' on' : '')} onClick={toggle} aria-label="More actions"><Icon name="more" /></button>
    )}>
      {items.map((it, i) => it === '-' ? <div key={i} className="msep" /> : (
        <button key={i} className={'mitem' + (it.danger ? ' danger' : '')} onClick={it.onClick}>
          {it.icon && <Icon name={it.icon} />}<span>{it.label}</span>
        </button>
      ))}
    </Popover>
  )
}

// ---------- small controls ----------
export function Segmented({ value, options, onChange, size }) {
  return (
    <div className={'seg' + (size ? ' ' + size : '')} role="tablist">
      {options.map((o) => (
        <button key={o.value} role="tab" aria-selected={value === o.value} title={o.title} className={value === o.value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.icon && <Icon name={o.icon} />}{o.label && <span>{o.label}</span>}
        </button>
      ))}
    </div>
  )
}

export function Crumb({ parent, onParent, name, onRename }) {
  const [edit, setEdit] = useState(false)
  const [v, setV] = useState(name)
  const done = (save) => { setEdit(false); if (save && v.trim() && v.trim() !== name) onRename(v.trim()) }
  return (
    <div className="crumb">
      <button className="crumb-parent" onClick={onParent}>{parent}</button>
      <Icon name="chevron-right" size={14} className="crumb-sep" />
      {edit
        ? <input className="crumb-input" autoFocus value={v} onChange={(e) => setV(e.target.value)} onFocus={(e) => e.target.select()}
            onBlur={() => done(true)} onKeyDown={(e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false) }} />
        : <button className="crumb-name" title="Click to rename" onClick={() => { setV(name); setEdit(true) }}>{name}<Icon name="pencil" size={12} /></button>}
    </div>
  )
}

export const timeAgo = (sec) => {
  const s = Math.max(0, Date.now() / 1000 - sec)
  if (s < 45) return 'Just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  if (s < 172800) return 'Yesterday'
  return new Date(sec * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}
export const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

export function Status({ text }) {
  const kind = text.startsWith('Save failed') ? 'bad' : text === 'Saved' ? 'ok' : 'busy'
  return <span className={'status ' + kind} role="status"><i />{text}</span>
}
