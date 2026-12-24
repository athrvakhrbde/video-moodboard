import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import Icon from './Icon.jsx'

const why = (e) => {
  const m = String(e.message || e)
  try { return JSON.parse(m.slice(m.indexOf('{'))).detail || m } catch { return m }
}
const active = (j) => j.status === 'queued' || j.status === 'running'

// Always mounted so a video that finishes after the dialog is closed still shows up in the library.
export default function AddVideo({ open, onClose, onOpen, onAdded, onShow }) {
  const [url, setUrl] = useState('')
  const [jobs, setJobs] = useState([])
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const seen = useRef(null) // job ids already finished; null until the first poll
  const running = jobs.some(active)

  const take = (list) => {
    const done = list.filter((j) => j.status === 'done')
    if (seen.current) {
      const fresh = done.filter((j) => !seen.current.has(j.id))
      if (fresh.length) onAdded(fresh, open)
    }
    seen.current = new Set(done.map((j) => j.id))
    setJobs(list)
  }
  const poll = () => api.videoJobs().then(take).catch(() => {})
  const pollRef = useRef(poll); pollRef.current = poll

  useEffect(() => { pollRef.current() }, [open])
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => pollRef.current(), 1500)
    return () => clearInterval(t)
  }, [running])
  useEffect(() => {
    if (!open) return
    setErr('')
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [open, onClose])

  const submit = async (e) => {
    e.preventDefault()
    if (!url.trim() || busy) return
    setBusy(true); setErr('')
    try {
      const job = await api.addVideo(url.trim())
      if (!seen.current) seen.current = new Set()
      if (job.status === 'done') seen.current.add(job.id)
      setJobs((l) => [...l.filter((x) => x.id !== job.id), job])
      setUrl('')
      await poll()
    } catch (x) { setErr(why(x)) } finally { setBusy(false) }
  }

  if (!open) return running ? <button className="add-pill" onClick={onOpen}><i className="spin" />Adding {jobs.filter(active).length === 1 ? 'a video' : `${jobs.filter(active).length} videos`}…</button> : null
  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="dialog wide" role="dialog" aria-label="Add a video" onMouseDown={(e) => e.stopPropagation()}>
        <button className="icon-btn close" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        <h2>Add a video</h2>
        <form className="add-row" onSubmit={submit}>
          <input className="input" autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Paste a YouTube or X link" aria-label="Video link" />
          <button className="btn primary" disabled={!url.trim() || busy}>Add</button>
        </form>
        {err && <p className="add-err" role="alert">{err}</p>}
        <p className="hint">The video is split into shots and added to your library. Nothing but one still per shot is saved. It takes a minute or two, and you can close this.</p>
        {jobs.length > 0 && (
          <ul className="jobs">
            {[...jobs].reverse().map((j) => (
              <li key={j.id} className={j.status}>
                <span className="dot">{active(j) ? <i className="spin" /> : <Icon name={j.status === 'done' ? 'check' : 'x'} size={14} />}</span>
                <div><b>{j.title || j.url}</b>
                  <small>{j.status === 'failed' ? j.error : j.status === 'done' ? `${j.step === 'Done' ? 'Added' : j.step} · ${j.shots} shots` : `${j.step}…`}</small>
                  {j.warning && <small className="warn">{j.warning}</small>}
                </div>
                {j.status === 'done' && <button className="btn sm" onClick={() => onShow(j.video_id)}>Show shots</button>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
