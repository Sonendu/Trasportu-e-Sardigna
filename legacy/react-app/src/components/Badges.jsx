/** Badge "programmato" o "live" con istante dell'ultimo aggiornamento. */
export function DataSourceBadge({ mode = 'scheduled', updatedAt = null }) {
  if (mode === 'live') {
    return (
      <span className="badge badge-live" title={`ultimo aggiornamento ${updatedAt ?? '—'}`}>
        live
      </span>
    )
  }
  return <span className="badge badge-scheduled">programmato</span>
}

/** Badge linea con colore opzionale del feed GTFS. */
export function RouteBadge({ shortName, routeType, color }) {
  return (
    <span
      className="route-badge"
      style={color ? { backgroundColor: `#${color}`, color: pickText(color) } : undefined}
    >
      {shortName || '—'}
    </span>
  )
}

function pickText(hex) {
  try {
    const r = parseInt(hex.slice(0, 2), 16)
    const g = parseInt(hex.slice(2, 4), 16)
    const b = parseInt(hex.slice(4, 6), 16)
    return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#1b1b1b' : '#fff'
  } catch {
    return '#fff'
  }
}
