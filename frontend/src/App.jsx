import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, authState } from './api'
import AppBar from './AppBar.jsx'
import AddVideo from './AddVideo.jsx'
import Patterns from './Patterns.jsx'
import ProjectIndex from './ProjectIndex.jsx'
import ShotCard from './ShotCard.jsx'
import ShotModal from './ShotModal.jsx'
import Editor from './Editor.jsx'
import Canvas from './Canvas.jsx'
import Icon from './Icon.jsx'
import Login from './Login.jsx'
import { DialogHost, Segmented, ask, confirmDialog, mmss } from './ui.jsx'

const LENGTHS = [
  { label: 'Any length', min: 0, max: 1e9 },
  { label: '< 1.5s', min: 0, max: 1.5 },
  { label: '1.5–3s', min: 1.5, max: 3 },
  { label: '3–6s', min: 3, max: 6 },
  { label: '6s +', min: 6, max: 1e9 },
]
const VIEWS = ['home', 'timelines', 'canvases', 'patterns']
const parseHash = () => {
  const [v, id] = location.hash.replace(/^#\/?/, '').split('/')
  return { view: VIEWS.includes(v) ? v : 'home', id: Number(id) || null }
}
const nextName = (base, list) => {
  const names = new Set(list.map((x) => x.name))
  if (!names.has(base)) return base
  let n = 2
  while (names.has(`${base} ${n}`)) n++
  return `${base} ${n}`
}

export default function App() {
  const [route, setRoute] = useState(parseHash)
  useEffect(() => {
    const f = () => setRoute(parseHash())
    window.addEventListener('hashchange', f)
    return () => window.removeEventListener('hashchange', f)
  }, [])
  const go = useCallback((view, id) => { location.hash = '/' + view + (id ? '/' + id : ''); window.scrollTo({ top: 0 }) }, [])

  const [facets, setFacets] = useState({ videos: [], colors: [] })
  const [shots, setShots] = useState([])
  const [all, setAll] = useState({})
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [video, setVideo] = useState('')
  const [colors, setColors] = useState([])
  const [len, setLen] = useState(0)
  const [similarOf, setSimilarOf] = useState(null)
  const [modal, setModal] = useState(null)
  const [adding, setAdding] = useState(false)
  const [rev, setRev] = useState(0)   // bumped when the library changes
  const closeAdd = useCallback(() => setAdding(false), [])
  const [err, setErr] = useState('')
  const [toast, setToast] = useState(null)
  const [timelines, setTimelines] = useState([])
  const [canvases, setCanvases] = useState([])
  const [ready, setReady] = useState(false)
  const [auth, setAuth] = useState({ checked: false, required: false, authed: true })
  const [signIn, setSignIn] = useState(false) // visitors browse; the sign-in screen appears only when asked for
  const loadAll = () => {
    api.facets().then(setFacets).catch(fail)
    api.shots().then((l) => setAll(Object.fromEntries(l.map((s) => [s.id, s])))).catch(fail)
    Promise.all([api.timelines().then(setTimelines), api.canvases().then(setCanvases)]).catch(fail).finally(() => setReady(true))
  }
  useEffect(() => {
    api.authStatus()
      .then((a) => { authState.required = a.required; authState.authed = a.authed; setAuth({ checked: true, ...a }); loadAll() })
      .catch(() => { setAuth({ checked: true, required: false, authed: true }); loadAll() })
    const f = () => { if (!authState.required) return; setAuth((a) => ({ ...a, authed: false })); authState.authed = false; setSignIn(true) } // a change was refused
    const i = () => setSignIn(true)
    window.addEventListener('sign-in', i)
    const o = () => api.logout().finally(() => location.reload())
    window.addEventListener('auth-required', f); window.addEventListener('sign-out', o)
    return () => { window.removeEventListener('auth-required', f); window.removeEventListener('sign-out', o); window.removeEventListener('sign-in', i) }
  }, [])

  const fail = (e) => setErr(String(e.message || e))
  const say = (msg, to) => { setToast({ msg, to }); clearTimeout(say.t); say.t = setTimeout(() => setToast(null), 4000) }

  useEffect(() => {
    if (!auth.checked) return
    setLoading(true)
    const t = setTimeout(() => {
      const f = similarOf
        ? api.similar(similarOf.id)
        : api.shots({ video, q, color: colors.join(','), min_len: LENGTHS[len].min, max_len: LENGTHS[len].max })
      f.then((l) => { setShots(l); setLoading(false) }).catch((e) => { fail(e); setLoading(false) })
    }, 150)
    return () => clearTimeout(t)
  }, [q, video, colors, len, similarOf, auth.checked, rev])

  const videoById = useMemo(() => Object.fromEntries(facets.videos.map((v) => [v.id, v])), [facets])
  const thumbFor = (it) => (it.shot_id && all[it.shot_id]?.image) || videoById[it.video_id]?.thumb

  const onAdded = () => {
    api.facets().then(setFacets).catch(fail)
    api.shots().then((l) => setAll(Object.fromEntries(l.map((s) => [s.id, s])))).catch(fail)
    setRev((n) => n + 1)
  }
  const showVideo = (vid) => { setAdding(false); setQ(''); setColors([]); setLen(0); setSimilarOf(null); setVideo(vid); go('home') }

  // ---- generic project helpers (timelines and canvases behave the same) ----
  const projects = (kind) => {
    const isTl = kind === 'timelines'
    const list = isTl ? timelines : canvases, setList = isTl ? setTimelines : setCanvases
    const noun = isTl ? 'timeline' : 'canvas'
    const A = isTl
      ? { create: api.createTimeline, rename: api.renameTimeline, dup: api.duplicateTimeline, del: api.deleteTimeline }
      : { create: api.createCanvas, rename: api.renameCanvas, dup: api.duplicateCanvas, del: api.deleteCanvas }
    const replace = (p) => setList((l) => l.map((x) => (x.id === p.id ? p : x)))
    return {
      list, noun, replace,
      create: async () => { try { const p = await A.create(nextName(`Untitled ${noun}`, list)); setList((l) => [...l, p]); go(kind, p.id); return p } catch (e) { fail(e) } },
      rename: async (p, name) => {
        const n = name || (await ask({ title: `Rename ${noun}`, value: p.name, confirm: 'Rename' }))
        if (n && n !== p.name) A.rename(p.id, n).then(replace).catch(fail)
      },
      duplicate: (p) => A.dup(p.id).then((c) => { setList((l) => [...l, c]); say(`Duplicated “${p.name}”`, { view: kind, id: c.id }) }).catch(fail),
      remove: async (p) => {
        const ok = await confirmDialog({ title: `Delete “${p.name}”?`, body: `This ${noun} will be deleted. Your library shots are not affected.`, confirm: 'Delete', danger: true })
        if (ok) A.del(p.id).then(() => setList((l) => l.filter((x) => x.id !== p.id))).catch(fail)
      },
    }
  }
  const TL = projects('timelines'), CV = projects('canvases')

  // Add a library shot / range to a timeline or canvas. `target` = project id, 'new', or omitted (most recently edited).
  const pick = (list, target) => (typeof target === 'number' ? list.find((x) => x.id === target) : [...list].sort((a, b) => b.updated_at - a.updated_at)[0])
  const addClip = async (spec, target) => {
    try {
      if (spec.shot_id && !spec.video_id) {
        const s = all[spec.shot_id]
        if (!s) return null
        spec = { video_id: s.video_id, start: s.start, end: s.end, shot_id: s.id }
      }
      if (videoById[spec.video_id]?.platform === 'x') { setErr('X videos can’t be used in timelines (X embeds can’t seek).'); return null }
      let t = target === 'new' ? null : pick(timelines, target)
      if (!t) { t = await api.createTimeline(nextName('Untitled timeline', timelines)); setTimelines((l) => [...l, t]) }
      const updated = await api.addClip(t.id, spec)
      TL.replace(updated)
      say(`Added to “${updated.name}”`, { view: 'timelines', id: updated.id })
      return updated.name
    } catch (e) { fail(e); return null }
  }
  // Send several ranges (e.g. trimmed canvas tiles) to a timeline in order.
  const addClips = async (specs, target) => {
    try {
      specs = specs.filter((s) => videoById[s.video_id]?.platform !== 'x')
      if (!specs.length) { setErr('X videos can’t be used in timelines (X embeds can’t seek).'); return }
      let t = target === 'new' ? null : pick(timelines, target)
      if (!t) { t = await api.createTimeline(nextName('Untitled timeline', timelines)); setTimelines((l) => [...l, t]) }
      let updated = t
      for (const s of specs) updated = await api.addClip(t.id, s)
      TL.replace(updated)
      say(`Added ${specs.length} clip${specs.length > 1 ? 's' : ''} to “${updated.name}”`, { view: 'timelines', id: updated.id })
    } catch (e) { fail(e) }
  }
  const addToCanvas = async (shot, target) => {
    try {
      let c = target === 'new' ? null : pick(canvases, target)
      if (!c) { c = await api.createCanvas(nextName('Untitled canvas', canvases)); setCanvases((l) => [...l, c]) }
      const updated = await api.addToCanvas(c.id, { kind: 'media', video_id: shot.video_id, shot_id: shot.id, start: shot.start, end: shot.end })
      CV.replace(updated)
      say(`Added to “${updated.name}”`, { view: 'canvases', id: updated.id })
    } catch (e) { fail(e) }
  }
  const addShotToTimeline = (s, target) => addClip({ shot_id: s.id }, target)

  const openSimilar = useCallback((s) => { setSimilarOf(s); setModal(null); window.scrollTo({ top: 0 }) }, [])
  const toggleColor = (n) => { setColors((c) => (c.includes(n) ? c.filter((x) => x !== n) : [...c, n])); setSimilarOf(null) }
  const filtered = !!(q || video || colors.length || len)
  const clear = () => { setQ(''); setVideo(''); setColors([]); setLen(0); setSimilarOf(null) }

  // ---- routing ----
  let body
  const { view, id } = route
  const missing = (list) => ready && id && !list.find((x) => x.id === id)
  useEffect(() => {
    if (view === 'timelines' && missing(timelines)) go('timelines')
    if (view === 'canvases' && missing(canvases)) go('canvases')
  })

  if (view === 'timelines' && id) {
    const t = timelines.find((x) => x.id === id)
    body = t ? (
      <Editor key={t.id} timeline={t} onRename={(n) => TL.rename(t, n)} onSaved={TL.replace}
        shots={Object.values(all)} videos={facets.videos} view={view} go={go} />
    ) : <div className="shell"><AppBar view={view} go={go} /></div>
  } else if (view === 'canvases' && id) {
    const c = canvases.find((x) => x.id === id)
    body = c ? (
      <Canvas key={c.id} doc={c} onRename={(n) => CV.rename(c, n)} onSaved={CV.replace}
        shots={Object.values(all)} videos={facets.videos} timelines={timelines} onToTimeline={addClips} view={view} go={go} />
    ) : <div className="shell"><AppBar view={view} go={go} /></div>
  } else if (view === 'timelines') {
    body = (
      <ProjectIndex view={view} go={go} title="Timelines" icon="timeline" noun="timeline"
        blurb="Cut sequences from any moment of any video in your library, then export them as one MP4."
        items={timelines} previewOf={(t) => t.clips.map((c) => c.image).filter(Boolean)}
        metaOf={(t) => `${t.clips.length} clip${t.clips.length === 1 ? '' : 's'} · ${mmss(t.duration)}`}
        onOpen={(pid) => go('timelines', pid)} onCreate={TL.create} onRename={TL.rename} onDuplicate={TL.duplicate} onDelete={TL.remove} />
    )
  } else if (view === 'patterns') {
    body = <Patterns go={go} colorList={facets.colors} onError={fail} />
  } else if (view === 'canvases') {
    body = (
      <ProjectIndex view={view} go={go} title="Canvases" icon="canvas" noun="canvas"
        blurb="An open board for arranging shots, clips and notes side by side. Think Figma, for footage."
        items={canvases} previewOf={(c) => c.items.filter((i) => i.kind === 'media').map(thumbFor).filter(Boolean)}
        metaOf={(c) => `${c.items.length} item${c.items.length === 1 ? '' : 's'}`}
        onOpen={(pid) => go('canvases', pid)} onCreate={CV.create} onRename={CV.rename} onDuplicate={CV.duplicate} onDelete={CV.remove} />
    )
  } else {
    body = (
      <div className="shell">
        <AppBar view="home" go={go}>
          <label className="search"><Icon name="search" /><input placeholder="Search videos by title" value={q} onChange={(e) => { setQ(e.target.value); setSimilarOf(null) }} />
            {q && <button className="icon-btn sm" onClick={() => setQ('')} aria-label="Clear search"><Icon name="x" size={14} /></button>}
          </label>
          <button className="btn primary owner" onClick={() => setAdding(true)} aria-label="Add video" title="Add a video"><Icon name="plus" /><span className="lab">Add video</span></button>
        </AppBar>
        <main className="page wide">
          <div className="filters">
            <div className="swatches" role="group" aria-label="Filter by colour">
              {facets.colors.map((c) => (
                <button key={c.name} title={c.name} aria-pressed={colors.includes(c.name)} className={colors.includes(c.name) ? 'sel' : ''}
                  style={{ background: c.hex }} onClick={() => toggleColor(c.name)} />
              ))}
            </div>
            <select className="select" value={video} onChange={(e) => { setVideo(e.target.value); setSimilarOf(null) }}>
              <option value="">All videos · {facets.videos.reduce((n, v) => n + v.shots, 0)} shots</option>
              {facets.videos.map((v) => <option key={v.id} value={v.id}>{v.title.slice(0, 60)} ({v.shots})</option>)}
            </select>
            <Segmented value={len} onChange={(i) => { setLen(i); setSimilarOf(null) }} options={LENGTHS.map((l, i) => ({ value: i, label: l.label }))} />
            {(filtered || similarOf) && <button className="btn ghost" onClick={clear}><Icon name="x" size={14} />Clear</button>}
          </div>

          {similarOf && (
            <div className="banner"><Icon name="layers" />Shots with palettes similar to <img src={similarOf.image} alt="" />
              <button className="btn sm" onClick={() => setSimilarOf(null)}>Back to all shots</button></div>
          )}

          <div className="grid">
            {shots.map((s) => (
              <ShotCard key={s.id} shot={s} timelines={timelines} canvases={canvases}
                onAddTimeline={addShotToTimeline} onAddCanvas={addToCanvas} onOpen={setModal} onSimilar={openSimilar} />
            ))}
          </div>
          {!loading && shots.length === 0 && (
            <div className="empty"><div className="empty-art"><Icon name="search" size={28} /></div><h2>No shots match</h2>
              <p>{filtered ? 'Try removing a filter.' : 'Add a YouTube or X link to fill your library.'}</p>
              {!filtered && <button className="btn primary" onClick={() => setAdding(true)}>Add video</button>}
              {filtered && <button className="btn" onClick={clear}>Clear filters</button>}</div>
          )}
        </main>
        {modal && <ShotModal shot={modal} timelines={timelines} canvases={canvases} onClose={() => setModal(null)} onOpen={setModal}
          onAddCanvas={addToCanvas} onAddClip={addClip} />}
      </div>
    )
  }

  if (!auth.checked) return null
  // reload after signing in: screens drop any change that was refused while viewing
  if (signIn) return <Login onDone={() => location.reload()} onCancel={() => location.reload()} />

  return (
    <div className={auth.authed ? undefined : 'viewing'}>
      {body}
      <DialogHost />
      <AddVideo open={adding} onOpen={() => setAdding(true)} onClose={closeAdd} onAdded={onAdded} onShow={showVideo} />
      <div className="snacks">
        {err && <div className="snack err"><span>{err}</span><button onClick={() => setErr('')} aria-label="Dismiss"><Icon name="x" size={14} /></button></div>}
        {toast && <div className="snack"><Icon name="check" size={15} /><span>{toast.msg}</span><button className="link" onClick={() => { go(toast.to.view, toast.to.id); setToast(null) }}>Open</button></div>}
      </div>
    </div>
  )
}
