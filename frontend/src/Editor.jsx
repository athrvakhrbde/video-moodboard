import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api'
import YTPlayer from './YTPlayer.jsx'
import { DRAG_TYPE } from './ShotCard.jsx'
import AppBar from './AppBar.jsx'
import Icon from './Icon.jsx'
import { Crumb, Segmented, Status } from './ui.jsx'

const VID_TYPE = 'application/x-video-id'
const MIN = 0.2
const r2 = (n) => Math.round(n * 100) / 100
const snap = (n) => Math.round(n * 10) / 10
const clamp = (n, a, b) => Math.max(a, Math.min(b, n))
const fmt = (s) => { const m = Math.floor(s / 60); return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}` }
let uidn = 1
const newUid = () => 'c' + uidn++
const fromApi = (c) => ({ uid: newUid(), video_id: c.video_id, native_id: c.native_id, title: c.title, start: c.start, end: c.end, shot_id: c.shot_id })
const toApi = (c) => ({ video_id: c.video_id, start: c.start, end: c.end, shot_id: c.shot_id })
const len = (c) => c.end - c.start
const layout = (arr) => { let t = 0; return arr.map((c) => { const o = t; t += len(c); return o }) }
const totalOf = (arr) => arr.reduce((s, c) => s + len(c), 0)

function ExportModal({ timeline, flush, onClose }) {
  const [height, setHeight] = useState(1080)
  const [job, setJob] = useState(null)
  const [err, setErr] = useState('')
  const timer = useRef()
  useEffect(() => () => clearTimeout(timer.current), [])
  const poll = (id) => {
    timer.current = setTimeout(async () => {
      try {
        const j = await api.exportStatus(id)
        setJob(j)
        if (j.status === 'running') poll(id)
      } catch (e) { setErr(String(e.message || e)) }
    }, 800)
  }
  const start = async () => {
    setErr(''); setJob(null)
    try {
      await flush()
      const j = await api.exportTimeline(timeline.id, height)
      setJob(j)
      if (j.status === 'running') poll(j.id)
    } catch (e) { setErr(String(e.message || e)) }
  }
  const running = job && job.status === 'running'
  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="dialog wide" onMouseDown={(e) => e.stopPropagation()}>
        <button className="icon-btn close" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        <h2>Export “{timeline.name}”</h2>
        <p className="dlg-body">{timeline.clips.length} clips · {fmt(timeline.clips.reduce((s, c) => s + (c.end - c.start), 0))}. Only the clipped ranges are fetched; nothing else is downloaded or kept.</p>
        <div className="rrow">
          <label className="field inline"><span>Resolution</span>
            <select className="select" value={height} onChange={(e) => setHeight(Number(e.target.value))} disabled={running}>
              <option value={720}>720p · 1280×720</option>
              <option value={1080}>1080p · 1920×1080</option>
            </select>
          </label>
          <span className="sp" />
          <button className="btn primary" onClick={start} disabled={running || !timeline.clips.length}>{running ? 'Rendering…' : 'Export MP4'}</button>
        </div>
        {job && job.status !== 'failed' && (
          <div className="prog"><div style={{ width: `${Math.round(job.progress * 100)}%` }} /><span>{job.status === 'done' ? 'Done' : job.step}</span></div>
        )}
        {job && job.status === 'failed' && <p className="bad">Export failed: {job.error}</p>}
        {err && <p className="bad">{err}</p>}
        {job && job.status === 'done' && (
          <>
            <video className="exv" src={job.file} controls />
            <div className="dialog-actions"><a className="btn primary" href={job.file} download={`${timeline.name}.mp4`}><Icon name="download" />Download MP4 · {(job.size / 1e6).toFixed(1)} MB</a></div>
          </>
        )}
      </div>
    </div>
  )
}

export default function Editor({ timeline, onRename, onSaved, shots, videos, view, go }) {
  const activeId = timeline.id
  const [clips, setClipsRaw] = useState([])
  const clipsRef = useRef([])
  const past = useRef([]), future = useRef([])
  const dirty = useRef(false), inflight = useRef(false), saveTimer = useRef()
  const [status, setStatus] = useState('Saved')
  const [sel, setSel] = useState(null)
  const [t, setT] = useState(0)
  const tRef = useRef(0)
  const [playing, setPlaying] = useState(false)
  const playingRef = useRef(false)
  const [pps, setPps] = useState(48)
  const [tab, setTab] = useState('shots')
  const [vf, setVf] = useState('')
  const [drag, setDrag] = useState(null)      // reorder drag {uid, dx, target}
  const [dropAt, setDropAt] = useState(null)  // media drop marker (insert index)
  const [exporting, setExporting] = useState(false)
  const [comments, setComments] = useState([])
  const [cpanel, setCpanel] = useState(false)
  const [ctext, setCtext] = useState('')
  const [cscope, setCscope] = useState('moment')
  const [hl, setHl] = useState(null)
  const composer = useRef()
  const trackRef = useRef(), scrollRef = useRef()
  const activeRef = useRef(activeId); activeRef.current = activeId
  const savedCb = useRef(onSaved); savedCb.current = onSaved

  const durOf = useMemo(() => Object.fromEntries(videos.map((v) => [v.id, v.duration])), [videos])
  const shotsByVideo = useMemo(() => {
    const m = {}
    for (const s of shots) (m[s.video_id] ||= []).push(s)
    for (const k in m) m[k].sort((a, b) => a.start - b.start)
    return m
  }, [shots])

  // ---- persistence (autosave whole timeline) -------------------------------------------------
  const flush = useCallback(async () => {
    clearTimeout(saveTimer.current)
    if (!dirty.current || !activeRef.current) return
    if (inflight.current) { saveTimer.current = setTimeout(flush, 300); return }
    inflight.current = true; dirty.current = false; setStatus('Saving…')
    try {
      const tl = await api.saveClips(activeRef.current, clipsRef.current.map(toApi))
      savedCb.current(tl)
      if (!dirty.current) setStatus('Saved')
    } catch (e) { dirty.current = true; setStatus('Save failed: ' + String(e.message || e).slice(0, 80)) }
    finally { inflight.current = false }
  }, [])
  const setClips = (next) => {
    clipsRef.current = next; setClipsRaw(next); dirty.current = true; setStatus('Unsaved…')
    clearTimeout(saveTimer.current); saveTimer.current = setTimeout(flush, 600)
  }
  const commit = (next) => { past.current.push(clipsRef.current); if (past.current.length > 100) past.current.shift(); future.current = []; setClips(next) }
  useEffect(() => () => { flush() }, [flush])

  // ---- player controller ----------------------------------------------------------------------
  const playerRef = useRef(), loaded = useRef(null), pendingPause = useRef(false), settle = useRef(0), curIdx = useRef(0), raf = useRef()
  const setPlayhead = (x) => { tRef.current = x; setT(x) }
  const locate = (arr, time) => {
    const offs = layout(arr)
    let i = arr.length - 1
    for (let k = 0; k < arr.length; k++) if (time < offs[k] + len(arr[k])) { i = k; break }
    return { i, off: offs[i] }
  }
  const seek = (time, play = false, arr = clipsRef.current) => {
    if (!arr.length) { setPlayhead(0); return }
    time = clamp(time, 0, totalOf(arr))
    const { i, off } = locate(arr, time)
    const c = arr[i], m = clamp(c.start + (time - off), c.start, c.end)
    setPlayhead(time); curIdx.current = i
    const p = playerRef.current
    if (!p || !p.loadVideoById) return
    if (loaded.current === c.native_id) { p.seekTo(m, true); play ? p.playVideo() : p.pauseVideo() }
    else {
      loaded.current = c.native_id; pendingPause.current = !play; settle.current = performance.now() + 500
      p.loadVideoById({ videoId: c.native_id, startSeconds: m })
    }
  }
  const pause = () => {
    playingRef.current = false; setPlaying(false)
    try { playerRef.current && playerRef.current.pauseVideo() } catch {}
  }
  const play = () => {
    const arr = clipsRef.current
    if (!arr.length) return
    seek(tRef.current >= totalOf(arr) - 0.05 ? 0 : tRef.current, true)
    playingRef.current = true; setPlaying(true)
  }
  const togglePlay = () => (playingRef.current ? pause() : play())
  useEffect(() => {
    const tick = () => {
      raf.current = requestAnimationFrame(tick)
      if (!playingRef.current) return
      const p = playerRef.current, arr = clipsRef.current
      if (!p || !p.getCurrentTime || !arr.length || performance.now() < settle.current) return
      const i = curIdx.current, c = arr[i]
      if (!c) return
      const m = p.getCurrentTime(), offs = layout(arr)
      if (m >= c.end - 0.03) {
        if (i + 1 < arr.length) seek(offs[i + 1], true)
        else { pause(); setPlayhead(totalOf(arr)) }
        return
      }
      if (m < c.start - 0.3) return // still showing the previous position while loading
      setPlayhead(offs[i] + Math.max(0, m - c.start))
    }
    raf.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf.current)
  }, [])
  // keep the playhead in view during playback
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !playing) return
    const x = t * pps
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 40) el.scrollLeft = Math.max(0, x - 80)
  }, [t, playing, pps])

  // load a timeline when the selection changes
  useEffect(() => {
    const tl = timeline
    pause(); clearTimeout(saveTimer.current)
    const arr = tl ? tl.clips.map(fromApi) : []
    clipsRef.current = arr; setClipsRaw(arr)
    past.current = []; future.current = []; dirty.current = false; setStatus('Saved'); setSel(null)
    loaded.current = null
    setPlayhead(0)
    setComments([]); setHl(null)
    if (activeId) api.comments(activeId).then((l) => { if (activeRef.current === activeId) setComments(l) }).catch(() => {})
    if (arr.length && playerRef.current) seek(0, false, arr)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId])

  // ---- editing ---------------------------------------------------------------------------------
  const idxOfSel = () => clipsRef.current.findIndex((c) => c.uid === sel)
  const addClip = (spec, index) => {
    const arr = clipsRef.current
    const at = index == null ? arr.length : index
    const c = { uid: newUid(), ...spec }
    const next = [...arr.slice(0, at), c, ...arr.slice(at)]
    commit(next); setSel(c.uid)
    seek(layout(next)[at], false, next)
  }
  const addShot = (s, index) => {
    addClip({ video_id: s.video_id, native_id: s.native_id, title: s.video_title, start: s.start, end: s.end, shot_id: s.id }, index)
  }
  const addVideo = (v, index) => {
    addClip({ video_id: v.id, native_id: v.native_id, title: v.title, start: 0, end: r2(v.duration), shot_id: null }, index)
  }
  const split = () => {
    const arr = clipsRef.current, { i, off } = locate(arr, tRef.current)
    const c = arr[i]
    if (!c) return
    const m = r2(c.start + (tRef.current - off))
    if (m - c.start < MIN || c.end - m < MIN) return
    const next = [...arr.slice(0, i), { ...c, uid: newUid(), end: m }, { ...c, uid: newUid(), start: m, shot_id: null }, ...arr.slice(i + 1)]
    commit(next); setSel(next[i + 1].uid)
  }
  const del = () => {
    const i = idxOfSel()
    if (i < 0) return
    const next = clipsRef.current.filter((_, k) => k !== i)
    commit(next); setSel(null)
    seek(Math.min(tRef.current, totalOf(next)), false, next)
  }
  const dup = () => {
    const i = idxOfSel()
    if (i < 0) return
    const c = clipsRef.current[i], copy = { ...c, uid: newUid() }
    const next = [...clipsRef.current.slice(0, i + 1), copy, ...clipsRef.current.slice(i + 1)]
    commit(next); setSel(copy.uid)
  }
  const undo = () => { const p = past.current.pop(); if (!p) return; future.current.push(clipsRef.current); setClips(p); setSel(null); seek(Math.min(tRef.current, totalOf(p)), false, p) }
  const redo = () => { const n = future.current.pop(); if (!n) return; past.current.push(clipsRef.current); setClips(n); setSel(null); seek(Math.min(tRef.current, totalOf(n)), false, n) }
  const step = (d) => { pause(); seek(tRef.current + d) }

  // ---- comments: pinned to a source-video moment, so they follow the footage through reorder/trim ----
  const placementsOf = (cm, arr = clipsRef.current) => {
    const offs = layout(arr), out = []
    arr.forEach((c, i) => { if (c.video_id === cm.video_id && cm.at >= c.start - 0.001 && cm.at <= c.end + 0.001) out.push({ i, time: offs[i] + (cm.at - c.start) }) })
    // a comment sitting exactly on a cut belongs to both neighbours: show one pin
    return out.filter((p, k) => !out.slice(0, k).some((q) => Math.abs(q.time - p.time) < 0.002))
  }
  const pinHere = () => { // what the playhead is on, as {video_id, at, clip}
    const arr = clipsRef.current
    if (!arr.length) return null
    const { i, off } = locate(arr, tRef.current), c = arr[i]
    return { video_id: c.video_id, at: r2(clamp(c.start + (tRef.current - off), c.start, c.end)), clip: c, i }
  }
  const openComposer = () => { setCpanel(true); setTimeout(() => composer.current && composer.current.focus(), 50) }
  const addComment = async () => {
    const text = ctext.trim(), here = pinHere()
    if (!text || !here || !activeId) return
    try {
      const cm = await api.addComment(activeId, { video_id: here.video_id, at: cscope === 'clip' ? here.clip.start : here.at, text, scope: cscope })
      setComments((x) => [...x, cm]); setCtext(''); setHl(cm.id)
    } catch (e) { setStatus('Comment failed: ' + String(e.message || e).slice(0, 80)) }
  }
  const patchComment = (cm, body) => api.patchComment(activeId, cm.id, body).then((u) => setComments((x) => x.map((k) => (k.id === u.id ? u : k)))).catch((e) => setStatus('Comment failed: ' + String(e.message || e).slice(0, 80)))
  const removeComment = (cm) => api.deleteComment(activeId, cm.id).then(() => setComments((x) => x.filter((k) => k.id !== cm.id))).catch(() => {})
  const jump = (cm) => {
    const pl = placementsOf(cm)
    setHl(cm.id)
    if (!pl.length) return
    pause(); seek(pl[0].time); setSel(clipsRef.current[pl[0].i].uid)
    const el = scrollRef.current
    if (el) { const x = pl[0].time * pps; if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 40) el.scrollLeft = Math.max(0, x - 80) }
  }
  const repin = (cm) => { const h = pinHere(); if (h) patchComment(cm, { video_id: h.video_id, at: h.at }) }

  const startTrim = (e, uid, side) => {
    e.stopPropagation(); e.preventDefault()
    pause()
    const idx = clipsRef.current.findIndex((c) => c.uid === uid)
    const orig = clipsRef.current[idx]
    past.current.push(clipsRef.current); future.current = []
    setSel(uid)
    const x0 = e.clientX, maxEnd = durOf[orig.video_id] || Infinity
    let lastSeek = 0
    const move = (ev) => {
      const dt = (ev.clientX - x0) / pps
      let ns = orig.start, ne = orig.end
      if (side === 'l') ns = clamp(snap(orig.start + dt), 0, orig.end - MIN)
      else ne = clamp(snap(orig.end + dt), orig.start + MIN, maxEnd)
      const arr = clipsRef.current.map((c) => (c.uid === uid ? { ...c, start: r2(ns), end: r2(ne), shot_id: null } : c))
      setClips(arr)
      const now = performance.now()
      if (now - lastSeek > 120) { // scrub the preview to the edge being trimmed
        lastSeek = now
        const o = layout(arr)[idx]
        seek(side === 'l' ? o : o + (ne - ns) - 0.05, false, arr)
      }
    }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }

  const startDrag = (e, uid) => {
    if (e.button !== 0) return
    const arr0 = clipsRef.current, idx0 = arr0.findIndex((c) => c.uid === uid), offs0 = layout(arr0)
    const x0 = e.clientX
    let moved = false, target = idx0
    setSel(uid)
    const move = (ev) => {
      const dx = ev.clientX - x0
      if (!moved && Math.abs(dx) < 5) return
      moved = true
      const center = (offs0[idx0] + len(arr0[idx0]) / 2) * pps + dx
      target = arr0.reduce((n, c, k) => n + (k !== idx0 && (offs0[k] + len(c) / 2) * pps < center ? 1 : 0), 0)
      setDrag({ uid, dx, target })
    }
    const up = (ev) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up)
      setDrag(null)
      if (moved) {
        if (target !== idx0) {
          const next = [...arr0]; const [m] = next.splice(idx0, 1); next.splice(target, 0, m)
          commit(next); seek(layout(next)[target], false, next)
        }
      } else {
        const rect = trackRef.current.getBoundingClientRect()
        pause(); seek((ev.clientX - rect.left) / pps)
      }
    }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }

  const scrub = (e) => {
    pause()
    const rect = trackRef.current.getBoundingClientRect()
    const at = (ev) => (ev.clientX - rect.left) / pps
    let last = 0
    seek(at(e)); setSel(null)
    const move = (ev) => { const n = performance.now(); if (n - last > 90) { last = n; seek(at(ev)) } }
    const up = (ev) => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); seek(at(ev)) }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }

  const insertIndexAt = (clientX) => {
    const rect = trackRef.current.getBoundingClientRect(), x = clientX - rect.left, offs = layout(clipsRef.current)
    return clipsRef.current.reduce((n, c, k) => n + ((offs[k] + len(c) / 2) * pps < x ? 1 : 0), 0)
  }
  const mediaTypes = (e) => e.dataTransfer.types.includes(DRAG_TYPE) || e.dataTransfer.types.includes(VID_TYPE)
  const onMediaDrop = (e) => {
    e.preventDefault()
    const at = insertIndexAt(e.clientX); setDropAt(null)
    const sid = Number(e.dataTransfer.getData(DRAG_TYPE)), vid = e.dataTransfer.getData(VID_TYPE)
    if (sid) { const s = shots.find((x) => x.id === sid); s && addShot(s, at) }
    else if (vid) { const v = videos.find((x) => x.id === vid); v && addVideo(v, at) }
  }

  // keyboard shortcuts
  const act = useRef({}); act.current = { togglePlay, split, del, undo, redo, step, openComposer }
  useEffect(() => {
    const k = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return
      const a = act.current, mod = e.metaKey || e.ctrlKey
      if (e.code === 'Space') { e.preventDefault(); a.togglePlay() }
      else if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? a.redo() : a.undo() }
      else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); a.redo() }
      else if (!mod && e.key.toLowerCase() === 'c') { e.preventDefault(); a.openComposer() }
      else if (!mod && e.key.toLowerCase() === 's') { e.preventDefault(); a.split() }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); a.del() }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); a.step(e.shiftKey ? -1 : -0.1) }
      else if (e.key === 'ArrowRight') { e.preventDefault(); a.step(e.shiftKey ? 1 : 0.1) }
      else if (e.key === 'Home') { e.preventDefault(); a.step(-1e6) }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [])

  // ---- render ----------------------------------------------------------------------------------
  const total = totalOf(clips), offs = layout(clips)
  const visibleSecs = Math.max(total + 8, (scrollRef.current ? scrollRef.current.clientWidth : 900) / pps)
  const tickStep = [0.5, 1, 2, 5, 10, 15, 30, 60].find((s) => s * pps >= 70) || 60
  const ticks = []
  for (let x = 0; x <= visibleSecs; x += tickStep) ticks.push(x)
  const fit = () => { const w = scrollRef.current ? scrollRef.current.clientWidth - 60 : 900; setPps(clamp(w / Math.max(total, 1), 8, 300)) }
  const shotList = shots.filter((s) => !vf || s.video_id === vf)
  const ytVideos = videos.filter((v) => v.platform === 'youtube')
  const marker = drag ? (() => {
    const others = clips.filter((c) => c.uid !== drag.uid)
    return others.slice(0, drag.target).reduce((s, c) => s + len(c), 0)
  })() : dropAt != null ? offs[dropAt] ?? total : null
  const selClip = clips.find((c) => c.uid === sel)

  return (
    <div className="editor">
      <AppBar view={view} go={go}>
        <Crumb parent="Timelines" onParent={() => go('timelines')} name={timeline.name} onRename={onRename} />
        <span className="sp" />
        <button className={'btn ghost' + (cpanel ? ' on' : '')} aria-label="Comments" title="Comments (C)" onClick={() => setCpanel((o) => !o)}>
          <Icon name="comment" /><span className="lab">Comments</span>{comments.filter((c) => !c.resolved).length ? <span className="count">{comments.filter((c) => !c.resolved).length}</span> : null}
        </button>
        <div className="btn-group">
          <button className="icon-btn" onClick={undo} disabled={!past.current.length} title="Undo (Ctrl/⌘Z)" aria-label="Undo"><Icon name="undo" /></button>
          <button className="icon-btn" onClick={redo} disabled={!future.current.length} title="Redo (Shift+Ctrl/⌘Z)" aria-label="Redo"><Icon name="redo" /></button>
        </div>
        <Status text={status} />
        <button className="btn primary" aria-label="Export" title="Export MP4" disabled={!clips.length} onClick={async () => { await flush(); setExporting(true) }}><Icon name="download" /><span className="lab">Export</span></button>
      </AppBar>

      <div className={'ed-mid' + (cpanel ? ' with-c' : '')}>
        <aside className="bin">
          <Segmented value={tab} onChange={setTab} options={[{ value: 'shots', label: 'Shots' }, { value: 'videos', label: 'Full videos' }]} />
          {tab === 'shots' ? (
            <>
              <select className="select" value={vf} onChange={(e) => setVf(e.target.value)}>
                <option value="">All videos</option>
                {videos.map((v) => <option key={v.id} value={v.id}>{v.title.slice(0, 40)}</option>)}
              </select>
              <div className="binlist grid2">
                {shotList.map((s) => s.embed.kind === 'youtube' && (
                  <div key={s.id} className="bitem" draggable title={`${s.video_title}\n${s.start.toFixed(1)}–${s.end.toFixed(1)}s — click to add`}
                    onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, String(s.id)); e.dataTransfer.effectAllowed = 'copy' }}
                    onClick={() => addShot(s)}>
                    <img src={s.image} alt="" loading="lazy" draggable={false} /><span>{s.length}s</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="binlist">
              <p className="hint">Add a whole video, then trim its edges or press S to split.</p>
              {ytVideos.map((v) => (
                <div key={v.id} className="vitem" draggable
                  onDragStart={(e) => { e.dataTransfer.setData(VID_TYPE, v.id); e.dataTransfer.effectAllowed = 'copy' }}
                  onClick={() => addVideo(v)}>
                  <img src={v.thumb} alt="" loading="lazy" draggable={false} />
                  <div><b>{v.title.slice(0, 44)}</b><small>{fmt(v.duration)}</small></div>
                </div>
              ))}
            </div>
          )}
        </aside>

        <section className="viewer">
          <div className="vstage">
            <YTPlayer controls={false} onReady={(p) => { playerRef.current = p; if (clipsRef.current.length) seek(tRef.current) }}
              onState={(s) => { if (s === 1 && pendingPause.current) { pendingPause.current = false; try { playerRef.current.pauseVideo() } catch {} } }} />
            <div className="vcover" onClick={togglePlay}>
              {!clips.length && <p><Icon name="film" size={28} /><b>Empty timeline</b><span>Click or drag shots from the media bin to start cutting.</span></p>}
              {clips.length > 0 && !playing && <span className="bigplay"><Icon name="play" size={26} /></span>}
            </div>
          </div>
          <div className="vctl">
            <button className="icon-btn" onClick={() => step(-1e6)} title="To start (Home)" aria-label="To start"><Icon name="skip-back" /></button>
            <button className="round" onClick={togglePlay} disabled={!clips.length} aria-label={playing ? 'Pause' : 'Play'}><Icon name={playing ? 'pause' : 'play'} size={18} /></button>
            <span className="tc">{fmt(t)} <i>/ {fmt(total)}</i></span>
            <span className="sp" />
            {selClip && <span className="lbl sel-info">{selClip.title.slice(0, 40)} · {selClip.start.toFixed(1)}–{selClip.end.toFixed(1)}s</span>}
          </div>
        </section>

        {cpanel && (() => {
          const here = pinHere()
          const rows = comments.map((cm) => ({ cm, pl: placementsOf(cm) }))
          rows.sort((a, b) => (a.pl.length ? a.pl[0].time : 1e9) - (b.pl.length ? b.pl[0].time : 1e9))
          return (
            <aside className="cpanel">
              <header><b>Comments</b><button className="icon-btn sm" onClick={() => setCpanel(false)} aria-label="Close comments"><Icon name="x" size={14} /></button></header>
              {!activeId ? <p className="hint">Choose a timeline first.</p> : (
                <div className="composer">
                  <textarea ref={composer} value={ctext} onChange={(e) => setCtext(e.target.value)} placeholder={clips.length ? 'Add a comment…' : 'Add clips first'} disabled={!clips.length}
                    onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') addComment() }} />
                  <div className="scope">
                    <label><input type="radio" checked={cscope === 'moment'} onChange={() => setCscope('moment')} /> This moment{here ? ` (${fmt(t)})` : ''}</label>
                    <label><input type="radio" checked={cscope === 'clip'} onChange={() => setCscope('clip')} /> Whole clip{here ? ` ${here.i + 1}` : ''}</label>
                  </div>
                  <button className="btn primary sm" disabled={!ctext.trim() || !clips.length} onClick={addComment}>Comment</button>
                </div>
              )}
              <div className="clist">
                {rows.length === 0 && <p className="hint">No comments yet. Park the playhead where you want feedback, or press C.</p>}
                {rows.map(({ cm, pl }) => (
                  <div key={cm.id} className={'cm' + (cm.resolved ? ' done' : '') + (hl === cm.id ? ' hl' : '') + (!pl.length ? ' orphan' : '')} onClick={() => jump(cm)}>
                    <div className="meta">
                      <span>{pl.length ? `${fmt(pl[0].time)} · clip ${pl[0].i + 1}` : 'Trimmed out'}{cm.scope === 'clip' ? ' · clip note' : ''}</span>
                      <span className="acts" onClick={(e) => e.stopPropagation()}>
                        {!pl.length && <button title="Pin to the playhead" onClick={() => repin(cm)}>re-pin</button>}
                        <button title={cm.resolved ? 'Reopen' : 'Resolve'} onClick={() => patchComment(cm, { resolved: !cm.resolved })}><Icon name={cm.resolved ? 'undo' : 'check'} size={14} /></button>
                        <button title="Delete" onClick={() => removeComment(cm)}><Icon name="trash" size={14} /></button>
                      </span>
                    </div>
                    <p>{cm.text}</p>
                  </div>
                ))}
              </div>
            </aside>
          )
        })()}
      </div>

      <section className="tl">
        <div className="tl-tools">
          <button className="btn sm" onClick={split} disabled={!clips.length} title="Split at playhead (S)"><Icon name="scissors" />Split</button>
          <button className="btn sm" onClick={dup} disabled={!selClip}><Icon name="copy" />Duplicate</button>
          <button className="btn sm" onClick={del} disabled={!selClip} title="Delete (Del)"><Icon name="trash" />Delete</button>
          <span className="sp" />
          <Icon name="minus" size={14} className="dim" />
          <input type="range" min="8" max="300" value={pps} onChange={(e) => setPps(Number(e.target.value))} aria-label="Timeline zoom" />
          <Icon name="plus" size={14} className="dim" />
          <button className="btn sm" onClick={fit}><Icon name="fit" />Fit</button>
        </div>
        <div className="tl-scroll" ref={scrollRef}>
          <div className="tl-inner" ref={trackRef} style={{ width: visibleSecs * pps }}
            onDragOver={(e) => { if (mediaTypes(e)) { e.preventDefault(); setDropAt(insertIndexAt(e.clientX)) } }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDropAt(null) }}
            onDrop={onMediaDrop}>
            <div className="ruler" onPointerDown={scrub}>
              {ticks.map((x) => <span key={x} style={{ left: x * pps }}>{x % 1 === 0 ? `${Math.floor(x / 60)}:${String(x % 60).padStart(2, '0')}` : ''}</span>)}
              {comments.flatMap((cm) => placementsOf(cm).map((p) => (
                <button key={cm.id + ':' + p.i} className={'pin' + (cm.resolved ? ' done' : '') + (hl === cm.id ? ' hl' : '') + (cm.scope === 'clip' ? ' clipn' : '')}
                  style={{ left: p.time * pps }} title={cm.text}
                  onPointerDown={(e) => e.stopPropagation()} onClick={() => { setCpanel(true); jump(cm) }} />
              )))}
            </div>
            <div className="track" onPointerDown={(e) => { if (e.target === e.currentTarget) scrub(e) }}>
              {clips.map((c, i) => {
                const dragging = drag && drag.uid === c.uid
                const shs = (shotsByVideo[c.video_id] || []).filter((s) => s.end > c.start && s.start < c.end)
                return (
                  <div key={c.uid} className={'blk' + (c.uid === sel ? ' sel' : '') + (dragging ? ' dragging' : '')}
                    style={{ left: offs[i] * pps, width: Math.max(len(c) * pps, 6), transform: dragging ? `translateX(${drag.dx}px)` : undefined }}
                    onPointerDown={(e) => startDrag(e, c.uid)}>
                    <div className="film">
                      {shs.map((s) => {
                        const a = Math.max(s.start, c.start), b = Math.min(s.end, c.end)
                        return <i key={s.id} style={{ left: (a - c.start) * pps, width: (b - a) * pps, backgroundImage: `url(${s.image})` }} />
                      })}
                    </div>
                    <span className="cap">{c.title.slice(0, 40)} · {r2(len(c))}s</span>
                    <b className="h l" onPointerDown={(e) => startTrim(e, c.uid, 'l')} title="Drag to trim start" />
                    <b className="h r" onPointerDown={(e) => startTrim(e, c.uid, 'r')} title="Drag to trim end" />
                  </div>
                )
              })}
              {marker != null && <div className="mark" style={{ left: marker * pps }} />}
            </div>
            <div className="playhead" style={{ left: t * pps }}><i onPointerDown={scrub} /></div>
          </div>
        </div>
        <p className="keys"><kbd>Space</kbd> play <kbd>S</kbd> split <kbd>C</kbd> comment <kbd>Del</kbd> delete <kbd>←</kbd><kbd>→</kbd> step <kbd>⌘Z</kbd> undo · drag edges to trim, drag clips to reorder</p>
      </section>
      {exporting && <ExportModal timeline={{ ...timeline, clips }} flush={flush} onClose={() => setExporting(false)} />}
    </div>
  )
}
