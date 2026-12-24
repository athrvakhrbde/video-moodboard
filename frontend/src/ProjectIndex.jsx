import AppBar from './AppBar.jsx'
import Icon from './Icon.jsx'
import { KebabMenu, timeAgo } from './ui.jsx'

function Collage({ images, icon }) {
  const imgs = images.slice(0, 4)
  if (!imgs.length) return <div className="collage empty"><Icon name={icon} size={28} /></div>
  return (
    <div className={'collage n' + imgs.length}>
      {imgs.map((src, i) => <img key={i} src={src} alt="" loading="lazy" draggable={false} />)}
    </div>
  )
}

// Gallery of projects (timelines or canvases): create, open, rename, duplicate, delete.
export default function ProjectIndex({ view, go, title, blurb, icon, noun, items, previewOf, metaOf, onOpen, onCreate, onRename, onDuplicate, onDelete }) {
  const sorted = [...items].sort((a, b) => b.updated_at - a.updated_at)
  return (
    <div className="shell">
      <AppBar view={view} go={go} />
      <main className="page">
        <div className="page-head">
          <div>
            <h1>{title}</h1>
            <p>{blurb}</p>
          </div>
          <button className="btn primary owner" onClick={onCreate}><Icon name="plus" />New {noun}</button>
        </div>

        {sorted.length === 0 ? (
          <div className="empty">
            <div className="empty-art"><Icon name={icon} size={30} /></div>
            <h2>No {noun}s yet</h2>
            <p>{blurb}</p>
            <button className="btn primary" onClick={onCreate}><Icon name="plus" />Create your first {noun}</button>
          </div>
        ) : (
          <div className="pgrid">
            <button className="pcard new owner" onClick={onCreate}>
              <div className="pthumb"><Icon name="plus" size={22} /><span>New {noun}</span></div>
            </button>
            {sorted.map((p) => (
              <div key={p.id} className="pcard" onClick={() => onOpen(p.id)} role="link" tabIndex={0}
                onKeyDown={(e) => { if (e.key === 'Enter') onOpen(p.id) }}>
                <div className="pthumb"><Collage images={previewOf(p)} icon={icon} />
                  <div className="pmenu" onClick={(e) => e.stopPropagation()}>
                    <KebabMenu items={[
                      { label: 'Open', icon: 'external', onClick: () => onOpen(p.id) },
                      { label: 'Rename', icon: 'pencil', onClick: () => onRename(p) },
                      { label: 'Duplicate', icon: 'copy', onClick: () => onDuplicate(p) },
                      '-',
                      { label: 'Delete', icon: 'trash', danger: true, onClick: () => onDelete(p) },
                    ]} />
                  </div>
                </div>
                <div className="pmeta">
                  <b title={p.name}>{p.name}</b>
                  <span>{metaOf(p)} · Edited {timeAgo(p.updated_at)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  )
}
