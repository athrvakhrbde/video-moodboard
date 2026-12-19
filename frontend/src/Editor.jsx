import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api'
import YTPlayer from './YTPlayer.jsx'
import { DRAG_TYPE } from './ShotCard.jsx'
import AppBar from './AppBar.jsx'
import Icon from './Icon.jsx'
import { Crumb, Segmented, Status } from './ui.jsx'

const VID_TYPE = 'application/x-video-id'
const MIN = 0.2
const MAXT = 5          // highest layer index (6 lanes in total)
const LANE_H = 64
const r2 = (n) => Math.round(n * 100) / 100
const r3 = (n) => Math.round(n * 1000) / 1000
const snap = (n) => Math.round(n * 10) / 10
const clamp = (n, a, b) => Math.max(a, Math.min(b, n))
const fmt = (s) => { const m = Math.floor(s / 60); return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}` }
let uidn = 1
const newUid = () => 'c' + uidn++
const fromApi = (c) => ({ uid: newUid(), video_id: c.video_id, native_id: c.native_id, title: c.title, start: c.start, end: c.end, shot_id: c.shot_id,
  track: c.track || 0, at: c.track > 0 ? c.at : null })
const toApi = (c) => ({ video_id: c.video_id, start: c.start, end: c.end, shot_id: c.shot_id, track: c.track, at: c.track > 0 ? c.at : null })
const len = (c) => c.end - c.start
const layout = (arr) => { let t = 0; return arr.map((c) => { const o = t; t += len(c); return o }) }
const totalOf = (arr) => arr.reduce((s, c) => s + len(c), 0)

// ---- layered model -------------------------------------------------------------------------------
// Track 0 (base) is magnetic: clips play back to back in array order. Tracks 1..MAXT are layers: clips sit at an explicit `at`.
// Where clips overlap in time the highest track covers the ones below (cut-away model).
const splitArr = (arr) => ({ base: arr.filter((c) => c.track === 0), over: arr.filter((c) => c.track > 0) })
const joinArr = (base, over) => [...base, ...over]
const timesOf = (arr) => { // uid -> start time on the timeline
  const m = new Map(); let t = 0
  for (const c of arr) if (c.track === 0) { m.set(c.uid, t); t += len(c) }
  for (const c of arr) if (c.track > 0) m.set(c.uid, c.at)
  return m
}
const durationOf = (arr) => { const tm = timesOf(arr); return arr.reduce((d, c) => Math.max(d, tm.get(c.uid) + len(c)), 0) }
// Flatten the stack into one contiguous sequence of source ranges (and black gaps) - what the player plays and the export renders.
const flatten = (arr) => {
  if (!arr.length) return []
  const tm = timesOf(arr)
  const cl = arr.map((c) => ({ c, t0: tm.get(c.uid), t1: tm.get(c.uid) + len(c) }))
  const cuts = [...new Set([0, ...cl.flatMap((x) => [r3(x.t0), r3(x.t1)])])].sort((a, b) => a - b)
  const segs = []
  for (let k = 0; k < cuts.length - 1; k++) {
    const a = cuts[k], b = cuts[k + 1]
    if (b - a < 1e-6) continue
    let top = null
    for (const x of cl) if (x.t0 <= a + 1e-6 && x.t1 >= b - 1e-6 && (!top || x.c.track > top.c.track || (x.c.track === top.c.track && x.t0 > top.t0))) top = x
    const s = top
      ? { gap: false, uid: top.c.uid, native_id: top.c.native_id, video_id: top.c.video_id, start: top.c.start + (a - top.t0), end: top.c.start + (b - top.t0) }
      : { gap: true, uid: null, native_id: null, start: 0, end: b - a }
    const p = segs[segs.length - 1]
    if (p && p.gap === s.gap && (s.gap || (p.uid === s.uid && Math.abs(p.end - s.start) < 0.005))) { if (s.gap) p.end += s.end; else p.end = s.end }
    else segs.push(s)
  }
  return segs
}
// first free start >= `at` on `track` where a clip of `length` fits (used when adding / duplicating onto a layer)
const freeAt = (over, track, at, length, ignore) => {
  const lst = over.filter((c) => c.track === track && c.uid !== ignore).sort((a, b) => a.at - b.at)
  let a = Math.max(0, at)
  for (const c of lst) if (a < c.at + len(c) - 1e-6 && a + length > c.at + 1e-6) a = c.at + len(c)
  return r2(a)
}
// closest start to `at` that does not overlap anything on `track` (used when dropping a dragged layer clip)
const nearestFree = (over, track, at, length, ignore) => {
  const lst = over.filter((c) => c.track === track && c.uid !== ignore)
  const ok = (a) => a >= -1e-6 && lst.every((c) => a >= c.at + len(c) - 1e-6 || a + length <= c.at + 1e-6)
  const cands = [Math.max(0, at), ...lst.flatMap((c) => [c.at + len(c), c.at - length])].filter(ok)
  return r2(cands.sort((x, y) => Math.abs(x - at) - Math.abs(y - at))[0] ?? freeAt(over, track, at, length, ignore))
}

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
        <p className="dlg-body">{timeline.clips.length} clips · {fmt(timeline.duration)}{timeline.layers > 1 ? ` · ${timeline.layers} layers flattened (top layer wins)` : ''}. Only the clipped ranges are fetched; nothing else is downloaded or kept.</p>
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
  const effRef = useRef([])               // flattened playback sequence of clipsRef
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
  const [drag, setDrag] = useState(null)      // reorder / move drag {uid, dx, target} (base) or {uid, at, track, ok} (layer)
  const [dropAt, setDropAt] = useState(null)  // media drop marker {track, index|time}
  const [exporting, setExporting] = useState(false)
  const [live, setLive] = useState(false)   // the embedded player is actually showing moving video
  const [lanes, setLanes] = useState(1)       // number of visible lanes (1 = base only)
  const [activeLane, setActiveLane] = useState(0)
  const [comments, setComments] = useState([])
  const [cpanel, setCpanel] = useState(false)
  const [ctext, setCtext] = useState('')
  const [cscope, setCscope] = useState('moment')
  const [hl, setHl] = useState(null)
  const composer = useRef()
  const trackRef = useRef(), scrollRef = useRef(), lanesRef = useRef()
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
    clipsRef.current = next; effRef.current = flatten(next); setClipsRaw(next); dirty.current = true; setStatus('Unsaved…')
    setLanes((l) => Math.max(l, next.reduce((m, c) => Math.max(m, c.track), 0) + 1))
    clearTimeout(saveTimer.current); saveTimer.current = setTimeout(flush, 600)
  }
  const commit = (next) => { past.current.push(clipsRef.current); if (past.current.length > 100) past.current.shift(); future.current = []; setClips(next) }
  useEffect(() => () => { flush() }, [flush])

  // ---- player controller (plays effRef: the flattened layer stack) -------------------------------
  const playerRef = useRef(), loaded = useRef(null), pendingPause = useRef(false), settle = useRef(0), curIdx = useRef(0), raf = useRef()
  const gapClock = useRef({ t: 0, at: 0 })
  const stall = useRef({ since: 0, kicked: false })
  const liveTimer = useRef()
  const trust = useRef(false)             // player clock is only believed once the current source is actually playing
  const setPlayhead = (x) => { tRef.current = x; setT(x) }
  const locate = (arr, time) => {
    const offs = layout(arr)
    let i = arr.length - 1
    for (let k = 0; k < arr.length; k++) if (time < offs[k] + len(arr[k])) { i = k; break }
    return { i, off: offs[i] }
  }
  const seek = (time, play = false, arr = effRef.current) => {
    if (!arr.length) { setPlayhead(0); return }
    time = clamp(time, 0, totalOf(arr))
    const { i, off } = locate(arr, time)
    const c = arr[i]
    setPlayhead(time); curIdx.current = i
    gapClock.current = { t: time, at: performance.now() }
    const p = playerRef.current
    if (!p || !p.loadVideoById) return
    if (c.gap) { try { p.pauseVideo() } catch {} ; return }
    const m = clamp(c.start + (time - off), c.start, c.end)
    if (loaded.current === c.native_id) { settle.current = performance.now() + 400; p.seekTo(m, true); play ? p.playVideo() : p.pauseVideo() }
    else {
      trust.current = false
      loaded.current = c.native_id; pendingPause.current = !play; settle.current = performance.now() + 500
      p.loadVideoById({ videoId: c.native_id, startSeconds: m })
    }
  }
  const pause = () => {
    playingRef.current = false; setPlaying(false)
    try { playerRef.current && playerRef.current.pauseVideo() } catch {}
  }
  const play = () => {
    const arr = effRef.current
    if (!arr.length) return
    seek(tRef.current >= totalOf(arr) - 0.05 ? 0 : tRef.current, true)
    playingRef.current = true; setPlaying(true)
  }
  const togglePlay = () => (playingRef.current ? pause() : play())
  useEffect(() => {
    const tick = () => {
      raf.current = requestAnimationFrame(tick)
      if (!playingRef.current) return
      const arr = effRef.current
      if (!arr.length) return
      const i = curIdx.current, c = arr[i]
      if (!c) return
      const offs = layout(arr)
      if (c.gap) { // nothing on any layer: advance on the wall clock
        const tt = gapClock.current.t + (performance.now() - gapClock.current.at) / 1000
        if (tt >= offs[i] + len(c) - 0.02) {
          if (i + 1 < arr.length) seek(offs[i + 1], true)
          else { pause(); setPlayhead(totalOf(arr)) }
        } else setPlayhead(tt)
        return
      }
      const p = playerRef.current
      let ps = 1
      try { ps = p && p.getPlayerState ? p.getPlayerState() : 1 } catch {}
      if (!trust.current || (ps !== 1 && ps !== 3)) { // the source is not playing (not started yet, blocked, or paused inside the player): nudge it once, then give up instead of freezing silently
        const now = performance.now(), st = stall.current
        if (!st.since) st.since = now
        if (now - st.since > 3000 && !st.kicked) { st.kicked = true; try { p.playVideo() } catch {} }
        if (now - st.since > 8000) { st.since = 0; st.kicked = false; pause(); setStatus('Player would not start. Press play again.') }
        return
      }
      stall.current = { since: 0, kicked: false }
      if (!p || !p.getCurrentTime || performance.now() < settle.current) return
      const m = p.getCurrentTime()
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

  // load the timeline once on mount (the editor is re-keyed per project)
  useEffect(() => {
    const arr = timeline.clips.map(fromApi)
    const { base, over } = splitArr(arr)
    const norm = joinArr(base, over)
    clipsRef.current = norm; effRef.current = flatten(norm); setClipsRaw(norm)
    setLanes(Math.max(1, ...norm.map((c) => c.track + 1)))
    past.current = []; future.current = []; dirty.current = false; setStatus('Saved'); setSel(null)
    loaded.current = null
    setPlayhead(0)
    setComments([]); setHl(null)
    api.comments(activeId).then((l) => { if (activeRef.current === activeId) setComments(l) }).catch(() => {})
    if (norm.length && playerRef.current) seek(0, false, effRef.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId])

  // ---- editing ---------------------------------------------------------------------------------
  const selected = () => clipsRef.current.find((c) => c.uid === sel)
  const addClip = (spec, o = {}) => {
    const { base, over } = splitArr(clipsRef.current)
    const track = o.track || 0
    const c = { uid: newUid(), ...spec, track }
    if (track === 0) base.splice(o.index == null ? base.length : o.index, 0, c)
    else { c.at = freeAt(over, track, o.at ?? tRef.current, len(c)); over.push(c) }
    const next = joinArr(base, over)
    commit(next); setSel(c.uid)
    seek(timesOf(next).get(c.uid), false, flatten(next))
  }
  const addShot = (s, o) => addClip({ video_id: s.video_id, native_id: s.native_id, title: s.video_title, start: s.start, end: s.end, shot_id: s.id }, { track: activeLane, ...o })
  const addVideo = (v, o) => addClip({ video_id: v.id, native_id: v.native_id, title: v.title, start: 0, end: r2(v.duration), shot_id: null }, { track: activeLane, ...o })
  const split = () => {
    const arr = clipsRef.current, tm = timesOf(arr), tt = tRef.current
    const at = (c) => tm.get(c.uid) <= tt && tt < tm.get(c.uid) + len(c)
    let c = arr.find((x) => x.uid === sel && at(x))
    if (!c) c = arr.filter(at).sort((a, b) => b.track - a.track)[0]
    if (!c) return
    const t0 = tm.get(c.uid), m = r2(c.start + (tt - t0))
    if (m - c.start < MIN || c.end - m < MIN) return
    const A = { ...c, uid: newUid(), end: m }, B = { ...c, uid: newUid(), start: m, shot_id: null }
    if (c.track > 0) { A.at = r2(t0); B.at = r2(t0 + (m - c.start)) }
    const next = arr.flatMap((x) => (x.uid === c.uid ? [A, B] : [x]))
    commit(next); setSel(B.uid)
  }
  const del = () => {
    const c = selected()
    if (!c) return
    const next = clipsRef.current.filter((x) => x.uid !== c.uid)
    commit(next); setSel(null)
    seek(Math.min(tRef.current, durationOf(next)), false, flatten(next))
  }
  const dup = () => {
    const c = selected()
    if (!c) return
    const arr = clipsRef.current, copy = { ...c, uid: newUid() }
    let next
    if (c.track === 0) { const i = arr.indexOf(c); next = [...arr.slice(0, i + 1), copy, ...arr.slice(i + 1)] }
    else { const { over } = splitArr(arr); copy.at = freeAt(over, c.track, c.at + len(c), len(c)); next = [...arr, copy] }
    commit(next); setSel(copy.uid)
  }
  const undo = () => { const p = past.current.pop(); if (!p) return; future.current.push(clipsRef.current); setClips(p); setSel(null); seek(Math.min(tRef.current, durationOf(p)), false, flatten(p)) }
  const redo = () => { const n = future.current.pop(); if (!n) return; past.current.push(clipsRef.current); setClips(n); setSel(null); seek(Math.min(tRef.current, durationOf(n)), false, flatten(n)) }
  const step = (d) => { pause(); seek(tRef.current + d) }
  const addLane = () => { if (lanes <= MAXT) { setLanes(lanes + 1); setActiveLane(lanes) } }
  const removeLane = (tr) => { if (tr === lanes - 1 && tr > 0 && !clipsRef.current.some((c) => c.track === tr)) { setLanes(tr); setActiveLane((a) => Math.min(a, tr - 1)) } }

  // ---- comments: pinned to a source-video moment, so they follow the footage through reorder/trim/layers ----
  const placementsOf = (cm, arr = clipsRef.current) => {
    const tm = timesOf(arr), out = []
    arr.forEach((c, i) => { if (c.video_id === cm.video_id && cm.at >= c.start - 0.001 && cm.at <= c.end + 0.001) out.push({ i, time: tm.get(c.uid) + (cm.at - c.start) }) })
    // a comment sitting exactly on a cut belongs to both neighbours: show one pin
    return out.filter((p, k) => !out.slice(0, k).some((q) => Math.abs(q.time - p.time) < 0.002)).sort((a, b) => a.time - b.time)
  }
  const pinHere = () => { // what the playhead is showing, as {video_id, at, clip}
    const eff = effRef.current
    if (!eff.length) return null
    const { i } = locate(eff, tRef.current), s = eff[i]
    if (!s || s.gap) return null
    const c = clipsRef.current.find((x) => x.uid === s.uid)
    return c ? { video_id: c.video_id, at: r2(clamp(s.start + (tRef.current - layout(eff)[i]), c.start, c.end)), clip: c, i: clipsRef.current.indexOf(c) } : null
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

  const laneFromY = (clientY) => {
    const r = lanesRef.current.getBoundingClientRect()
    return clamp(lanes - 1 - Math.floor((clientY - r.top) / LANE_H), 0, lanes - 1)
  }
  const startTrim = (e, uid, side) => {
    e.stopPropagation(); e.preventDefault()
    pause()
    const arr0 = clipsRef.current, orig = arr0.find((c) => c.uid === uid)
    past.current.push(arr0); future.current = []
    setSel(uid)
    const x0 = e.clientX, maxEnd = durOf[orig.video_id] || Infinity
    // overlay clips must stay clear of their neighbours on the same layer
    const mates = orig.track > 0 ? arr0.filter((c) => c.track === orig.track && c.uid !== uid) : []
    const leftBound = mates.filter((c) => c.at + len(c) <= orig.at + 1e-6).reduce((m, c) => Math.max(m, c.at + len(c)), 0)
    const rightBound = mates.filter((c) => c.at >= orig.at + len(orig) - 1e-6).reduce((m, c) => Math.min(m, c.at), Infinity)
    let lastSeek = 0
    const move = (ev) => {
      const dt = (ev.clientX - x0) / pps
      let ns = orig.start, ne = orig.end, at = orig.at
      if (side === 'l') {
        ns = clamp(snap(orig.start + dt), 0, orig.end - MIN)
        if (orig.track > 0) { ns = Math.max(ns, orig.start + (leftBound - orig.at)); at = r2(orig.at + (ns - orig.start)) }
      } else {
        ne = clamp(snap(orig.end + dt), orig.start + MIN, maxEnd)
        if (orig.track > 0 && rightBound < Infinity) ne = Math.min(ne, orig.start + (rightBound - orig.at))
      }
      const arr = clipsRef.current.map((c) => (c.uid === uid ? { ...c, start: r2(ns), end: r2(ne), shot_id: null, ...(orig.track > 0 ? { at } : {}) } : c))
      setClips(arr)
      const now = performance.now()
      if (now - lastSeek > 120) { // scrub the preview to the edge being trimmed
        lastSeek = now
        const o = timesOf(arr).get(uid)
        seek(side === 'l' ? o : o + (ne - ns) - 0.05, false, flatten(arr))
      }
    }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }

  const startDrag = (e, uid) => {
    if (e.button !== 0) return
    const arr0 = clipsRef.current, c0 = arr0.find((c) => c.uid === uid)
    const x0 = e.clientX
    let moved = false
    setSel(uid)
    const click = (ev) => { const rect = trackRef.current.getBoundingClientRect(); pause(); seek((ev.clientX - rect.left) / pps) }

    if (c0.track > 0) { // layer clip: free move in time, and between layers
      const { over } = splitArr(arr0)
      let cur = { at: c0.at, track: c0.track }
      const move = (ev) => {
        if (!moved && Math.abs(ev.clientX - x0) < 5 && Math.abs(ev.clientY - e.clientY) < 5) return
        moved = true
        const at = r2(Math.max(0, snap(c0.at + (ev.clientX - x0) / pps)))
        const tr = Math.max(1, laneFromY(ev.clientY))
        cur = { at, track: tr }
        const ok = over.filter((c) => c.track === tr && c.uid !== uid).every((c) => at >= c.at + len(c) - 1e-6 || at + len(c0) <= c.at + 1e-6)
        setDrag({ uid, at, track: tr, ok })
      }
      const up = (ev) => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up)
        setDrag(null)
        if (!moved) return click(ev)
        const at = nearestFree(over, cur.track, cur.at, len(c0), uid)
        if (at === c0.at && cur.track === c0.track) return
        const next = arr0.map((c) => (c.uid === uid ? { ...c, at, track: cur.track } : c))
        commit(next); seek(at, false, flatten(next))
      }
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
      return
    }

    // base clip: drag to reorder
    const { base: base0, over } = splitArr(arr0)
    const idx0 = base0.findIndex((c) => c.uid === uid), offs0 = layout(base0)
    let target = idx0
    const move = (ev) => {
      const dx = ev.clientX - x0
      if (!moved && Math.abs(dx) < 5) return
      moved = true
      const center = (offs0[idx0] + len(base0[idx0]) / 2) * pps + dx
      target = base0.reduce((n, c, k) => n + (k !== idx0 && (offs0[k] + len(c) / 2) * pps < center ? 1 : 0), 0)
      setDrag({ uid, dx, target })
    }
    const up = (ev) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up)
      setDrag(null)
      if (!moved) return click(ev)
      if (target !== idx0) {
        const nb = [...base0]; const [m] = nb.splice(idx0, 1); nb.splice(target, 0, m)
        const next = joinArr(nb, over)
        commit(next); seek(timesOf(next).get(uid), false, flatten(next))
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

  const dropTarget = (e) => {
    const rect = trackRef.current.getBoundingClientRect(), x = e.clientX - rect.left, track = laneFromY(e.clientY)
    if (track > 0) return { track, at: r2(Math.max(0, snap(x / pps))) }
    const { base } = splitArr(clipsRef.current), offs = layout(base)
    return { track: 0, index: base.reduce((n, c, k) => n + ((offs[k] + len(c) / 2) * pps < x ? 1 : 0), 0) }
  }
  const mediaTypes = (e) => e.dataTransfer.types.includes(DRAG_TYPE) || e.dataTransfer.types.includes(VID_TYPE)
  const onMediaDrop = (e) => {
    e.preventDefault()
    const o = dropTarget(e); setDropAt(null)
    const sid = Number(e.dataTransfer.getData(DRAG_TYPE)), vid = e.dataTransfer.getData(VID_TYPE)
    if (sid) { const s = shots.find((x) => x.id === sid); s && addShot(s, o) }
    else if (vid) { const v = videos.find((x) => x.id === vid); v && addVideo(v, o) }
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
  const eff = effRef.current
  const total = totalOf(eff), tm = timesOf(clips)
  const here = eff.length ? eff[locate(eff, t).i] : null
  const inGap = !!(here && here.gap)
  const posterSrc = (() => { // our own still of the current frame, shown whenever the player is not playing (hides YouTube's paused/loading overlays)
    if (!here || here.gap) return null
    const off = layout(eff)[locate(eff, t).i], srcT = here.start + (t - off)
    const sh = shotsByVideo[here.video_id] || []
    const s = sh.find((x) => x.start <= srcT + 0.001 && x.end > srcT) || sh[0]
    return s ? s.image : null
  })()
  const visibleSecs = Math.max(total + 8, (scrollRef.current ? scrollRef.current.clientWidth : 900) / pps)
  const tickStep = [0.5, 1, 2, 5, 10, 15, 30, 60].find((s) => s * pps >= 70) || 60
  const ticks = []
  for (let x = 0; x <= visibleSecs; x += tickStep) ticks.push(x)
  const fit = () => { const w = scrollRef.current ? scrollRef.current.clientWidth - 60 : 900; setPps(clamp(w / Math.max(total, 1), 8, 300)) }
  const shotList = shots.filter((s) => !vf || s.video_id === vf)
  const ytVideos = videos.filter((v) => v.platform === 'youtube')
  const { base: baseClips } = splitArr(clips)
  const marker = (() => {
    if (drag && drag.target != null) {
      const others = baseClips.filter((c) => c.uid !== drag.uid)
      return { track: 0, time: others.slice(0, drag.target).reduce((s, c) => s + len(c), 0) }
    }
    if (dropAt) return { track: dropAt.track, time: dropAt.track === 0 ? (layout(baseClips)[dropAt.index] ?? totalOf(baseClips)) : dropAt.at }
    return null
  })()
  const selClip = clips.find((c) => c.uid === sel)
  const timelineInfo = { ...timeline, clips, duration: durationOf(clips), layers: lanes }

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
                  <div key={s.id} className="bitem" draggable title={`${s.video_title}\n${s.start.toFixed(1)}–${s.end.toFixed(1)}s — click to add, or drag onto a layer`}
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
            <YTPlayer controls={false} onReady={(p) => { playerRef.current = p; if (effRef.current.length) seek(tRef.current) }}
              onState={(s) => { clearTimeout(liveTimer.current); if (s === 1) liveTimer.current = setTimeout(() => setLive(true), 700); else setLive(false); // keep our still up through YouTube's start-up flash
                 if (s === 1) { trust.current = true; stall.current = { since: 0, kicked: false } }
                if (s === 2 && playingRef.current && trust.current && performance.now() > settle.current + 300 && effRef.current[curIdx.current] && !effRef.current[curIdx.current].gap) pause() // paused from inside the player
                if (s === 1 && pendingPause.current) { pendingPause.current = false; try { playerRef.current.pauseVideo() } catch {} } }} />
            {!inGap && !(playing && live) && posterSrc && <img className="vposter" src={posterSrc} alt="" draggable={false} />}
            {inGap && <div className="gapcover"><span>No clip on any layer</span></div>}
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
            {selClip && <span className="lbl sel-info">{selClip.track > 0 ? `Layer ${selClip.track + 1} · ` : ''}{selClip.title.slice(0, 40)} · {selClip.start.toFixed(1)}–{selClip.end.toFixed(1)}s</span>}
          </div>
        </section>

        {cpanel && (() => {
          const here = pinHere()
          const rows = comments.map((cm) => ({ cm, pl: placementsOf(cm) }))
          rows.sort((a, b) => (a.pl.length ? a.pl[0].time : 1e9) - (b.pl.length ? b.pl[0].time : 1e9))
          return (
            <aside className="cpanel">
              <header><b>Comments</b><button className="icon-btn sm" onClick={() => setCpanel(false)} aria-label="Close comments"><Icon name="x" size={14} /></button></header>
              <div className="composer">
                <textarea ref={composer} value={ctext} onChange={(e) => setCtext(e.target.value)} placeholder={here ? 'Add a comment…' : clips.length ? 'Move the playhead onto a clip' : 'Add clips first'} disabled={!here}
                  onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') addComment() }} />
                <div className="scope">
                  <label><input type="radio" checked={cscope === 'moment'} onChange={() => setCscope('moment')} /> This moment{here ? ` (${fmt(t)})` : ''}</label>
                  <label><input type="radio" checked={cscope === 'clip'} onChange={() => setCscope('clip')} /> Whole clip{here ? ` ${here.i + 1}` : ''}</label>
                </div>
                <button className="btn primary sm" disabled={!ctext.trim() || !here} onClick={addComment}>Comment</button>
              </div>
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
          <i className="vsep" />
          <button className="btn sm" onClick={addLane} disabled={lanes > MAXT} title="Add a layer above. Clips on higher layers cover the ones below."><Icon name="layers" />Add layer</button>
          <span className="lbl addto">Adding to <b>{activeLane === 0 ? 'Base' : `Layer ${activeLane + 1}`}</b></span>
          <span className="sp" />
          <Icon name="minus" size={14} className="dim" />
          <input type="range" min="8" max="300" value={pps} onChange={(e) => setPps(Number(e.target.value))} aria-label="Timeline zoom" />
          <Icon name="plus" size={14} className="dim" />
          <button className="btn sm" onClick={fit}><Icon name="fit" />Fit</button>
        </div>
        <div className="tl-scroll" ref={scrollRef}>
          <div className="tl-inner" ref={trackRef} style={{ width: visibleSecs * pps }}
            onDragOver={(e) => { if (mediaTypes(e)) { e.preventDefault(); const o = dropTarget(e); setDropAt(o); setActiveLane(o.track) } }}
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
            <div className="lanes" ref={lanesRef}>
              {Array.from({ length: lanes }, (_, k) => lanes - 1 - k).map((tr) => (
                <div key={tr} className={'lane' + (tr === 0 ? ' base' : '') + (activeLane === tr ? ' active' : '')} style={{ height: LANE_H }}
                  onPointerDown={(e) => { if (e.target === e.currentTarget) scrub(e) }}>
                  <button className="lane-tag" onPointerDown={(e) => e.stopPropagation()} onClick={() => setActiveLane(tr)}
                    title={tr === 0 ? 'Base track: clips play back to back' : 'Layer: covers the tracks below it where clips overlap'}>
                    {tr === 0 ? 'Base' : `Layer ${tr + 1}`}
                    {tr > 0 && tr === lanes - 1 && !clips.some((c) => c.track === tr) && <span className="lane-x" role="button" aria-label="Remove empty layer" onClick={(e) => { e.stopPropagation(); removeLane(tr) }}><Icon name="x" size={11} /></span>}
                  </button>
                  {clips.filter((c) => (drag && drag.uid === c.uid && drag.track != null ? drag.track : c.track) === tr).map((c) => {
                    const dragging = drag && drag.uid === c.uid
                    const layerDrag = dragging && drag.track != null
                    const t0 = layerDrag ? drag.at : tm.get(c.uid)
                    const shs = (shotsByVideo[c.video_id] || []).filter((s) => s.end > c.start && s.start < c.end)
                    return (
                      <div key={c.uid} className={'blk' + (c.uid === sel ? ' sel' : '') + (dragging ? ' dragging' : '') + (layerDrag && !drag.ok ? ' invalid' : '') + (c.track > 0 ? ' over' : '')}
                        style={{ left: t0 * pps, width: Math.max(len(c) * pps, 6), transform: dragging && !layerDrag ? `translateX(${drag.dx}px)` : undefined }}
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
                  {marker && marker.track === tr && <div className="mark" style={{ left: marker.time * pps }} />}
                </div>
              ))}
            </div>
            <div className="playhead" style={{ left: t * pps }}><i onPointerDown={scrub} /></div>
          </div>
        </div>
        <p className="keys"><kbd>Space</kbd> play <kbd>S</kbd> split <kbd>C</kbd> comment <kbd>Del</kbd> delete <kbd>←</kbd><kbd>→</kbd> step <kbd>⌘Z</kbd> undo · drag edges to trim, drag clips to move · higher layers cover lower ones</p>
      </section>
      {exporting && <ExportModal timeline={timelineInfo} flush={flush} onClose={() => setExporting(false)} />}
    </div>
  )
}
