import { useEffect, useState } from 'react'
import {
  stopDepartures,
  tripStopTimes,
  secondsToClock,
  minutesFromNow,
  ROUTE_TYPE_LABELS,
} from '../services/api'
import { DataSourceBadge, RouteBadge } from '../components/Badges'
import StopSearch from '../components/StopSearch'
import { AddFavoriteButton } from './Preferiti.jsx'

export default function Partenze({ selectedStop }) {
  const [stop, setStop] = useState(selectedStop || null)
  const [departures, setDepartures] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [filter, setFilter] = useState('all')
  const [expandedTrip, setExpandedTrip] = useState(null)
  const [tripStops, setTripStops] = useState([])
  const [tripLoading, setTripLoading] = useState(false)

  useEffect(() => {
    if (selectedStop) {
      setStop(selectedStop)
      setExpandedTrip(null)
    }
  }, [selectedStop])

  useEffect(() => {
    if (!stop) return
    setLoading(true)
    setError(null)
    setExpandedTrip(null)
    const isToday = date === new Date().toISOString().slice(0, 10)
    const nowSec = new Date().getHours() * 3600 + new Date().getMinutes() * 60
    stopDepartures(stop, date, isToday ? nowSec : 0, 30)
      .then(setDepartures)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false))
  }, [stop, date])

  const toggleTrip = async (dep) => {
    const key = `${dep.gtfs_trip_id}-${dep.departure_seconds}`
    if (expandedTrip === key) {
      setExpandedTrip(null)
      return
    }
    setExpandedTrip(key)
    setTripLoading(true)
    setTripStops([])
    try {
      const stops = await tripStopTimes(dep)
      setTripStops(stops)
    } catch {
      setTripStops([])
    } finally {
      setTripLoading(false)
    }
  }

  const filtered = departures.filter((d) => {
    if (filter === 'bus') return d.route_type === 3
    if (filter === 'train') return d.route_type === 2
    return true
  })

  const isToday = date === new Date().toISOString().slice(0, 10)

  return (
    <section className="page">
      <h1>Partenze</h1>
      <p className="page-subtitle">
        Prossime partenze da una fermata, con «tra quanto passa» e percorso della corsa.
      </p>

      {!stop && (
        <div className="card">
          <label className="field-label" htmlFor="stop-search">Cerca fermata</label>
          <StopSearch autoFocus placeholder="Paese, via o fermata… (es. Yenne, Sassari, Carbonia)" onSelect={setStop} />
          <p className="hint" style={{ marginTop: '0.6rem' }}>
            Puoi cercare per paese, via o nome della fermata. Copertura: Trenitalia, ARST Cagliari,
            CTM Cagliari, ATP Sassari, ASPO Olbia, ATP Nuoro e linee contributate.
          </p>
        </div>
      )}

      {stop && (
        <div className="card">
          <div className="card-head">
            <div>
              <h2>{stop.name}</h2>
              <p className="hint">{stop.operator_name}</p>
            </div>
            <div className="head-actions">
              <AddFavoriteButton stop={stop} />
              <button className="btn btn-secondary" onClick={() => setStop(null)}>
                Cambia fermata
              </button>
            </div>
          </div>

          <div className="filters-row">
            <div>
              <label className="field-label" htmlFor="dep-date">Data</label>
              <input
                id="dep-date"
                type="date"
                className="input"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
            <div>
              <span className="field-label">Mezzo</span>
              <div className="segmented" role="group" aria-label="Filtra mezzo">
                {[
                  { id: 'all', label: 'Tutti' },
                  { id: 'bus', label: 'Autobus' },
                  { id: 'train', label: 'Treno' },
                ].map((f) => (
                  <button
                    key={f.id}
                    className={filter === f.id ? 'active' : ''}
                    onClick={() => setFilter(f.id)}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {loading && <p className="hint">Caricamento partenze…</p>}
          {error && <p className="hint hint-error">Errore: {error}</p>}
          {!loading && !error && filtered.length === 0 && (
            <p className="hint">
              Nessuna partenza per la data scelta con il filtro attivo. Prova un altro giorno o
              un'altra fermata vicina.
            </p>
          )}

          <ul className="departure-list">
            {filtered.map((d, i) => {
              const key = `${d.gtfs_trip_id}-${d.departure_seconds}`
              const countdown = isToday ? minutesFromNow(d.departure_seconds) : null
              return (
                <li key={key} className="departure-row">
                  <button className="departure-item" onClick={() => toggleTrip(d)}>
                    <span className="departure-time">
                      {secondsToClock(d.departure_seconds)}
                      {d.is_after_midnight && (
                        <span className="after-midnight" title="orario oltre la mezzanotte del giorno di servizio">+1</span>
                      )}
                    </span>
                    <RouteBadge shortName={d.route_short_name} routeType={d.route_type} color={d.route_color} />
                    <span className="departure-headsign">
                      {d.headsign || d.route_long_name || '—'}
                      {countdown && <span className="countdown">{countdown}</span>}
                    </span>
                    <span className="departure-meta">
                      {ROUTE_TYPE_LABELS[d.route_type] || 'Mezzo'} · {d.operator_name}
                    </span>
                    <DataSourceBadge mode="scheduled" />
                    <span className="expand-hint">{expandedTrip === key ? '▲' : '▼'}</span>
                  </button>
                  {expandedTrip === key && (
                    <div className="trip-detail">
                      {tripLoading && <p className="hint">Caricamento percorso…</p>}
                      {!tripLoading && tripStops.length === 0 && (
                        <p className="hint">Percorso non disponibile per questa corsa.</p>
                      )}
                      {!tripLoading && tripStops.length > 0 && (
                        <ol className="trip-stops">
                          {tripStops.map((s, j) => (
                            <li key={j} className={s.stop_name === stop.name ? 'current-stop' : ''}>
                              <span className="ts-time">{secondsToClock(s.departure_seconds)}</span>
                              <span className="ts-name">{s.stop_name}</span>
                            </li>
                          ))}
                        </ol>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </section>
  )
}
