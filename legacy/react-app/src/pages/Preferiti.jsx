import { useEffect, useState } from 'react'
import { supabase } from '../services/supabaseClient'
import {
  listFavorites,
  addStopFavorite,
  removeFavorite,
  stopDepartures,
  secondsToClock,
  minutesFromNow,
} from '../services/api'

export default function Preferiti({ onSelectStop }) {
  const [session, setSession] = useState(null)
  const [favorites, setFavorites] = useState([])
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [mode, setMode] = useState('signin')
  const [authError, setAuthError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [depCache, setDepCache] = useState({})

  const refresh = async () => {
    try {
      setFavorites(await listFavorites())
    } catch {
      setFavorites([])
    }
  }

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    return supabase.auth.onAuthStateChange((_e, s) => setSession(s)).subscription
  }, [])

  useEffect(() => {
    if (session) refresh()
  }, [session])

  const authenticate = async (e) => {
    e.preventDefault()
    setBusy(true)
    setAuthError(null)
    const { error } =
      mode === 'signin'
        ? await supabase.auth.signInWithPassword({ email, password })
        : await supabase.auth.signUp({ email, password })
    if (error) setAuthError(error.message)
    setBusy(false)
  }

  const signOut = async () => {
    await supabase.auth.signOut()
    setFavorites([])
  }

  const favoriteToStop = (f) => ({
    id: f.target_id,
    gtfs_stop_id: f.payload?.gtfs_stop_id,
    name: f.label,
    external: !!f.payload?.external,
    operator_name: f.payload?.external ? 'CTM Cagliari' : '',
  })

  const loadDeps = async (f) => {
    const cacheKey = f.id
    if (depCache[cacheKey]) return
    try {
      const today = new Date().toISOString().slice(0, 10)
      const nowSec = new Date().getHours() * 3600 + new Date().getMinutes() * 60
      const rows = await stopDepartures(favoriteToStop(f), today, nowSec, 3)
      setDepCache((prev) => ({ ...prev, [cacheKey]: rows || [] }))
    } catch {
      setDepCache((prev) => ({ ...prev, [cacheKey]: [] }))
    }
  }

  if (!session) {
    return (
      <section className="page page-narrow">
        <h1>Preferiti</h1>
        <p className="page-subtitle">
          Accedi con un account per salvare fermate e ritrovarle subito. Ogni utente vede solo i
          propri preferiti.
        </p>
        <form className="card auth-form" onSubmit={authenticate}>
          <h2>{mode === 'signin' ? 'Accedi' : 'Crea account'}</h2>
          <label className="field-label" htmlFor="auth-email">Email</label>
          <input
            id="auth-email"
            type="email"
            className="input"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          <label className="field-label" htmlFor="auth-password">Password</label>
          <input
            id="auth-password"
            type="password"
            className="input"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={6}
            required
          />
          {authError && <p className="hint hint-error">{authError}</p>}
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Attendere…' : mode === 'signin' ? 'Accedi' : 'Registrati'}
          </button>
          <button
            type="button"
            className="btn btn-link"
            onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}
          >
            {mode === 'signin'
              ? 'Non hai un account? Registrati'
              : 'Hai già un account? Accedi'}
          </button>
        </form>
      </section>
    )
  }

  return (
    <section className="page">
      <div className="card-head">
        <h1>Preferiti</h1>
        <button className="btn btn-secondary" onClick={signOut}>Esci</button>
      </div>
      <p className="page-subtitle">
        Le tue fermate con le prossime partenze. Aggiungile dalla sezione Partenze.
      </p>

      {favorites.length === 0 ? (
        <p className="hint">
          Nessun preferito. Apri <strong>Partenze</strong>, cerca una fermata e premi
          «☆ Aggiungi ai preferiti».
        </p>
      ) : (
        <ul className="fav-list">
          {favorites.map((f) => (
            <li key={f.id} className="card fav-item">
              <div className="fav-head">
                <button className="fav-name" onClick={() => onSelectStop(favoriteToStop(f))}>
                  {f.label}
                </button>
                <button className="btn btn-danger" onClick={async () => { await removeFavorite(f.id); refresh() }}>
                  Rimuovi
                </button>
              </div>
              <div className="fav-deps">
                <button className="btn btn-link" onClick={() => loadDeps(f)}>
                  Prossime partenze
                </button>
                {(depCache[f.id] || []).length > 0 && (
                  <ul className="mini-deps">
                    {depCache[f.id].map((d, i) => (
                      <li key={i}>
                        {secondsToClock(d.departure_seconds)} · {d.route_short_name} → {d.headsign}
                        <span className="countdown">{minutesFromNow(d.departure_seconds)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** Pulsante riusabile per aggiungere la fermata corrente ai preferiti. */
export function AddFavoriteButton({ stop, onAdded }) {
  const [state, setState] = useState('idle')
  if (!stop) return null
  return (
    <button
      className="btn btn-secondary"
      onClick={async () => {
        setState('busy')
        try {
          await addStopFavorite(stop)
          setState('done')
          onAdded?.()
        } catch (e) {
          setState(e?.message?.includes('duplicate') ? 'done' : 'error')
        }
      }}
    >
      {state === 'done' ? '★ Nei preferiti' : state === 'busy' ? '…' : state === 'error' ? 'Errore (serve accesso)' : '☆ Aggiungi ai preferiti'}
    </button>
  )
}
