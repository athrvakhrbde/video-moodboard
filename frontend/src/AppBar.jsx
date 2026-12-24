import Icon, { Logo } from './Icon.jsx'
import { authState } from './api'

const NAV = [['home', 'Home', 'grid'], ['timelines', 'Timelines', 'timeline'], ['canvases', 'Canvases', 'canvas'], ['patterns', 'Patterns', 'image']]

// One shell for every screen. `children` fills the right-hand side (search, breadcrumb, actions...).
export default function AppBar({ view, go, children }) {
  return (
    <header className="appbar">
      <button className="brand" onClick={() => go('home')} aria-label="Home"><Logo /><span>Moodboard</span></button>
      <nav className="appnav">
        {NAV.map(([k, label, icon]) => (
          <button key={k} className={view === k ? 'on' : ''} onClick={() => go(k)} aria-current={view === k ? 'page' : undefined}>
            <Icon name={icon} /><span>{label}</span>
          </button>
        ))}
      </nav>
      <div className="appbar-slot">{children}</div>
      {authState.required && !authState.authed && <button className="btn" onClick={() => window.dispatchEvent(new Event('sign-in'))} title="You are viewing. Sign in to make changes."><Icon name="lock" /><span className="lab">Sign in</span></button>}
      {authState.required && authState.authed && <button className="icon-btn" title="Sign out" aria-label="Sign out" onClick={() => window.dispatchEvent(new Event('sign-out'))}><Icon name="lock" /></button>}
    </header>
  )
}
