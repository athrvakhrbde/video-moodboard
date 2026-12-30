export const authState = { required: false, authed: true }
const j = async (r) => {
  if (r.status === 401) window.dispatchEvent(new Event('auth-required'))
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
  return r.json()
}
const send = (method, url, body) =>
  fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(j)

export const api = {
  authStatus: () => fetch('/api/auth/status').then((r) => r.json()),
  login: (password) => send('POST', '/api/auth/login', { password }),
  logout: () => send('POST', '/api/auth/logout'),
  patterns: () => fetch('/api/patterns').then(j),
  addPattern: (file, name, group, top) => fetch(`/api/patterns?${new URLSearchParams({ name, group, top })}`, { method: 'POST', headers: { 'content-type': file.type || 'application/octet-stream' }, body: file }).then(j),
  renamePattern: (id, name) => send('PATCH', `/api/patterns/${id}`, { name }),
  deletePattern: (id) => send('DELETE', `/api/patterns/${id}`),
  addVideo: (url) => send('POST', '/api/videos', { url }),
  videoJobs: () => fetch('/api/videos/jobs').then(j),
  facets: () => fetch('/api/facets').then(j),
  shots: (p = {}) => {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== '' && v !== null) qs.set(k, v)
    return fetch('/api/shots?' + qs).then(j)
  },
  similar: (id) => fetch(`/api/shots/${id}/similar`).then(j),
  canvases: () => fetch('/api/canvases').then(j),
  createCanvas: (name) => send('POST', '/api/canvases', { name }),
  renameCanvas: (id, name) => send('PATCH', `/api/canvases/${id}`, { name }),
  duplicateCanvas: (id) => send('POST', `/api/canvases/${id}/duplicate`),
  deleteCanvas: (id) => send('DELETE', `/api/canvases/${id}`),
  canvasComments: (id) => fetch(`/api/canvases/${id}/comments`).then(j),
  addCanvasComment: (id, body) => send('POST', `/api/canvases/${id}/comments`, body),
  patchCanvasComment: (id, kid, body) => send('PATCH', `/api/canvases/${id}/comments/${kid}`, body),
  deleteCanvasComment: (id, kid) => send('DELETE', `/api/canvases/${id}/comments/${kid}`),
  saveCanvas: (id, items) => send('PUT', `/api/canvases/${id}/items`, { items }),
  addToCanvas: (id, body) => send('POST', `/api/canvases/${id}/items`, body),
  timelines: () => fetch('/api/timelines').then(j),
  createTimeline: (name) => send('POST', '/api/timelines', { name }),
  renameTimeline: (id, name) => send('PATCH', `/api/timelines/${id}`, { name }),
  duplicateTimeline: (id) => send('POST', `/api/timelines/${id}/duplicate`),
  deleteTimeline: (id) => send('DELETE', `/api/timelines/${id}`),
  addClip: (id, body) => send('POST', `/api/timelines/${id}/clips`, body),
  editClip: (id, cid, body) => send('PATCH', `/api/timelines/${id}/clips/${cid}`, body),
  deleteClip: (id, cid) => send('DELETE', `/api/timelines/${id}/clips/${cid}`),
  reorder: (id, clip_ids) => send('PUT', `/api/timelines/${id}/order`, { clip_ids }),
  saveClips: (id, clips) => send('PUT', `/api/timelines/${id}/clips`, { clips }),
  exportTimeline: (id, height) => send('POST', `/api/timelines/${id}/export`, { height }),
  exportStatus: (jid) => fetch(`/api/exports/${jid}`).then(j),
  comments: (id) => fetch(`/api/timelines/${id}/comments`).then(j),
  addComment: (id, body) => send('POST', `/api/timelines/${id}/comments`, body),
  patchComment: (id, cid, body) => send('PATCH', `/api/timelines/${id}/comments/${cid}`, body),
  deleteComment: (id, cid) => send('DELETE', `/api/timelines/${id}/comments/${cid}`),
}
