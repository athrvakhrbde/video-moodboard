import { useEffect, useRef, useState } from 'react'
import Icon from './Icon.jsx'
import { Popover } from './ui.jsx'

export const DRAG_TYPE = 'application/x-shot-id'
const recent = (list) => [...list].sort((a, b) => b.updated_at - a.updated_at).slice(0, 4)

// Targets menu: pick which timeline / canvas a shot goes to (or start a new one).
export function AddMenu({ shot, timelines, canvases, onAddTimeline, onAddCanvas }) {
  const yt = shot.embed.kind === 'youtube'
  return (
    <>
      {yt && <>
        <div className="mlabel">Add to timeline</div>
        {recent(timelines).map((t) => <button key={t.id} className="mitem" onClick={() => onAddTimeline(shot, t.id)}><Icon name="timeline" /><span>{t.name}</span><em>{t.clips.length}</em></button>)}
        <button className="mitem" onClick={() => onAddTimeline(shot, 'new')}><Icon name="plus" /><span>New timeline</span></button>
        <div className="msep" />
      </>}
      <div className="mlabel">Add to canvas</div>
      {recent(canvases).map((c) => <button key={c.id} className="mitem" onClick={() => onAddCanvas(shot, c.id)}><Icon name="canvas" /><span>{c.name}</span><em>{c.items.length}</em></button>)}
      <button className="mitem" onClick={() => onAddCanvas(shot, 'new')}><Icon name="plus" /><span>New canvas</span></button>
    </>
  )
}

export default function ShotCard({ shot, timelines = [], canvases = [], onAddTimeline, onAddCanvas, onOpen, onSimilar, compact }) {
  const [playing, setPlaying] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const timer = useRef()
  const canPlay = shot.embed.kind === 'youtube'

  useEffect(() => () => clearTimeout(timer.current), [])
  const enter = () => {
    if (!canPlay || compact) return
    timer.current = setTimeout(() => setPlaying(true), 250) // don't spin up a player on fly-by
  }
  const leave = () => { clearTimeout(timer.current); setPlaying(false) }

  return (
    <figure
      className={'card' + (playing ? ' playing' : '') + (menuOpen ? ' menu-open' : '')}
      draggable
      onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, String(shot.id)); e.dataTransfer.effectAllowed = 'copy'; leave() }}
      onMouseEnter={enter}
      onMouseLeave={leave}
      onClick={() => onOpen(shot)}
      style={{ '--ar': `${shot.w} / ${shot.h}` }}
    >
      <div className="media">
        <img src={shot.image} alt="" loading="lazy" draggable={false} />
        {playing && <iframe src={shot.embed.src} title={`shot ${shot.idx}`} allow="autoplay; encrypted-media" tabIndex={-1} />}
      </div>
      {!compact && (
        <div className="hud" onClick={(e) => e.stopPropagation()}>
          <div className="hud-top">
            <button className="hud-btn" title="Find shots with a similar palette" onClick={() => onSimilar(shot)}><Icon name="layers" />Similar</button>
            <Popover onOpenChange={setMenuOpen} trigger={({ toggle }) => (
              <button className="hud-btn solid" onClick={toggle}><Icon name="plus" />Add</button>
            )}>
              <AddMenu shot={shot} timelines={timelines} canvases={canvases} onAddTimeline={onAddTimeline} onAddCanvas={onAddCanvas} />
            </Popover>
          </div>
          <div className="hud-bottom">
            <span className="badge">{shot.embed.kind === 'x' ? 'X · ' : ''}{shot.length.toFixed(1)}s</span>
            <span className="dots">{shot.colors.slice(0, 5).map((c) => <i key={c.hex} style={{ background: c.hex }} />)}</span>
          </div>
        </div>
      )}
    </figure>
  )
}
