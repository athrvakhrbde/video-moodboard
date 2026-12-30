import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import AppBar from './AppBar.jsx'
import Icon from './Icon.jsx'
import { ask, confirmDialog } from './ui.jsx'

const why = (e) => {
  const m = String(e.message || e)
  try { return JSON.parse(m.slice(m.indexOf('{'))).detail || m } catch { return m }
}
const baseName = (f) => (f.name && f.name !== 'image.png' ? f.name.replace(/\.[^.]+$/, '') : 'Pasted image')

const SECTIONS = [['', 'Patterns'], ['rings', 'Rings']]
const SHAPES = [['all', 'All'], ['plain', 'Just the ring'], ['top', 'Something on top']] // inside Rings

export default function Patterns({ go, colorList, onError }) {
  const [items, setItems] = useState(null)
  const [group, setGroup] = useState('') // which section is showing; new images are added to it
  const [shape, setShape] = useState('all')
  const [q, setQ] = useState('')
  const [colors, setColors] = useState([])
  const [open, setOpen] = useState(null)
  const [busy, setBusy] = useState(0) // images still uploading
  const [over, setOver] = useState(false)
  const input = useRef(null)

  useEffect(() => { api.patterns().then(setItems).catch((e) => { setItems([]); onError(why(e)) }) }, [])

  const upload = async (files) => {
    const images = [...files].filter((f) => f.type.startsWith('image/'))
    if (!images.length) return
    setBusy((n) => n + images.length)
    for (const f of images) {
      try {
        const { warning, duplicate, ...p } = await api.addPattern(f, baseName(f), group, group === 'rings' && shape === 'top')
        setItems((l) => [p, ...(l || []).filter((x) => x.id !== p.id)])
        if (warning) onError(warning)
        if (duplicate) onError(`“${p.name}” is already in ${p.group === 'rings' ? 'Rings' : 'Patterns'}.`)
      } catch (e) { onError(`${f.name}: ${why(e)}`) }
      setBusy((n) => n - 1)
    }
  }
  const uploadRef = useRef(upload); uploadRef.current = upload

  useEffect(() => {
    const paste = (e) => { if (e.clipboardData?.files.length) { e.preventDefault(); uploadRef.current(e.clipboardData.files) } }
    const hasFiles = (e) => e.dataTransfer?.types.includes('Files')
    const drag = (e) => { if (hasFiles(e)) { e.preventDefault(); setOver(true) } }
    const leave = (e) => { if (!e.relatedTarget) setOver(false) }
    const drop = (e) => { if (hasFiles(e)) { e.preventDefault(); setOver(false); uploadRef.current(e.dataTransfer.files) } }
    const key = (e) => { if (e.key === 'Escape' && !document.querySelector('.dialog')) setOpen(null) }
    const on = [['paste', paste], ['dragover', drag], ['dragleave', leave], ['drop', drop], ['keydown', key]]
    on.forEach(([n, f]) => window.addEventListener(n, f))
    return () => on.forEach(([n, f]) => window.removeEventListener(n, f))
  }, [])

  const swap = (p) => { setItems((l) => l.map((x) => (x.id === p.id ? p : x))); setOpen((o) => (o?.id === p.id ? p : o)) }
  const rename = async (p) => {
    const name = await ask({ title: 'Rename image', value: p.name, confirm: 'Rename' })
    if (!name || name === p.name) return
    api.renamePattern(p.id, name).then(({ warning, ...n }) => { swap(n); if (warning) onError(warning) }).catch((e) => onError(why(e)))
  }
  const remove = async (p) => {
    if (!(await confirmDialog({ title: `Delete “${p.name}”?`, body: 'This image will be removed from your patterns. This can’t be undone.', confirm: 'Delete', danger: true }))) return
    api.deletePattern(p.id).then((r) => { setItems((l) => l.filter((x) => x.id !== p.id)); setOpen(null); if (r.warning) onError(r.warning) }).catch((e) => onError(why(e)))
  }

  const inGroup = (items || []).filter((p) => (p.group || '') === group)
  const ofShape = (list, s) => (s === 'all' ? list : list.filter((p) => !!p.top === (s === 'top')))
  const shown = ofShape(inGroup, group ? shape : 'all').filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()) && (!colors.length || colors.some((c) => p.families.includes(c))))
  const filtered = !!(q || colors.length || (group && shape !== 'all' && inGroup.length))

  return (
    <div className="shell">
      <AppBar view="patterns" go={go}>
        <label className="search"><Icon name="search" /><input placeholder={group ? 'Search rings' : 'Search patterns'} value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <button className="btn primary owner" onClick={() => input.current.click()} aria-label="Add images"><Icon name="plus" /><span className="lab">Add images</span></button>
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple hidden onChange={(e) => { upload(e.target.files); e.target.value = '' }} />
      </AppBar>
      <main className="page wide">
        <div className="filters">
          <div className="seg" role="group" aria-label="Section">
            {SECTIONS.map(([id, label]) => (
              <button key={id} aria-pressed={group === id} className={group === id ? 'on' : ''} onClick={() => setGroup(id)}>
                {label}{items && <span className="count">{items.filter((p) => (p.group || '') === id).length}</span>}
              </button>
            ))}
          </div>
          {group === 'rings' && (
            <div className="seg" role="group" aria-label="Ring shape">
              {SHAPES.map(([id, label]) => (
                <button key={id} aria-pressed={shape === id} className={shape === id ? 'on' : ''} onClick={() => setShape(id)}>
                  {label}{items && id !== 'all' && <span className="count">{ofShape(inGroup, id).length}</span>}
                </button>
              ))}
            </div>
          )}
          <div className="swatches" role="group" aria-label="Filter by colour">
            {colorList.map((c) => (
              <button key={c.name} title={c.name} aria-pressed={colors.includes(c.name)} className={colors.includes(c.name) ? 'sel' : ''} style={{ background: c.hex }}
                onClick={() => setColors((l) => (l.includes(c.name) ? l.filter((x) => x !== c.name) : [...l, c.name]))} />
            ))}
          </div>
          <span className="hint owner">{busy ? <><i className="spin" /> Uploading {busy}…</> : 'Drop or paste images anywhere on this page.'}</span>
          {filtered && <button className="btn ghost" onClick={() => { setQ(''); setColors([]); setShape('all') }}><Icon name="x" size={14} />Clear</button>}
        </div>

        <div className="grid">
          {shown.map((p) => (
            <figure key={p.id} className="card" style={{ '--ar': `${p.w}/${p.h}` }} onClick={() => setOpen(p)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setOpen(p)}>
              <div className="media"><img src={p.image} alt={p.name} loading="lazy" /></div>
              <div className="hud" onClick={(e) => e.stopPropagation()}>
                <div className="hud-top">
                  <span className="badge">{p.name.slice(0, 28)}</span>
                  <span className="row">
                    <a className="hud-btn" href={p.image} download={`${p.name}.${p.image.split('.').pop()}`} title="Download" aria-label="Download"><Icon name="download" size={14} /></a>
                    <button className="hud-btn" onClick={() => remove(p)} title="Delete" aria-label="Delete"><Icon name="trash" size={14} /></button>
                  </span>
                </div>
              </div>
            </figure>
          ))}
        </div>
        {items && !shown.length && !busy && (
          <div className="empty"><div className="empty-art"><Icon name="image" size={28} /></div>
            <h2>{filtered ? `No ${group || 'patterns'} match` : `No ${group || 'patterns'} yet`}</h2>
            <p>{filtered ? 'Try removing a filter.' : group ? 'Add still images of rings to keep them in their own section.' : 'Add still images: textures, prints, static ads, anything you want to keep by colour.'}</p>
            {!filtered && <button className="btn primary" onClick={() => input.current.click()}>Add images</button>}
          </div>
        )}
      </main>

      {open && (
        <div className="modal-bg" onMouseDown={() => setOpen(null)}>
          <div className="modal" role="dialog" aria-label={open.name} onMouseDown={(e) => e.stopPropagation()}>
            <button className="icon-btn close" onClick={() => setOpen(null)} aria-label="Close"><Icon name="x" /></button>
            <img className="pat-full" src={open.image} alt={open.name} />
            <div className="modal-body">
              <div className="titlerow">
                <div><h2>{open.name}</h2><p className="sub">{open.w} × {open.h}</p></div>
                <div className="row">
                  <span className="dots lg">{open.colors.map((c) => <i key={c.hex} style={{ background: c.hex }} title={c.hex} />)}</span>
                  <button className="btn owner" onClick={() => rename(open)}>Rename</button>
                  <a className="btn" href={open.image} download={`${open.name}.${open.image.split('.').pop()}`}><Icon name="download" />Download</a>
                  <button className="btn owner" onClick={() => remove(open)}><Icon name="trash" />Delete</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
      {over && <div className="dropzone">Drop images to add them</div>}
    </div>
  )
}
