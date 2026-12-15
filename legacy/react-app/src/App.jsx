import { useEffect, useState } from 'react'
import Panoramica from './pages/Panoramica.jsx'
import CercaPercorso from './pages/CercaPercorso.jsx'
import Partenze from './pages/Partenze.jsx'
import Mappa from './pages/Mappa.jsx'
import Preferiti from './pages/Preferiti.jsx'
import { supabase } from './services/supabaseClient'

const PAGES = [
  { id: 'cerca', label: 'Calcola percorso', short: 'Percorso', icon: '🧭', component: CercaPercorso },
  { id: 'partenze', label: 'Partenze', short: 'Partenze', icon: '🕒', component: Partenze },
  { id: 'mappa', label: 'Mappa', short: 'Mappa', icon: '🗺️', component: Mappa },
  { id: 'panoramica', label: 'Panoramica', short: 'Home', icon: '🏠', component: Panoramica },
  { id: 'preferiti', label: 'Preferiti', short: 'Preferiti', icon: '⭐', component: Preferiti },
]

const DEFAULT_PAGE = 'cerca'

function useClock() {
  const [now, setNow] = useState(new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30000)
    return () => clearInterval(t)
  }, [])
  const giorni = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab']
  const mesi = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic']
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  return `${giorni[now.getDay()]} ${now.getDate()} ${mesi[now.getMonth()]} · ${hh}:${mm}`
}

export default function App() {
  const [page, setPage] = useState(() => window.location.hash.slice(1) || DEFAULT_PAGE)
  const [session, setSession] = useState(null)
  const clock = useClock()

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data: sub } = supabase.auth.onAuthStateChange((_event, newSession) =>
      setSession(newSession)
    )
    return () => sub.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    window.location.hash = page
  }, [page])

  const [selectedStop, setSelectedStop] = useState(null)
  const ActivePage = PAGES.find((p) => p.id === page)?.component || CercaPercorso
  const activeLabel = PAGES.find((p) => p.id === page)?.label || 'Calcola percorso'

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-header-inner">
          <button className="brand" onClick={() => setPage('panoramica')} aria-label="Home Trasportu e sardigna">
            <span className="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18">
                <path d="M2 2h20v20H2z" fill="none" />
                <path d="M3.5 3.5h7v17h-7zM13.5 3.5h7v17h-7z" fill="currentColor" />
              </svg>
            </span>
            <span className="brand-name">
              Trasportu <em>e sardigna</em>
            </span>
          </button>
          <nav className="main-nav" aria-label="Sezioni">
            {PAGES.map((p) => (
              <button
                key={p.id}
                className={`nav-item ${page === p.id ? 'active' : ''}`}
                onClick={() => setPage(p.id)}
              >
                {p.label}
              </button>
            ))}
          </nav>
          <span className="clock-chip" aria-label="data e ora">{clock}</span>
        </div>
        <div className="crumb-row" aria-hidden="true">
          <span className="crumb">
            Trasportu e sardigna <span className="crumb-sep">›</span> <strong>{activeLabel}</strong>
          </span>
        </div>
      </header>

      <main className="app-main">
        <ActivePage
          session={session}
          selectedStop={selectedStop}
          onSelectStop={(stop) => {
            setSelectedStop(stop)
            setPage('partenze')
          }}
          onNavigate={setPage}
        />
      </main>

      <nav className="bottom-nav" aria-label="Navigazione">
        {PAGES.map((p) => (
          <button
            key={p.id}
            className={`bottom-nav-item ${page === p.id ? 'active' : ''}`}
            onClick={() => setPage(p.id)}
          >
            <span className="bottom-nav-icon" aria-hidden="true">{p.icon}</span>
            <span className="bottom-nav-label">{p.short}</span>
          </button>
        ))}
      </nav>

      <footer className="app-footer">
        <p>
          <strong>Trasportu e sardigna</strong> · <a href="https://trasportuesardigna.it" target="_blank" rel="noreferrer">trasportuesardigna.it</a>
        </p>
        <p>
          Dati: <a href="https://www.sardegnamobilita.it/open-data" target="_blank" rel="noreferrer">Sardegna Mobilità</a>{' '}
          e operatori (GTFS). Cartografia: OpenStreetMap.
        </p>
        <p className="footer-note">
          Orari <strong>programmati</strong> dai dataset GTFS. Nessun dato in tempo reale
          è disponibile per gli operatori coperti: posizioni e ritardi non vengono mostrati.
        </p>
      </footer>
    </div>
  )
}
