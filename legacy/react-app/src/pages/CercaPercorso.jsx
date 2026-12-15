import { useState } from 'react'
import {
  searchItineraries,
  secondsToClock,
  secondsToDuration,
  ROUTE_TYPE_LABELS,
} from '../services/api'
import StopSearch from '../components/StopSearch'

function fmtWalk(m) {
  return m >= 1000 ? `${(m / 1000).toFixed(1).replace('.', ',')} km` : `${m} m`
}

export default function CercaPercorso() {
  const [origin, setOrigin] = useState(null)
  const [destination, setDestination] = useState(null)
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [time, setTime] = useState(() => {
    const now = new Date()
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
  })
  const [results, setResults] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  const submit = async (e) => {
    e.preventDefault()
    setError(null)
    if (origin?.external || destination?.external) {
      setError(
        'Il calcolo del percorso con le fermate CTM Cagliari non è ancora supportato: per ora usa fermate di treni o autobus extraurbani, oppure consulta le partenze della fermata CTM.'
      )
      setResults(null)
      return
    }
    if (!origin || !destination) return
    setLoading(true)
    const [h, m] = time.split(':').map(Number)
    const departAfter = h * 3600 + m * 60
    try {
      const data = await searchItineraries(origin.id, destination.id, date, departAfter)
      setResults(data)
    } catch (err) {
      setError(err.message)
      setResults(null)
    } finally {
      setLoading(false)
    }
  }

  const itineraries = results?.itineraries || []

  return (
    <section className="page">
      <h1>Calcola percorso</h1>
      <p className="page-subtitle">
        Itinerari tra due fermate con autobus e treni: corse dirette e coincidenze con un cambio.
      </p>

      <form className="card search-form" onSubmit={submit}>
        <div className="form-grid">
          <div className="form-field">
            <span className="field-label">Da</span>
            <StopSearch placeholder="Fermata di partenza…" onSelect={setOrigin} />
            {origin && (
              <span className="hint selected-stop">
                ✓ {origin.name} <em>({origin.operator_name})</em>
              </span>
            )}
          </div>
          <div className="form-field">
            <span className="field-label">A</span>
            <StopSearch placeholder="Fermata di arrivo…" onSelect={setDestination} />
            {destination && (
              <span className="hint selected-stop">
                ✓ {destination.name} <em>({destination.operator_name})</em>
              </span>
            )}
          </div>
          <div className="form-field">
            <label className="field-label" htmlFor="route-date">Data</label>
            <input
              id="route-date"
              type="date"
              className="input"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
          <div className="form-field">
            <label className="field-label" htmlFor="route-time">Dopo le</label>
            <input
              id="route-time"
              type="time"
              className="input"
              value={time}
              onChange={(e) => setTime(e.target.value)}
            />
          </div>
        </div>
        <button className="btn-big" type="submit" disabled={!origin || !destination || loading}>
          {loading ? 'Ricerca…' : '🧭 Calcola percorso'}
        </button>
      </form>

      <div className="disclaimer">
        <strong>Limiti della versione attuale:</strong> corse dirette e coincidenze con al massimo
        un cambio, senza percorsi a piedi, per gli operatori importati nel database. Le fermate CTM
        Cagliari sono consultabili dalle partenze. Non è un pianificatore completo equivalente a
        quello regionale: per i trasferimenti a piedi e più cambi serve un motore dedicato
        (ad es. OpenTripPlanner).
      </div>

      {error && <p className="hint hint-error">{error}</p>}

      {results && (
        <div className="results-area">
          {itineraries.length === 0 ? (
            <p className="hint">
              Nessun itinerario trovato tra le fermate selezionate. Prova con fermate più vicine al
              percorso o con altri orari: le coincidenze CTM non sono ancora calcolate.
            </p>
          ) : (
            <ul className="itinerary-list">
              {itineraries.map((it, i) => (
                <li key={i} className="card itinerary-item">
                  <div className="itinerary-head">
                    <span className="itinerary-time">
                      {secondsToClock(it.depart_seconds)} → {secondsToClock(it.arrive_seconds)}
                    </span>
                    <span className="itinerary-duration">{secondsToDuration(it.duration_seconds)}</span>
                    <span className="badge">
                      {it.type === 'direct' ? 'diretto' : '1 cambio'}
                    </span>
                  </div>
                  {(it.origin_walk_meters > 0 || it.dest_walk_meters > 0) && (
                    <p className="walk-hint">
                      {it.origin_walk_meters > 0 && (
                        <>🚶 {fmtWalk(it.origin_walk_meters)} alla fermata di partenza </>
                      )}
                      {it.dest_walk_meters > 0 && (
                        <>· 🚶 {fmtWalk(it.dest_walk_meters)} dall'ultima fermata alla destinazione</>
                      )}
                    </p>
                  )}
                  <ol className="leg-list">
                    {it.legs.map((leg, j) => (
                      <li key={j} className="leg">
                        <div className="leg-route">
                          <span className="leg-operator">{leg.operator_code}</span>
                          <strong>{leg.route_short_name || leg.route_long_name}</strong>
                          <span className="leg-type">{ROUTE_TYPE_LABELS[leg.route_type] || ''}</span>
                        </div>
                        <div className="leg-detail">
                          <span>{secondsToClock(leg.from_seconds)} · {leg.from_stop_name}</span>
                          <span>↓ {leg.headsign}</span>
                          <span>{secondsToClock(leg.to_seconds)} · {leg.to_stop_name}</span>
                        </div>
                      </li>
                    ))}
                  </ol>
                  {it.type === 'one_transfer' && (
                    <p className="hint">
                      Cambio a <strong>{it.transfer_stop_name}</strong>, attesa{' '}
                      {secondsToDuration(it.transfer_wait_seconds)}.
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}
