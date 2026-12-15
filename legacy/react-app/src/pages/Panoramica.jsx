import { useEffect, useState } from 'react'
import { MapContainer, TileLayer, Marker, Popup, Circle } from 'react-leaflet'
import L from 'leaflet'
import { nearbyStops, overviewStats, feedStatus, serviceAlerts } from '../services/api'

const CAGLIARI = [39.2238, 9.1217]
const stopIcon = L.divIcon({ className: 'stop-div-icon', html: '●', iconSize: [14, 14] })

const TILES = [
  { id: 'cerca', icon: '🧭', label: 'Calcola percorso', sub: 'Autobus e treni' },
  { id: 'partenze', icon: '🕒', label: 'Partenze', sub: 'Per fermata' },
  { id: 'mappa', icon: '🗺️', label: 'Mappa', sub: 'Fermate e linee' },
  { id: 'preferiti', icon: '⭐', label: 'Preferiti', sub: 'Le tue fermate' },
]

export default function Panoramica({ onSelectStop, onNavigate }) {
  const [stats, setStats] = useState(null)
  const [feeds, setFeeds] = useState([])
  const [alerts, setAlerts] = useState([])
  const [nearby, setNearby] = useState([])
  const [userPos, setUserPos] = useState(null)
  const [geoError, setGeoError] = useState(null)

  useEffect(() => {
    overviewStats().then(setStats).catch(() => setStats(null))
    feedStatus().then(setFeeds).catch(() => setFeeds([]))
    serviceAlerts().then(setAlerts).catch(() => setAlerts([]))
  }, [])

  const locate = () => {
    if (!navigator.geolocation) {
      setGeoError('Geolocalizzazione non disponibile su questo dispositivo.')
      return
    }
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords
        setUserPos([latitude, longitude])
        setGeoError(null)
        try {
          setNearby(await nearbyStops(latitude, longitude, 800, 20))
        } catch {
          setNearby([])
        }
      },
      () => setGeoError('Permesso di localizzazione negato.')
    )
  }

  return (
    <section className="page">
      <div className="hero">
        <p className="hero-kicker">Trasporto pubblico in Sardegna</p>
        <h1>
          Dove vuoi andare<br />in Sardegna?
        </h1>
        <p>
          Orari programmati di treni e autobus da dataset GTFS ufficiali:
          calcola il percorso, consulta le partenze, trova le fermate vicine.
        </p>
        <div className="hero-actions">
          <button className="btn-big" onClick={() => onNavigate('cerca')}>
            🧭 Calcola percorso
          </button>
          <button className="btn btn-secondary" onClick={() => onNavigate('partenze')}>
            Prossime partenze
          </button>
        </div>
      </div>

      <div className="quick-tiles">
        {TILES.map((t) => (
          <button key={t.id} className="quick-tile" onClick={() => onNavigate(t.id)}>
            <span className="qt-icon" aria-hidden="true">{t.icon}</span>
            <span>
              <span className="qt-label">{t.label}</span>
              <span className="qt-sub">{t.sub}</span>
            </span>
          </button>
        ))}
      </div>

      <div className="stats-row">
        <Stat label="Fermate" value={stats?.stops ?? '—'} />
        <Stat label="Linee" value={stats?.routes ?? '—'} />
        <Stat label="Corse" value={stats?.trips ?? '—'} />
        <Stat label="Operatori" value={stats?.operators ?? '—'} />
      </div>

      <div className="panoramica-grid">
        <div className="card">
          <div className="card-head">
            <h2>Fermate vicine</h2>
            <button className="btn btn-secondary" onClick={locate}>
              📍 Mia posizione
            </button>
          </div>
          {geoError && <p className="hint hint-error">{geoError}</p>}
          {!userPos && !geoError && (
            <p className="hint">
              Autorizza la localizzazione per vedere le fermate entro 800 metri.
            </p>
          )}
          {userPos && (
            <MapContainer center={userPos} zoom={15} className="mini-map" scrollWheelZoom={false}>
              <TileLayer
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                attribution="&copy; OpenStreetMap"
              />
              {userPos && <Circle center={userPos} radius={800} />}
              {nearby.map((s) => (
                <Marker key={s.id} position={[s.latitude, s.longitude]} icon={stopIcon}>
                  <Popup>
                    <strong>{s.name}</strong>
                    <br />
                    {s.operator_name} · {Math.round(s.distance_meters)} m
                    <br />
                    <button className="btn btn-link" onClick={() => onSelectStop(s)}>
                      Vedi partenze →
                    </button>
                  </Popup>
                </Marker>
              ))}
            </MapContainer>
          )}
          <ul className="nearby-list">
            {nearby.map((s) => (
              <li key={s.id}>
                <button className="nearby-item" onClick={() => onSelectStop(s)}>
                  <span className="result-name">{s.name}</span>
                  <span className="nearby-meta">{Math.round(s.distance_meters)} m</span>
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <div className="card">
            <h2>Avvisi di servizio</h2>
            {alerts.length === 0 ? (
              <p className="hint">
                Nessun avviso disponibile: gli avvisi compaiono solo se un operatore
                fornisce un feed ufficiale, non vengono mai generati automaticamente.
              </p>
            ) : (
              <ul className="alert-list">
                {alerts.map((a) => (
                  <li key={a.id} className="alert-item">
                    <strong>{a.header_text}</strong>
                    {a.description_text && <p>{a.description_text}</p>}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="card mt">
            <h2>Stato dei dati</h2>
            <table className="feed-table">
              <thead>
                <tr>
                  <th>Operatore</th>
                  <th>Stato</th>
                  <th>Validità</th>
                </tr>
              </thead>
              <tbody>
                {feeds.map((f) => (
                  <tr key={f.id}>
                    <td>{f.operator?.name}</td>
                    <td>
                      <span className={`feed-status feed-${f.status}`}>{f.status}</span>
                    </td>
                    <td>
                      {f.valid_from ? `${f.valid_from} → ${f.valid_until ?? '—'}` : '—'}
                    </td>
                  </tr>
                ))}
                {feeds.length === 0 && (
                  <tr>
                    <td colSpan={3}>Nessun feed registrato.</td>
                  </tr>
                )}
              </tbody>
            </table>
            <p className="hint" style={{ marginTop: '0.6rem' }}>
              Orari sempre <strong>programmati</strong>: nessun dato live disponibile
              per gli operatori coperti.
            </p>
          </div>
        </div>
      </div>
    </section>
  )
}

function Stat({ label, value }) {
  return (
    <div className="stat">
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
    </div>
  )
}
