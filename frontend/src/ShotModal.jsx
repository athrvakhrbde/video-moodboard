import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import ShotCard from './ShotCard.jsx'
import YTPlayer from './YTPlayer.jsx'
import Icon from './Icon.jsx'
import { Popover } from './ui.jsx'

const r1 = (n) => Math.round(n * 100) / 100

export default function ShotModal({ shot, timelines, canvases, onClose, onOpen, onAddClip, onAddCanvas }) {
  const [similar, setSimilar] = useState([])
  const [tIn, setIn] = useState(shot.start)
  const [tOut, setOut] = useState(shot.end)
  const [now, setNow] = useState(shot.start)
  const [flash, setFlash] = useState('')
  const [target, setTarget] = useState('')
  const player = useRef()
  const watch = useRef()
  const yt = shot.embed.kind === 'youtube'
  const sorted = [...timelines].sort((a, b) => b.updated_at - a.updated_at)
  const targetId = target || (sorted[0] ? String(sorted[0].id) : 'new')

  useEffect(() => {
    setSimilar([])
    api.similar(shot.id).then(setSimilar).catch(() => {})
    setIn(shot.start); setOut(shot.end)
    const p = player.current
    if (p && p.seekTo) { p.seekTo(shot.start, true); p.playVideo() }
  }, [shot.id])
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  useEffect(() => {
    const t = setInterval(() => { const p = player.current; if (p && p.getCurrentTime) setNow(p.getCurrentTime()) }, 200)
    return () => clearInterval(t)
  }, [])
  useEffect(() => () => clearInterval(watch.current), [])

  const cur = () => (player.current && player.current.getCurrentTime ? r1(player.current.getCurrentTime()) : 0)
  const preview = () => {
    const p = player.current
    if (!p) return
    p.seekTo(tIn, true); p.playVideo()
    clearInterval(watch.current)
    watch.current = setInterval(() => { if (p.getCurrentTime() >= tOut) { p.pauseVideo(); clearInterval(watch.current) } }, 60)
  }
  const valid = tOut - tIn >= 0.2 && tIn >= 0 && (!shot.duration || tOut <= shot.duration + 0.01)
  const add = async () => {
    const name = await onAddClip({ video_id: shot.video_id, start: tIn, end: tOut, shot_id: tIn === shot.start && tOut === shot.end ? shot.id : null }, targetId === 'new' ? 'new' : Number(targetId), true)
    if (name) { setFlash(`Added ${r1(tOut - tIn)}s to “${name}”`); setTimeout(() => setFlash(''), 2800) }
  }

  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <button className="icon-btn close" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        <div className="stage">
          {yt
            ? <YTPlayer videoId={shot.native_id} start={shot.start} onReady={(p) => { player.current = p; p.seekTo(shot.start, true); p.playVideo() }} />
            : <iframe className="tweet" src={shot.embed.src} title="post" allow="autoplay; encrypted-media" />}
        </div>

        <div className="modal-body">
          <div className="titlerow">
            <div>
              <h2>{shot.video_title}</h2>
              <p className="sub">Shot {shot.idx + 1} · {shot.start.toFixed(1)}–{shot.end.toFixed(1)}s ({shot.length}s)
                {!yt && ' · X embeds can’t seek, so this plays from the start of the post and can’t be used in timelines'}</p>
            </div>
            <div className="row">
              <span className="dots lg">{shot.colors.map((c) => <i key={c.hex} style={{ background: c.hex }} title={c.hex} />)}</span>
              <Popover trigger={({ toggle }) => <button className="btn" onClick={toggle}><Icon name="canvas" />Add to canvas<Icon name="chevron-down" size={14} /></button>}>
                {[...canvases].sort((a, b) => b.updated_at - a.updated_at).map((c) => (
                  <button key={c.id} className="mitem" onClick={() => onAddCanvas(shot, c.id)}><Icon name="canvas" /><span>{c.name}</span><em>{c.items.length}</em></button>
                ))}
                <button className="mitem" onClick={() => onAddCanvas(shot, 'new')}><Icon name="plus" /><span>New canvas</span></button>
              </Popover>
              <a className="btn" href={yt ? shot.embed.watch : shot.url} target="_blank" rel="noreferrer"><Icon name="external" />Source</a>
            </div>
          </div>

          {yt && (
            <div className="rangebox">
              <div className="rangebox-head"><b>Pick a range for a timeline</b><span className="lbl">Playhead <span className="mono">{now.toFixed(1)}s</span></span></div>
              <div className="rrow">
                <button className="btn" onClick={() => setIn(cur())}>Mark in</button>
                <label className="num">In<input className="input" type="number" step="0.1" min="0" value={tIn} onChange={(e) => setIn(Number(e.target.value))} /></label>
                <label className="num">Out<input className="input" type="number" step="0.1" min="0" value={tOut} onChange={(e) => setOut(Number(e.target.value))} /></label>
                <button className="btn" onClick={() => setOut(cur())}>Mark out</button>
                <span className={'mono dur' + (valid ? '' : ' bad')}>{valid ? `${r1(tOut - tIn)}s` : 'Invalid range'}</span>
                <span className="sp" />
                <button className="btn" onClick={() => { setIn(shot.start); setOut(shot.end) }}>Reset</button>
                <button className="btn" onClick={preview} disabled={!valid}><Icon name="play" />Preview</button>
              </div>
              <div className="rrow">
                <select className="select" value={targetId} onChange={(e) => setTarget(e.target.value)}>
                  {sorted.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  <option value="new">＋ New timeline</option>
                </select>
                <button className="btn primary" onClick={add} disabled={!valid}><Icon name="plus" />Add to timeline</button>
                {flash && <span className="ok"><Icon name="check" size={14} />{flash}</span>}
              </div>
            </div>
          )}

          <h3 className="section">Similar palettes</h3>
          <div className="grid small">
            {similar.map((s) => <ShotCard key={s.id} shot={s} compact onOpen={onOpen} />)}
          </div>
        </div>
      </div>
    </div>
  )
}
