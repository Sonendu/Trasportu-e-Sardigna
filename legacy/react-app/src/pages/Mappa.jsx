import { useEffect, useRef, useState } from 'react'
import { MapContainer, TileLayer, Marker, Popup, useMapEvents } from 'react-leaflet'
import L from 'leaflet'
import { stopsInBBox, secondsToClock, stopDepartures } from '../services/api'

const SARDEGNA = [40.1, 9.0]

const stopIcon = L.divIcon({ className: 'stop-div-icon', html: '●', iconSize: [14, 14] })

/** Aggiorna i marker quando la vista della mappa cambia. */
function ViewportLoader({ onMoveEnd, debounce = 400 }) {
  const timer = useRef(null)
  useMapEvents({
    moveend: () => {
      clearTimeout(timer.current)
      timer.current = setTimeout(() => onMoveEnd(), debounce)
    },
  })
  return null
}

export default function Mappa({ onSelectStop }) {
  const [stops, setStops] = useState([])
  const [loading, setLoading] = useState(false)
  const [popupDepartures, setPopupDepartures] = useState({})

  const loadStops = async (map) => {
    const b = map.getBounds()
    setLoading(true)
    try {
      const rows = await stopsInBBox(
        b.getSouth(),
        b.getWest(),
        b.getNorth(),
        b.getEast(),
        500
      )
      setStops(rows)
    } catch {
      setStops([])
    } finally {
      setLoading(false)
    }
  }

  // riferimento alla mappa per il caricamento iniziale
  const [mapRef, setMapRef] = useState(null)
  useEffect(() => {
    if (mapRef) loadStops(mapRef)
  }, [mapRef])

  const loadPopupDepartures = async (stopId) => {
    if (popupDepartures[stopId]) return
    try {
      const today = new Date().toISOString().slice(0, 10)
      const rows = await stopDepartures(stopId, today, null, 5)
      setPopupDepartures((prev) => ({ ...prev, [stopId]: rows || [] }))
    } catch {
      setPopupDepartures((prev) => ({ ...prev, [stopId]: [] }))
    }
  }

  return (
    <section className="page page-full">
      <h1>Mappa</h1>
      <p className="page-subtitle">
        Fermate nell'area visibile. La posizione dei mezzi in tempo reale non è disponibile:
        nessun operatore coperto fornisce un feed veicolare accessibile.
      </p>
      <div className="map-wrap card">
        <MapContainer center={SARDEGNA} zoom={8} className="full-map" ref={setMapRef}>
          <TileLayer
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            attribution="&copy; OpenStreetMap"
          />
          <ViewportLoader onMoveEnd={() => mapRef && loadStops(mapRef)} />
          {stops.map((s) => (
            <Marker
              key={s.id}
              position={[s.latitude, s.longitude]}
              icon={stopIcon}
              eventHandlers={{ popupopen: () => loadPopupDepartures(s.id) }}
            >
              <Popup>
                <strong>{s.name}</strong>
                <br />
                <span className="hint">{s.operator_code}</span>
                <div className="popup-departures">
                  {(popupDepartures[s.id] || []).length === 0 ? (
                    <span className="hint">nessuna partenza imminente oggi</span>
                  ) : (
                    (popupDepartures[s.id] || []).map((d, i) => (
                      <div key={i} className="popup-dep-row">
                        <span>{secondsToClock(d.departure_seconds)}</span>
                        <span className="popup-dep-route">{d.route_short_name}</span>
                        <span>{d.headsign}</span>
                      </div>
                    ))
                  )}
                </div>
                <button className="btn btn-link" onClick={() => onSelectStop(s)}>
                  Vedi tutte le partenze →
                </button>
              </Popup>
            </Marker>
          ))}
        </MapContainer>
        {loading && <div className="map-loading">caricamento fermate…</div>}
        {!loading && stops.length >= 500 && (
          <div className="map-hint">Fermate limitate a 500: restringi l'area per vederne altre.</div>
        )}
      </div>
    </section>
  )
}
