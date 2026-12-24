import { useState } from 'react'
import { api } from './api'
import Icon, { Logo } from './Icon.jsx'

export default function Login({ onDone, onCancel }) {
  const [pw, setPw] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e) => {
    e.preventDefault()
    if (!pw || busy) return
    setBusy(true); setErr('')
    try { await api.login(pw); onDone() }
    catch (ex) { setErr(/429/.test(ex.message) ? 'Too many attempts. Try again in a minute.' : /401/.test(ex.message) ? 'Wrong password.' : 'Could not sign in.'); setBusy(false) }
  }
  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <Logo size={34} />
        <h1>Moodboard</h1>
        <p>Enter the password to make changes.</p>
        <input className="input" type="password" autoFocus autoComplete="current-password" placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)} aria-label="Password" />
        {err && <div className="login-err" role="alert">{err}</div>}
        <button className="btn primary" disabled={!pw || busy}>{busy ? 'Checking…' : <>Continue<Icon name="chevron-right" size={14} /></>}</button>
        {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Keep browsing</button>}
      </form>
    </div>
  )
}
