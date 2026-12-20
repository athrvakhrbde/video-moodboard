import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api'
import { DRAG_TYPE } from './ShotCard.jsx'
import AppBar from './AppBar.jsx'
import Icon from './Icon.jsx'
import { Crumb, Segmented, Status } from './ui.jsx'

const VID_TYPE = 'application/x-video-id'
const COLORS = ['#ffd24a', '#7ad0ff', '#9be39b', '#ff9fb2', '#d4b3ff', '#f1efea']
const MEDIA_W = 320
const clamp = (n, a, b) => Math.max(a, Math.min(b, n))
const r2 = (n) => Math.round(n * 100) / 100
const newId = () => Math.random().toString(36).slice(2, 11) + Date.now().toString(36).slice(-4)
const fmtT = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
const hit = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

// ---- PNG export: draws every item (images, notes, text) onto a canvas sized to the content ----
function wrap(ctx, text, maxW) {
  const lines = []
  for (const para of String(text).split('\n')) {
    let line = ''
    for (const word of para.split(' ')) {
      const t = line ? line + ' ' + word : word
      if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = word } else line = t
    }
    lines.push(line)
  }
  return lines
}
const loadImg = (src) => new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = src })

async function exportPng(name, items, imageOf, labelOf) {
  const pad = 48
  const minX = Math.min(...items.map((i) => i.x)), minY = Math.min(...items.map((i) => i.y))
  const maxX = Math.max(...items.map((i) => i.x + i.w)), maxY = Math.max(...items.map((i) => i.y + i.h))
  const bw = maxX - minX + pad * 2, bh = maxY - minY + pad * 2 + 40
  const scale = Math.min(2, 4096 / Math.max(bw, bh))
  const cv = document.createElement('canvas')
  cv.width = Math.round(bw * scale); cv.height = Math.round(bh * scale)
  const g = cv.getContext('2d')
  g.scale(scale, scale)
  g.fillStyle = '#17171a'; g.fillRect(0, 0, bw, bh)
  g.fillStyle = '#f1efea'; g.font = '600 22px system-ui, sans-serif'; g.fillText(name, pad, pad - 14)
  g.translate(pad - minX, pad - minY + 20)
  const imgs = await Promise.all(items.map((i) => (i.kind === 'media' && imageOf(i) ? loadImg(imageOf(i)) : null)))
  items.forEach((it, k) => {
    g.save()
    g.beginPath(); g.roundRect(it.x, it.y, it.w, it.h, it.kind === 'text' ? 0 : 10)
    if (it.kind === 'media') {
      g.clip(); g.fillStyle = '#000'; g.fillRect(it.x, it.y, it.w, it.h)
      const im = imgs[k]
      if (im) {
        const s = Math.max(it.w / im.naturalWidth, it.h / im.naturalHeight), dw = im.naturalWidth * s, dh = im.naturalHeight * s
        g.drawImage(im, it.x + (it.w - dw) / 2, it.y + (it.h - dh) / 2, dw, dh)
      }
      g.font = '12px system-ui, sans-serif'
      const label = labelOf(it), tw = Math.min(g.measureText(label).width + 14, it.w - 12)
      g.fillStyle = '#000b'; g.beginPath(); g.roundRect(it.x + 6, it.y + it.h - 26, tw, 20, 10); g.fill()
      g.fillStyle = '#fff'; g.save(); g.beginPath(); g.rect(it.x + 6, it.y + it.h - 26, tw, 20); g.clip()
      g.fillText(label, it.x + 13, it.y + it.h - 12); g.restore()
    } else if (it.kind === 'note') {
      g.clip(); g.fillStyle = it.color || COLORS[0]; g.fillRect(it.x, it.y, it.w, it.h)
      g.fillStyle = '#111'; g.font = '16px system-ui, sans-serif'
      wrap(g, it.text || '', it.w - 24).forEach((l, n) => g.fillText(l, it.x + 12, it.y + 28 + n * 22))
    } else {
      g.fillStyle = it.color || '#f1efea'; g.font = `600 ${it.size || 28}px system-ui, sans-serif`
      wrap(g, it.text || '', it.w).forEach((l, n) => g.fillText(l, it.x, it.y + (it.size || 28) * 1.1 + n * (it.size || 28) * 1.25))
    }
    g.restore()
  })
  const blob = await new Promise((r) => cv.toBlob(r, 'image/png'))
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `${name.replace(/[^\w\- ]+/g, '').trim() || 'canvas'}.png`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}

const MINR = 0.2
const fmtP = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`

// Range trimmer for a video tile: drag the handles to choose which part of the video the tile plays,
// drag in the track to move the marker (the tile previews that moment, and comments attach to it).
function Trimmer({ it, title, dur, bounds, pins, mark, onMark, onBegin, onTrim, onSet, onComment, count }) {
  const tr = useRef(), frozen = useRef(null)
  const [full, setFull] = useState(false)
  // the track shows the clip's neighbourhood (so handles stay easy to grab); "Full" shows the whole video
  const pad = Math.max(8, (it.end - it.start) * 0.6)
  const live = full ? [0, dur] : [Math.max(0, it.start - pad), Math.min(dur, it.end + pad)]
  const [lo, hi] = frozen.current || live, span = Math.max(hi - lo, 0.5)
  const pct = (t) => `${(clamp((t - lo) / span, 0, 1)) * 100}%`
  const tAt = (ev) => { const r = tr.current.getBoundingClientRect(); return clamp(lo + ((ev.clientX - r.left) / r.width) * span, 0, dur) }
  const snapT = (t) => {
    const w = tr.current.getBoundingClientRect().width, tol = (7 / w) * span
    let best = t, bd = tol
    for (const b of bounds) { const d = Math.abs(b - t); if (d < bd) { bd = d; best = b } }
    return r2(best)
  }
  const grab = (e, side) => {
    e.stopPropagation(); e.preventDefault()
    const s0 = it.start, e0 = it.end
    frozen.current = [lo, hi]
    onBegin()
    const move = (ev) => {
      const t = snapT(tAt(ev))
      if (side === 'l') onTrim(clamp(t, 0, e0 - MINR), e0)
      else onTrim(s0, clamp(t, s0 + MINR, dur))
    }
    const up = () => { frozen.current = null; window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }
  const scrub = (e) => {
    e.preventDefault()
    const go = (ev) => onMark(clamp(r2(tAt(ev)), it.start, it.end))
    go(e)
    const up = () => { window.removeEventListener('pointermove', go); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', go); window.addEventListener('pointerup', up)
  }
  const num = (side) => (
    <input key={side + it.start + ':' + it.end} className="tnum" type="number" step="0.1" min="0" max={dur} aria-label={side === 'l' ? 'Start (seconds)' : 'End (seconds)'}
      defaultValue={(side === 'l' ? it.start : it.end).toFixed(1)}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur() }}
      onBlur={(e) => {
        const v = parseFloat(e.target.value)
        if (!isFinite(v)) return
        if (side === 'l') { const s = r2(clamp(v, 0, it.end - MINR)); if (s !== it.start) onSet(s, it.end) }
        else { const en = r2(clamp(v, it.start + MINR, dur)); if (en !== it.end) onSet(it.start, en) }
      }} />
  )
  return (
    <div className="cv-ui trimbar" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <div className="trim-head">
        <b title={title}>{title}</b>
        <span className="sp" />
        <label>In {num('l')}</label>
        <label>Out {num('r')}</label>
        <span className="tlen">{fmtP(it.end - it.start)} long</span>
        <button className="btn sm" onClick={onComment} title="Comment at the marker (C)"><Icon name="comment" size={14} />Comment{count ? <span className="count">{count}</span> : null}</button>
      </div>
      <div className="trim-track" ref={tr} onPointerDown={scrub}>
        {bounds.filter((b) => b > lo && b < hi).map((b, k) => <i key={k} className="cut" style={{ left: pct(b) }} />)}
        <div className="win" style={{ left: pct(it.start), width: `calc(${pct(it.end)} - ${pct(it.start)})` }} />
        <b className="th l" style={{ left: pct(it.start) }} onPointerDown={(e) => grab(e, 'l')} title="Drag to trim the start" />
        <b className="th r" style={{ left: pct(it.end) }} onPointerDown={(e) => grab(e, 'r')} title="Drag to trim the end" />
        {pins.filter((p) => p.at >= lo && p.at <= hi).map((p) => <u key={p.id} className={'tpin' + (p.resolved ? ' done' : '')} style={{ left: pct(p.at) }} title={p.text} />)}
        <s className="tmark" style={{ left: pct(mark) }} />
      </div>
      <div className="trim-foot"><span>{fmtP(lo)}</span><span className="mk">Marker {fmtP(mark)}</span><button className="tfull" onClick={() => setFull((f) => !f)} title="Show the whole video or just around the clip">{full ? 'Zoom to clip' : 'Show full video'}</button><span>{fmtP(hi)}</span></div>
    </div>
  )
}

export default function Canvas({ doc, onRename, onSaved, shots, videos, timelines, onToTimeline, view, go }) {
  const activeId = doc.id
  const [items, setItemsRaw] = useState([])
  const itemsRef = useRef([])
  const past = useRef([]), future = useRef([])
  const dirty = useRef(false), inflight = useRef(false), saveTimer = useRef()
  const [status, setStatus] = useState('Saved')
  const [sel, setSelRaw] = useState([])
  const selRef = useRef([])
  const [tool, setToolRaw] = useState('select')
  const toolRef = useRef('select')
  const [vw, setVw] = useState({ x: 60, y: 60, z: 1 })
  const vwRef = useRef(vw)
  const [playingId, setPlayingId] = useState(null)
  const [editingId, setEditingId] = useState(null)
  const [marquee, setMarquee] = useState(null)
  const [tab, setTab] = useState('shots')
  const [vf, setVf] = useState('')
  const [busy, setBusy] = useState(false)
  const [panning, setPanning] = useState(false)
  const space = useRef(false)
  const stagger = useRef(0)
  const draft = useRef(null) // text typed into the open editor, committed explicitly (blur is unreliable on unmount)
  const [comments, setComments] = useState([])
  const [cpanel, setCpanel] = useState(false)
  const [ctext, setCtext] = useState('')
  const [hl, setHl] = useState(null)
  const [mark, setMark] = useState(null)     // {id, t}: marker position (source seconds) inside the selected tile
  const composer = useRef()
  const cRef = useRef()
  const activeRef = useRef(activeId); activeRef.current = activeId
  const savedCb = useRef(onSaved); savedCb.current = onSaved

  const videoById = useMemo(() => Object.fromEntries(videos.map((v) => [v.id, v])), [videos])
  const shotById = useMemo(() => Object.fromEntries(shots.map((s) => [s.id, s])), [shots])
  const shotsByVideo = useMemo(() => {
    const m = {}
    for (const s of shots) (m[s.video_id] ||= []).push(s)
    for (const k in m) m[k].sort((a, b) => a.start - b.start)
    return m
  }, [shots])
  const thumbOf = (it) => (it.shot_id && shotById[it.shot_id]) ||
    (shotsByVideo[it.video_id] || []).find((s) => s.start <= it.start + 0.001 && s.end > it.start) || (shotsByVideo[it.video_id] || [])[0]
  const aspectOf = (spec) => { const s = thumbOf(spec); return s ? s.w / s.h : 16 / 9 }
  const labelOf = (it) => `${(videoById[it.video_id]?.title || 'video').slice(0, 34)} · ${fmtT(it.start)}–${fmtT(it.end)}`

  const setSel = (ids) => { selRef.current = ids; setSelRaw(ids) }
  const setTool = (t) => { toolRef.current = t; setToolRaw(t) }
  const setView2 = (v) => { vwRef.current = v; setVw(v) }

  // ---- persistence ----------------------------------------------------------------------------
  const flush = useCallback(async () => {
    clearTimeout(saveTimer.current)
    if (!dirty.current || !activeRef.current) return
    if (inflight.current) { saveTimer.current = setTimeout(flush, 300); return }
    inflight.current = true; dirty.current = false; setStatus('Saving…')
    try {
      const d = await api.saveCanvas(activeRef.current, itemsRef.current)
      savedCb.current(d)
      if (!dirty.current) setStatus('Saved')
    } catch (e) { dirty.current = true; setStatus('Save failed: ' + String(e.message || e).slice(0, 80)) }
    finally { inflight.current = false }
  }, [])
  const setItems = (next) => {
    itemsRef.current = next; setItemsRaw(next); dirty.current = true; setStatus('Unsaved…')
    clearTimeout(saveTimer.current); saveTimer.current = setTimeout(flush, 600)
  }
  const pushHistory = () => { past.current.push(itemsRef.current); if (past.current.length > 100) past.current.shift(); future.current = [] }
  const commit = (next) => { pushHistory(); setItems(next) }
  useEffect(() => () => { flush() }, [flush])

  useEffect(() => { // switch canvas
    clearTimeout(saveTimer.current)
    const arr = doc ? doc.items : []
    itemsRef.current = arr; setItemsRaw(arr)
    past.current = []; future.current = []; dirty.current = false; setStatus('Saved')
    setSel([]); setPlayingId(null); draft.current = null; setEditingId(null); setMark(null); setHl(null); setComments([])
    if (activeId) api.canvasComments(activeId).then((l) => { if (activeRef.current === activeId) setComments(l) }).catch(() => {})
    let v = { x: 60, y: 60, z: 1 }
    try { const s = JSON.parse(localStorage.getItem('cv-view-' + activeId)); if (s && isFinite(s.x + s.y + s.z)) v = s } catch {}
    setView2(v)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId])
  useEffect(() => { if (activeId) localStorage.setItem('cv-view-' + activeId, JSON.stringify(vw)) }, [vw, activeId])

  // ---- view: zoom / pan ------------------------------------------------------------------------
  const zoomAt = (px, py, f) => {
    const v = vwRef.current, z = clamp(v.z * f, 0.05, 4)
    setView2({ z, x: px - (px - v.x) * (z / v.z), y: py - (py - v.y) * (z / v.z) })
  }
  const zoomCenter = (f) => { const r = cRef.current.getBoundingClientRect(); zoomAt(r.width / 2, r.height / 2, f) }
  const fit = (arr = itemsRef.current) => {
    const r = cRef.current.getBoundingClientRect()
    if (!arr.length) return setView2({ x: 60, y: 60, z: 1 })
    const minX = Math.min(...arr.map((i) => i.x)), minY = Math.min(...arr.map((i) => i.y))
    const maxX = Math.max(...arr.map((i) => i.x + i.w)), maxY = Math.max(...arr.map((i) => i.y + i.h))
    const z = clamp(Math.min((r.width - 120) / (maxX - minX), (r.height - 120) / (maxY - minY)), 0.05, 1.5)
    setView2({ z, x: (r.width - (maxX - minX) * z) / 2 - minX * z, y: (r.height - (maxY - minY) * z) / 2 - minY * z })
  }
  useEffect(() => { // wheel needs a non-passive listener so we can stop the page from scrolling/zooming
    const el = cRef.current
    if (!el) return
    const onWheel = (e) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      if (e.ctrlKey || e.metaKey) zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-clamp(e.deltaY, -40, 40) * 0.01))
      else { const v = vwRef.current; setView2({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }) }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])
  const toWorld = (cx, cy) => { const r = cRef.current.getBoundingClientRect(), v = vwRef.current; return { x: (cx - r.left - v.x) / v.z, y: (cy - r.top - v.y) / v.z } }
  const centerWorld = () => { const r = cRef.current.getBoundingClientRect(); return toWorld(r.left + r.width / 2, r.top + r.height / 2) }

  // ---- adding things ---------------------------------------------------------------------------
  const nextAt = () => { const c = centerWorld(), o = (stagger.current++ % 8) * 28; return { x: c.x + o, y: c.y + o } }
  const makeMedia = (spec, at) => {
    const w = spec.w || MEDIA_W, h = r2(w / aspectOf(spec))
    return { id: newId(), kind: 'media', video_id: spec.video_id, start: r2(spec.start), end: r2(spec.end), ...(spec.shot_id ? { shot_id: spec.shot_id } : {}), w, h, x: r2(at.x - w / 2), y: r2(at.y - h / 2) }
  }
  const addMedia = (spec, at = nextAt()) => {
    const it = makeMedia(spec, at)
    commit([...itemsRef.current, it]); setSel([it.id])
  }
  const addShot = (s, at) => addMedia({ video_id: s.video_id, start: s.start, end: s.end, shot_id: s.id }, at)
  const addVideo = (v, at) => addMedia({ video_id: v.id, start: 0, end: r2(v.duration) }, at)
  const addTimeline = (t) => {
    if (!activeId || !t.clips.length) return
    const c = centerWorld(), W = 240
    // tiles in playback order (layers sit at their own time), bringing the timeline's comments along
    const ordered = [...t.clips].sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || a.track - b.track)
    const row = ordered.map((k) => makeMedia({ video_id: k.video_id, start: k.start, end: k.end, shot_id: k.shot_id, w: W }, { x: 0, y: 0 }))
    let x = c.x - (row.length * (W + 20)) / 2
    row.forEach((it) => { it.x = r2(x); it.y = r2(c.y - it.h / 2); x += W + 20 })
    commit([...itemsRef.current, ...row]); setSel(row.map((i) => i.id))
    api.comments(t.id).then(async (tcs) => {
      const made = []
      for (const cm of tcs) {
        const tile = row.find((it) => it.video_id === cm.video_id && cm.at >= it.start - 0.001 && cm.at <= it.end + 0.001)
        if (!tile) continue
        try { made.push(await api.addCanvasComment(activeId, { item_id: tile.id, at: cm.at, text: cm.text })) } catch {}
      }
      if (made.length && activeRef.current === activeId) setComments((x) => [...x, ...made])
    }).catch(() => {})
  }
  // trimmed tiles -> clips on a timeline (left to right), keeping their comments' timestamps
  const sendToTimeline = () => {
    const tiles = itemsRef.current.filter((i) => selRef.current.includes(i.id) && i.kind === 'media' && videoById[i.video_id]?.platform === 'youtube')
      .sort((a, b) => a.x - b.x || a.y - b.y)
    if (tiles.length && onToTimeline) onToTimeline(tiles.map((i) => ({ video_id: i.video_id, start: i.start, end: i.end, ...(i.shot_id ? { shot_id: i.shot_id } : {}) })))
  }
  const addText = (kind, at) => {
    const it = kind === 'note'
      ? { id: newId(), kind, x: r2(at.x - 110), y: r2(at.y - 80), w: 220, h: 160, text: '', color: COLORS[0] }
      : { id: newId(), kind, x: r2(at.x - 8), y: r2(at.y - 20), w: 300, h: 44, size: 28, text: '', color: '#f1efea' }
    commit([...itemsRef.current, it]); setSel([it.id]); startEdit(it.id); setTool('select')
  }

  // ---- editing actions -------------------------------------------------------------------------
  const del = () => { if (!selRef.current.length) return; commit(itemsRef.current.filter((i) => !selRef.current.includes(i.id))); setSel([]) }
  const dup = () => {
    const src = itemsRef.current.filter((i) => selRef.current.includes(i.id))
    if (!src.length) return
    const copies = src.map((i) => ({ ...i, id: newId(), x: r2(i.x + 24), y: r2(i.y + 24) }))
    commit([...itemsRef.current, ...copies]); setSel(copies.map((c) => c.id))
    const mine = comments.filter((c) => src.some((i) => i.id === c.item_id))
    if (mine.length) Promise.all(mine.map((c) => api.addCanvasComment(activeId, { item_id: copies[src.findIndex((i) => i.id === c.item_id)].id, at: c.at ?? undefined, text: c.text }).catch(() => null)))
      .then((made) => { if (activeRef.current === activeId) setComments((x) => [...x, ...made.filter(Boolean)]) })
  }
  const order = (front) => {
    const s = selRef.current, a = itemsRef.current.filter((i) => s.includes(i.id)), b = itemsRef.current.filter((i) => !s.includes(i.id))
    commit(front ? [...b, ...a] : [...a, ...b])
  }
  const recolor = (color) => commit(itemsRef.current.map((i) => (selRef.current.includes(i.id) && i.kind !== 'media' ? { ...i, color } : i)))
  const undo = () => { const p = past.current.pop(); if (!p) return; future.current.push(itemsRef.current); setItems(p); setSel([]) }
  const redo = () => { const n = future.current.pop(); if (!n) return; past.current.push(itemsRef.current); setItems(n); setSel([]) }
  const nudge = (dx, dy) => { if (!selRef.current.length) return; commit(itemsRef.current.map((i) => (selRef.current.includes(i.id) ? { ...i, x: r2(i.x + dx), y: r2(i.y + dy) } : i))) }
  const setText = (id, text) => {
    const cur = itemsRef.current.find((i) => i.id === id)
    if (!cur || cur.text === text) return
    commit(itemsRef.current.map((i) => (i.id === id ? { ...i, text } : i)))
  }
  const endEdit = () => {
    const d = draft.current
    draft.current = null
    if (d) setText(d.id, d.text)
    setEditingId(null)
  }
  const startEdit = (id) => { draft.current = null; setEditingId(id) }

  // ---- trim ------------------------------------------------------------------------------------
  // trimTo: live while dragging (history was pushed once by trimBegin). trimSet: one committed edit (typed numbers).
  const trimBegin = () => pushHistory()
  const trimTo = (id, start, end) => setItems(itemsRef.current.map((i) => (i.id === id ? { ...i, start: r2(start), end: r2(end), shot_id: undefined } : i)))
  const trimSet = (id, start, end) => commit(itemsRef.current.map((i) => (i.id === id ? { ...i, start: r2(start), end: r2(end), shot_id: undefined } : i)))
  const markOf = (it) => clamp(mark && mark.id === it.id ? mark.t : it.start, it.start, it.end)

  // ---- comments: pinned to a tile (and a moment inside it) or to the whole canvas ----------------
  const itemLabel = (it) => (!it ? 'Removed item' : it.kind === 'media' ? (videoById[it.video_id]?.title || 'video').slice(0, 30) : it.kind === 'note' ? 'Sticky note' : 'Text')
  const inRange = (cm, it) => !it || cm.at == null || it.kind !== 'media' || (cm.at >= it.start - 0.001 && cm.at <= it.end + 0.001)
  const openComposer = () => { setCpanel(true); setTimeout(() => composer.current && composer.current.focus(), 50) }
  const target = () => {
    const s = itemsRef.current.filter((i) => selRef.current.includes(i.id))
    if (s.length !== 1) return null
    return s[0]
  }
  const addComment = async () => {
    const text = ctext.trim(), t = target()
    if (!text || !activeId) return
    try {
      const body = { text }
      if (t) { body.item_id = t.id; if (t.kind === 'media') body.at = markOf(t) }
      const cm = await api.addCanvasComment(activeId, body)
      setComments((x) => [...x, cm]); setCtext(''); setHl(cm.id)
    } catch (e) { setStatus('Comment failed: ' + String(e.message || e).slice(0, 80)) }
  }
  const patchComment = (cm, body) => api.patchCanvasComment(activeId, cm.id, body).then((u) => setComments((x) => x.map((k) => (k.id === u.id ? u : k)))).catch((e) => setStatus('Comment failed: ' + String(e.message || e).slice(0, 80)))
  const removeComment = (cm) => api.deleteCanvasComment(activeId, cm.id).then(() => setComments((x) => x.filter((k) => k.id !== cm.id))).catch(() => {})
  const jump = (cm) => {
    setHl(cm.id)
    const it = itemsRef.current.find((i) => i.id === cm.item_id)
    if (!it) return
    setSel([it.id])
    if (it.kind === 'media' && cm.at != null && inRange(cm, it)) setMark({ id: it.id, t: cm.at })
    const r = cRef.current.getBoundingClientRect(), z = vwRef.current.z
    setView2({ z, x: r.width / 2 - (it.x + it.w / 2) * z, y: r.height / 2 - (it.y + it.h / 2) * z })
  }

  // ---- pointer interactions --------------------------------------------------------------------
  const panMode = (e) => e.button === 1 || space.current || toolRef.current === 'hand'
  const startPan = (e) => {
    e.preventDefault()
    const x0 = e.clientX, y0 = e.clientY, v0 = vwRef.current
    setPanning(true)
    const move = (ev) => setView2({ ...v0, x: v0.x + ev.clientX - x0, y: v0.y + ev.clientY - y0 })
    const up = () => { setPanning(false); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }
  const onBgDown = (e) => {
    if (e.target.closest('.ci') || e.target.closest('.cv-ui')) return
    if (panMode(e)) return startPan(e)
    endEdit()
    if (toolRef.current === 'note' || toolRef.current === 'text') return addText(toolRef.current, toWorld(e.clientX, e.clientY))
    const r = cRef.current.getBoundingClientRect()
    const x0 = e.clientX, y0 = e.clientY, base = e.shiftKey ? selRef.current : []
    let moved = false
    const move = (ev) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return
      moved = true
      const a = toWorld(x0, y0), b = toWorld(ev.clientX, ev.clientY)
      const box = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }
      setMarquee({ left: Math.min(x0, ev.clientX) - r.left, top: Math.min(y0, ev.clientY) - r.top, width: Math.abs(ev.clientX - x0), height: Math.abs(ev.clientY - y0) })
      setSel([...new Set([...base, ...itemsRef.current.filter((i) => hit(box, i)).map((i) => i.id)])])
    }
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up)
      setMarquee(null)
      if (!moved && !e.shiftKey) setSel([])
    }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }
  const onItemDown = (e, it) => {
    if (panMode(e)) return // let the background handler pan
    if (editingId === it.id) return
    if (editingId) endEdit()
    e.stopPropagation()
    if (e.button !== 0) return
    let ids = selRef.current
    if (e.shiftKey) {
      if (ids.includes(it.id)) { setSel(ids.filter((x) => x !== it.id)); return }
      ids = [...ids, it.id]; setSel(ids)
    } else if (!ids.includes(it.id)) { ids = [it.id]; setSel(ids) }
    const starts = new Map(itemsRef.current.filter((i) => ids.includes(i.id)).map((i) => [i.id, { x: i.x, y: i.y }]))
    const x0 = e.clientX, y0 = e.clientY
    let moved = false
    const move = (ev) => {
      const z = vwRef.current.z, dx = (ev.clientX - x0) / z, dy = (ev.clientY - y0) / z
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 3) return
      if (!moved) { moved = true; pushHistory() }
      setItems(itemsRef.current.map((i) => (starts.has(i.id) ? { ...i, x: r2(starts.get(i.id).x + dx), y: r2(starts.get(i.id).y + dy) } : i)))
    }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }
  const startResize = (e, it) => {
    e.stopPropagation(); e.preventDefault()
    const x0 = e.clientX, y0 = e.clientY, ar = it.w / it.h
    pushHistory()
    const move = (ev) => {
      const z = vwRef.current.z, dx = (ev.clientX - x0) / z, dy = (ev.clientY - y0) / z
      const w = Math.max(60, it.w + dx), h = it.kind === 'media' ? w / ar : Math.max(32, it.h + dy)
      setItems(itemsRef.current.map((i) => (i.id === it.id ? { ...i, w: r2(w), h: r2(h) } : i)))
    }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }
  const mediaTypes = (e) => e.dataTransfer.types.includes(DRAG_TYPE) || e.dataTransfer.types.includes(VID_TYPE)
  const onDrop = (e) => {
    e.preventDefault()
    const at = toWorld(e.clientX, e.clientY)
    const sid = Number(e.dataTransfer.getData(DRAG_TYPE)), vid = e.dataTransfer.getData(VID_TYPE)
    if (sid && shotById[sid]) addShot(shotById[sid], at)
    else if (vid && videoById[vid]) addVideo(videoById[vid], at)
  }

  // ---- keyboard --------------------------------------------------------------------------------
  const act = useRef({}); act.current = { del, dup, undo, redo, nudge, fit, order, openComposer }
  useEffect(() => {
    const kd = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return
      const a = act.current, mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase()
      if (e.code === 'Space') { e.preventDefault(); space.current = true; setPanning(true) }
      else if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? a.redo() : a.undo() }
      else if (mod && k === 'y') { e.preventDefault(); a.redo() }
      else if (mod && k === 'd') { e.preventDefault(); a.dup() }
      else if (mod && k === 'a') { e.preventDefault(); setSel(itemsRef.current.map((i) => i.id)) }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); a.del() }
      else if (e.key === 'Escape') { setSel([]); setTool('select'); setPlayingId(null) }
      else if (e.shiftKey && e.key === '!') { e.preventDefault(); a.fit() }
      else if (e.shiftKey && e.key === ')') { e.preventDefault(); const r = cRef.current.getBoundingClientRect(); zoomAt(r.width / 2, r.height / 2, 1 / vwRef.current.z) }
      else if (!mod && k === 'c') { e.preventDefault(); a.openComposer() }
      else if (!mod && k === 'v') setTool('select')
      else if (!mod && k === 'h') setTool('hand')
      else if (!mod && k === 'n') setTool('note')
      else if (!mod && k === 't') setTool('text')
      else if (e.key === ']') a.order(true)
      else if (e.key === '[') a.order(false)
      else if (e.key.startsWith('Arrow')) {
        e.preventDefault()
        const d = e.shiftKey ? 10 : 1
        a.nudge(e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0, e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0)
      }
    }
    const ku = (e) => { if (e.code === 'Space') { space.current = false; setPanning(false) } }
    window.addEventListener('keydown', kd); window.addEventListener('keyup', ku)
    return () => { window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku) }
  }, [])

  // ---- render ----------------------------------------------------------------------------------
  const selItems = items.filter((i) => sel.includes(i.id))
  const shotList = shots.filter((s) => s.embed.kind === 'youtube' && (!vf || s.video_id === vf))
  const ytVideos = videos.filter((v) => v.platform === 'youtube')
  const embedSrc = (it) => {
    const v = videoById[it.video_id]
    if (!v || v.platform !== 'youtube') return null
    return `https://www.youtube-nocookie.com/embed/${v.native_id}?start=${Math.floor(it.start)}&end=${Math.ceil(it.end)}&autoplay=1&mute=1&controls=0&loop=1&playlist=${v.native_id}&modestbranding=1&playsinline=1&rel=0&disablekb=1`
  }
  const cursor = panning || tool === 'hand' ? (panning ? 'grabbing' : 'grab') : tool === 'note' || tool === 'text' ? 'crosshair' : 'default'

  return (
    <div className="canvasapp">
      <AppBar view={view} go={go}>
        <Crumb parent="Canvases" onParent={() => go('canvases')} name={doc.name} onRename={onRename} />
        <span className="sp" />
        <div className="tools" role="toolbar" aria-label="Tools">
          {[['select', 'cursor', 'Select (V)'], ['hand', 'hand', 'Pan (H, or hold Space)'], ['note', 'note', 'Sticky note (N)'], ['text', 'text', 'Text (T)']].map(([k, ic, t]) => (
            <button key={k} className={tool === k ? 'on' : ''} title={t} aria-label={t} aria-pressed={tool === k} onClick={() => setTool(k)}><Icon name={ic} /></button>
          ))}
        </div>
        <button className={'btn ghost' + (cpanel ? ' on' : '')} aria-label="Comments" title="Comments (C)" onClick={() => setCpanel((o) => !o)}>
          <Icon name="comment" /><span className="lab">Comments</span>{comments.filter((c) => !c.resolved).length ? <span className="count">{comments.filter((c) => !c.resolved).length}</span> : null}
        </button>
        <div className="btn-group">
          <button className="icon-btn" onClick={undo} disabled={!past.current.length} title="Undo (Ctrl/⌘Z)" aria-label="Undo"><Icon name="undo" /></button>
          <button className="icon-btn" onClick={redo} disabled={!future.current.length} title="Redo" aria-label="Redo"><Icon name="redo" /></button>
        </div>
        <Status text={status} />
        <button className="btn primary" aria-label="Export PNG" title="Export PNG" disabled={!items.length || busy} onClick={async () => { setBusy(true); try { await exportPng(doc.name, items, (i) => thumbOf(i)?.image, labelOf) } finally { setBusy(false) } }}><Icon name="download" /><span className="lab">{busy ? 'Rendering…' : 'Export PNG'}</span></button>
      </AppBar>

      <div className={'cv-mid' + (cpanel ? ' with-c' : '')}>
        <aside className="bin">
          <Segmented value={tab} onChange={setTab} options={[{ value: 'shots', label: 'Shots' }, { value: 'videos', label: 'Videos' }, { value: 'tl', label: 'Timelines' }]} />
          {tab === 'shots' && <>
            <select className="select" value={vf} onChange={(e) => setVf(e.target.value)}>
              <option value="">All videos</option>
              {videos.map((v) => <option key={v.id} value={v.id}>{v.title.slice(0, 40)}</option>)}
            </select>
            <div className="binlist grid2">
              {shotList.map((s) => (
                <div key={s.id} className="bitem" draggable title="Click to add, or drag onto the canvas"
                  onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, String(s.id)); e.dataTransfer.effectAllowed = 'copy' }}
                  onClick={() => addShot(s)}>
                  <img src={s.image} alt="" loading="lazy" draggable={false} /><span>{s.length}s</span>
                </div>
              ))}
            </div>
          </>}
          {tab === 'videos' && (
            <div className="binlist">
              <p className="hint">Add a whole video as a playable tile.</p>
              {ytVideos.map((v) => (
                <div key={v.id} className="vitem" draggable
                  onDragStart={(e) => { e.dataTransfer.setData(VID_TYPE, v.id); e.dataTransfer.effectAllowed = 'copy' }}
                  onClick={() => addVideo(v)}>
                  <img src={v.thumb} alt="" loading="lazy" draggable={false} />
                  <div><b>{v.title.slice(0, 44)}</b><small>{fmtT(v.duration)}</small></div>
                </div>
              ))}
            </div>
          )}
          {tab === 'tl' && (
            <div className="binlist">
              <p className="hint">Drop a timeline’s clips onto the canvas as a row of playable tiles.</p>
              {timelines.length === 0 && <p className="hint">No timelines yet. Build one in the Timelines section.</p>}
              {timelines.map((t) => (
                <div key={t.id} className="vitem" onClick={() => addTimeline(t)}>
                  <div className="tlthumb" style={t.clips[0]?.image ? { backgroundImage: `url(${t.clips[0].image})` } : undefined} />
                  <div><b>{t.name}</b><small>{t.clips.length} clips · {fmtT(t.duration)} · click to add</small></div>
                </div>
              ))}
            </div>
          )}
        </aside>

        <div className="cv" ref={cRef} style={{ cursor, '--z': vw.z, backgroundSize: `${24 * vw.z}px ${24 * vw.z}px`, backgroundPosition: `${vw.x}px ${vw.y}px` }}
          onPointerDown={onBgDown}
          onDragOver={(e) => { if (mediaTypes(e)) e.preventDefault() }} onDrop={onDrop}>
          <div className="world" style={{ transform: `translate(${vw.x}px, ${vw.y}px) scale(${vw.z})` }}>
            {items.map((it) => {
              const selected = sel.includes(it.id)
              const base = { left: it.x, top: it.y, width: it.w, height: it.h }
              const one = selected && sel.length === 1
              const handle = one && editingId !== it.id && <b className="rz" onPointerDown={(e) => startResize(e, it)} />
              if (it.kind === 'media') {
                const preview = selected && sel.length === 1 && mark && mark.id === it.id
                  ? (shotsByVideo[it.video_id] || []).find((s) => s.start <= markOf(it) + 0.001 && s.end > markOf(it)) : null
                const th = preview || thumbOf(it), src = embedSrc(it), playing = playingId === it.id
                const cms = comments.filter((c) => c.item_id === it.id)
                return (
                  <div key={it.id} className={'ci media' + (selected ? ' sel' : '')} style={base}
                    onPointerDown={(e) => onItemDown(e, it)} onDoubleClick={() => src && setPlayingId(playing ? null : it.id)}>
                    {th && <img src={th.image} alt="" draggable={false} />}
                    {playing && src && <iframe src={src} title="clip" allow="autoplay; encrypted-media" />}
                    <span className="cap">{labelOf(it)}</span>
                    {cms.length > 0 && (
                      <>
                        <button className="cbadge" title={`${cms.length} comment${cms.length > 1 ? 's' : ''}`} onPointerDown={(e) => e.stopPropagation()}
                          onClick={() => { setCpanel(true); jump(cms[0]) }}><Icon name="comment" size={11} />{cms.length}</button>
                        {cms.filter((c) => c.at != null && inRange(c, it)).map((c) => (
                          <u key={c.id} className={'cpin' + (c.resolved ? ' done' : '') + (hl === c.id ? ' hl' : '')} title={c.text}
                            style={{ left: `${((c.at - it.start) / Math.max(it.end - it.start, 0.01)) * 100}%` }}
                            onPointerDown={(e) => e.stopPropagation()} onClick={() => { setCpanel(true); jump(c) }} />
                        ))}
                      </>
                    )}
                    {src
                      ? <button className="pl" title={playing ? 'Stop' : 'Play in place'} onPointerDown={(e) => e.stopPropagation()} onClick={() => setPlayingId(playing ? null : it.id)}><Icon name={playing ? 'pause' : 'play'} size={14} /></button>
                      : <a className="pl" title="Open on X" href={videoById[it.video_id]?.url} target="_blank" rel="noreferrer" onPointerDown={(e) => e.stopPropagation()}><Icon name="external" size={14} /></a>}
                    {handle}
                  </div>
                )
              }
              const editing = editingId === it.id
              return (
                <div key={it.id} className={'ci ' + it.kind + (selected ? ' sel' : '')}
                  style={{ ...base, ...(it.kind === 'note' ? { background: it.color || COLORS[0] } : { color: it.color || '#f1efea', fontSize: it.size || 28 }) }}
                  onPointerDown={(e) => onItemDown(e, it)} onDoubleClick={() => startEdit(it.id)}>
                  {editing
                    ? <textarea autoFocus defaultValue={it.text} placeholder={it.kind === 'note' ? 'Type a note…' : 'Text'}
                        onChange={(e) => { draft.current = { id: it.id, text: e.target.value } }}
                        onBlur={endEdit}
                        onKeyDown={(e) => { if (e.key === 'Escape') endEdit(); e.stopPropagation() }}
                        onPointerDown={(e) => e.stopPropagation()} style={{ fontSize: it.kind === 'text' ? it.size || 28 : 16 }} />
                    : <div className="txt" style={{ fontSize: it.kind === 'text' ? it.size || 28 : 16 }}>{it.text || <i>{it.kind === 'note' ? 'Double-click to edit' : 'Text'}</i>}</div>}
                  {handle}
                </div>
              )
            })}
          </div>
          {marquee && <div className="marquee" style={marquee} />}
          {!items.length && (
            <div className="cv-empty"><Icon name="canvas" size={28} /><b>An empty canvas</b><span>Click or drag shots in from the left. Press <kbd>N</kbd> for a sticky note, <kbd>T</kbd> for text.</span></div>
          )}
          {selItems.length > 0 && (
            <div className="cv-ui selbar" onPointerDown={(e) => e.stopPropagation()}>
              <span className="lbl">{selItems.length} selected</span>
              {selItems.some((i) => i.kind !== 'media') && <><i className="vsep" />{COLORS.map((c) => <button key={c} className="sw" style={{ background: c }} title="Colour" aria-label={'Colour ' + c} onClick={() => recolor(c)} />)}</>}
              <i className="vsep" />
              <button className="icon-btn" onClick={dup} title="Duplicate (⌘D)" aria-label="Duplicate"><Icon name="copy" /></button>
              {selItems.some((i) => i.kind === 'media' && videoById[i.video_id]?.platform === 'youtube') && <button className="icon-btn" onClick={sendToTimeline} title="Add the trimmed clip(s) to a timeline" aria-label="Add to timeline"><Icon name="timeline" /></button>}
              <button className="icon-btn" onClick={() => order(true)} title="Bring to front (])" aria-label="Bring to front"><Icon name="front" /></button>
              <button className="icon-btn" onClick={() => order(false)} title="Send to back ([)" aria-label="Send to back"><Icon name="back" /></button>
              <button className="icon-btn" onClick={del} title="Delete" aria-label="Delete"><Icon name="trash" /></button>
            </div>
          )}
          {selItems.length === 1 && selItems[0].kind === 'media' && videoById[selItems[0].video_id] && (() => {
            const it = selItems[0], v = videoById[it.video_id], dur = Math.max(v.duration || 0, it.end)
            const sh = shotsByVideo[it.video_id] || []
            return <Trimmer key={it.id} it={it} title={v.title} dur={dur} bounds={[...new Set(sh.flatMap((s) => [r2(s.start), r2(s.end)]))].filter((b) => b > 0 && b < dur)}
              pins={comments.filter((c) => c.item_id === it.id && c.at != null && c.at <= dur)} mark={markOf(it)} count={comments.filter((c) => c.item_id === it.id).length}
              onMark={(t) => setMark({ id: it.id, t })} onBegin={trimBegin} onTrim={(s, e) => trimTo(it.id, s, e)} onSet={(s, e) => trimSet(it.id, s, e)} onComment={openComposer} />
          })()}
          <div className="cv-ui zoom" onPointerDown={(e) => e.stopPropagation()}>
            <button onClick={() => zoomCenter(1 / 1.25)} aria-label="Zoom out"><Icon name="minus" size={14} /></button>
            <button className="pct" onClick={() => zoomCenter(1 / vw.z)} title="Reset to 100%">{Math.round(vw.z * 100)}%</button>
            <button onClick={() => zoomCenter(1.25)} aria-label="Zoom in"><Icon name="plus" size={14} /></button>
            <button onClick={() => fit()} title="Fit all (Shift+1)" aria-label="Fit all"><Icon name="fit" size={14} /></button>
          </div>
          <div className="cv-ui keys"><kbd>Scroll</kbd> pan <kbd>⌘ Scroll</kbd> zoom <kbd>Space</kbd> drag to pan · double-click plays a clip or edits a note</div>
        </div>
        {cpanel && (() => {
          const t = target()
          const order = new Map(items.map((i, k) => [i.id, k]))
          const rows = [...comments].sort((a, b) => (order.get(a.item_id) ?? -1) - (order.get(b.item_id) ?? -1) || (a.at ?? 0) - (b.at ?? 0) || a.id - b.id)
          return (
            <aside className="cpanel">
              <header><b>Comments</b><button className="icon-btn sm" onClick={() => setCpanel(false)} aria-label="Close comments"><Icon name="x" size={14} /></button></header>
              <div className="composer">
                <div className="onwho">{t ? <>On <b>{itemLabel(t)}</b>{t.kind === 'media' ? <> at <b>{fmtP(markOf(t))}</b></> : null}</> : sel.length > 1 ? 'Select a single item to pin to it' : 'General note on this canvas (select a tile to pin to a moment)'}</div>
                <textarea ref={composer} value={ctext} onChange={(e) => setCtext(e.target.value)} placeholder="Add a comment…"
                  onKeyDown={(e) => { e.stopPropagation(); if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') addComment() }} />
                <button className="btn primary sm" disabled={!ctext.trim() || sel.length > 1} onClick={addComment}>Comment</button>
              </div>
              <div className="clist">
                {rows.length === 0 && <p className="hint">No comments yet. Select a tile, move the marker to a moment, then comment. Press C.</p>}
                {rows.map((cm) => {
                  const it = items.find((i) => i.id === cm.item_id)
                  const ok = inRange(cm, it), gone = cm.item_id && !it
                  return (
                    <div key={cm.id} className={'cm' + (cm.resolved ? ' done' : '') + (hl === cm.id ? ' hl' : '') + (!ok || gone ? ' orphan' : '')} onClick={() => jump(cm)}>
                      <div className="meta">
                        <span>{cm.item_id ? `${itemLabel(it)}${cm.at != null ? ' · ' + fmtP(cm.at) : ''}` : 'General'}{gone ? '' : !ok ? ' · trimmed out' : ''}</span>
                        <span className="acts" onClick={(e) => e.stopPropagation()}>
                          {!ok && !gone && <button title="Pin to the marker" onClick={() => patchComment(cm, { at: markOf(it) })}>re-pin</button>}
                          <button title={cm.resolved ? 'Reopen' : 'Resolve'} onClick={() => patchComment(cm, { resolved: !cm.resolved })}><Icon name={cm.resolved ? 'undo' : 'check'} size={14} /></button>
                          <button title="Delete" onClick={() => removeComment(cm)}><Icon name="trash" size={14} /></button>
                        </span>
                      </div>
                      <p>{cm.text}</p>
                    </div>
                  )
                })}
              </div>
            </aside>
          )
        })()}
      </div>
    </div>
  )
}
