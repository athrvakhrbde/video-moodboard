// Loads the YouTube IFrame API once.
let p
export function loadYT() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT)
  if (!p) {
    p = new Promise((res) => {
      const prev = window.onYouTubeIframeAPIReady
      window.onYouTubeIframeAPIReady = () => { prev && prev(); res(window.YT) }
      const s = document.createElement('script')
      s.src = 'https://www.youtube.com/iframe_api'
      document.head.appendChild(s)
    })
  }
  return p
}
