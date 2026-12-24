// Small stroke icon set (24px grid). One consistent weight instead of emoji.
const P = {
  image: <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="M4 18l5.5-5 3.5 3 3-2.5 4.5 4" /></>,
  grid: <><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></>,
  timeline: <><rect x="3.5" y="5" width="17" height="14" rx="2" /><path d="M8 5v14M16 5v14M3.5 12h4.5M16 12h4.5" /></>,
  canvas: <path d="M7 3v18M17 3v18M3 7h18M3 17h18" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  play: <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" />,
  pause: <><rect x="6.5" y="5" width="3.6" height="14" rx="1" fill="currentColor" stroke="none" /><rect x="13.9" y="5" width="3.6" height="14" rx="1" fill="currentColor" stroke="none" /></>,
  'skip-back': <><path d="M6.5 5v14" /><path d="M18.5 5.5v13l-9-6.5z" fill="currentColor" /></>,
  scissors: <><circle cx="6" cy="6.5" r="2.5" /><circle cx="6" cy="17.5" r="2.5" /><path d="M8 8.2L20 19M8 15.8L20 5" /></>,
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12.5h10L18 7M9 7V4.5h6V7" />,
  copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a1 1 0 0 1 1-1h9" /></>,
  undo: <path d="M9 14L4 9l5-5M4 9h9.5a6 6 0 0 1 0 12H10" />,
  redo: <path d="M15 14l5-5-5-5M20 9h-9.5a6 6 0 0 0 0 12H14" />,
  comment: <path d="M4 5.5h16v11H10l-4.5 3.5v-3.5H4z" />,
  download: <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />,
  search: <><circle cx="11" cy="11" r="6" /><path d="M16 16l4 4" /></>,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  'chevron-right': <path d="M9 6l6 6-6 6" />,
  'chevron-down': <path d="M6 9l6 6 6-6" />,
  more: <><circle cx="5.5" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="18.5" cy="12" r="1.4" fill="currentColor" stroke="none" /></>,
  cursor: <path d="M5.5 3.5l13 6.2-5.6 1.9-1.9 5.6z" />,
  hand: <path d="M8.5 13.5V6.8a1.5 1.5 0 0 1 3 0V11M11.5 11V5.3a1.5 1.5 0 0 1 3 0V11M14.5 11V6.8a1.5 1.5 0 0 1 3 0V14c0 4-2.5 6.5-6 6.5-2.6 0-4-1.2-5.4-3.5l-1.6-3a1.4 1.4 0 0 1 2.3-1.6l1.7 1.7" />,
  note: <path d="M5 4.5h14v10.5l-5 5H5zM14 20v-5h5" />,
  text: <path d="M5.5 7V5h13v2M12 5v14M9 19h6" />,
  layers: <path d="M12 3.5l9 4.8-9 4.8-9-4.8zM3 13l9 4.8 9-4.8" />,
  fit: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  'arrow-left': <path d="M19 12H5M11 6l-6 6 6 6" />,
  external: <path d="M14 4h6v6M20 4l-9 9M18 14v5.5H5V6h5.5" />,
  pencil: <path d="M4 20h4L19.5 8.5l-4-4L4 16z" />,
  film: <><rect x="4" y="4" width="16" height="16" rx="2.5" /><path d="M9 4v16M15 4v16M4 9h5M4 15h5M15 9h5M15 15h5" /></>,
  sparkle: <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM18.5 16l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />,
  lock: <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>,
  front: <><rect x="4" y="4" width="11" height="11" rx="1.5" /><rect x="9" y="9" width="11" height="11" rx="1.5" fill="currentColor" fillOpacity=".25" /></>,
  back: <><rect x="9" y="9" width="11" height="11" rx="1.5" /><rect x="4" y="4" width="11" height="11" rx="1.5" fill="currentColor" fillOpacity=".25" /></>,
}

export default function Icon({ name, size = 16, className, style }) {
  return (
    <svg className={'ico' + (className ? ' ' + className : '')} style={style} width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {P[name]}
    </svg>
  )
}

export function Logo({ size = 22 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#ededf0" />
      <path d="M9.5 7.5v9l7-4.5z" fill="#0c0c0e" />
    </svg>
  )
}
