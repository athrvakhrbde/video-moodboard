import { useEffect, useRef } from 'react'
import { loadYT } from './yt.js'

// Thin wrapper: creates a YT.Player, hands the instance to onReady, destroys it on unmount.
export default function YTPlayer({ videoId, start = 0, controls = true, onReady, onState }) {
  const host = useRef()
  const cb = useRef({ onReady, onState })
  cb.current = { onReady, onState }
  useEffect(() => {
    let player, dead = false
    loadYT().then((YT) => {
      if (dead) return
      const el = document.createElement('div')
      host.current.appendChild(el)
      player = new YT.Player(el, {
        width: '100%', height: '100%', ...(videoId ? { videoId } : {}),
        playerVars: { start: Math.floor(start), playsinline: 1, rel: 0, modestbranding: 1, controls: controls ? 1 : 0, disablekb: controls ? 0 : 1, fs: controls ? 1 : 0, iv_load_policy: 3 },
        events: {
          onReady: () => cb.current.onReady && cb.current.onReady(player),
          onStateChange: (e) => cb.current.onState && cb.current.onState(e.data, player),
        },
      })
    })
    return () => { dead = true; try { player && player.destroy() } catch {} }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId])
  return <div className="ytp" ref={host} />
}
