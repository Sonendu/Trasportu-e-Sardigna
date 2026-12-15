import { useEffect, useRef, useState } from 'react'
import { searchStops } from '../services/api'
import COMUNI from '../data/comuni.json'

const comuniLower = COMUNI.map((c) => c.toLowerCase())

function matchComuni(term, limit = 4) {
  const t = term.toLowerCase()
  const starts = []
  const contains = []
  for (let i = 0; i < COMUNI.length; i++) {
    const name = comuniLower[i]
    if (name.startsWith(t)) starts.push(COMUNI[i])
    else if (name.includes(t)) contains.push(COMUNI[i])
    if (starts.length >= limit) break
  }
  return [...starts, ...contains].slice(0, limit)
}

/**
 * Campo di ricerca stile Maps: mentre scrivi suggerisce comuni, vie e
 * fermate (database + CTM in streaming). Selezionando un comune viene
 * mostrato l'elenco delle sue fermate tra cui scegliere.
 */
export default function StopSearch({ placeholder = 'Paese, via o fermata…', onSelect, autoFocus = false }) {
  const [term, setTerm] = useState('')
  const [results, setResults] = useState([])
  const [comuni, setComuni] = useState([])
  const [town, setTown] = useState(null) // comune selezionato
  const [townStops, setTownStops] = useState([])
  const [townLoading, setTownLoading] = useState(false)
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const timer = useRef(null)
  const box = useRef(null)

  useEffect(() => {
    const onClick = (e) => {
      if (box.current && !box.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onClick)
    return () => {
      document.removeEventListener('mousedown', onClick)
      clearTimeout(timer.current)
    }
  }, [])

  const onChange = (value) => {
    setTerm(value)
    setTown(null)
    setTownStops([])
    clearTimeout(timer.current)
    if (value.trim().length < 2) {
      setResults([])
      setComuni([])
      setOpen(false)
      return
    }
    setComuni(matchComuni(value.trim()))
    setLoading(true)
    timer.current = setTimeout(async () => {
      try {
        const rows = await searchStops(value.trim(), 8)
        setResults(rows)
        setOpen(true)
      } catch {
        setResults([])
      } finally {
        setLoading(false)
      }
    }, 280)
  }

  const pickComune = async (name) => {
    setTerm(name)
    setTown(name)
    setComuni([])
    setResults([])
    setTownLoading(true)
    setOpen(true)
    try {
      const rows = await searchStops(name, 30)
      setTownStops(rows)
    } catch {
      setTownStops([])
    } finally {
      setTownLoading(false)
    }
  }

  const showResults = town ? townStops : results
  const hasAny = town || comuni.length > 0 || showResults.length > 0

  return (
    <div className="stop-search" ref={box}>
      <input
        type="search"
        className="input"
        placeholder={placeholder}
        value={term}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => hasAny && setOpen(true)}
        aria-label={placeholder}
      />
      {loading && <span className="search-loading">ricerca…</span>}

      {open && hasAny && (
        <div className="suggest-box">
          {town && (
            <div className="suggest-group-title">
              Fermate a <strong>{town}</strong>
              <button className="btn btn-link" onClick={() => { setTown(null); setTerm('') }}>
                cambia
              </button>
            </div>
          )}
          {!town && comuni.length > 0 && (
            <>
              <div className="suggest-group-title">Comuni</div>
              <ul className="search-results" role="listbox">
                {comuni.map((c) => (
                  <li key={c}>
                    <button role="option" onClick={() => pickComune(c)}>
                      <span className="result-name">
                        <span className="suggest-icon" aria-hidden="true">🏘️</span> {c}
                      </span>
                      <span className="result-operator">comune</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {!town && results.length > 0 && (
            <>
              <div className="suggest-group-title">Fermate e vie</div>
              <ul className="search-results" role="listbox">
                {results.map((r) => (
                  <li key={`${r.operator_code}-${r.id}`}>
                    <button
                      role="option"
                      onClick={() => {
                        onSelect(r)
                        setTerm(r.name)
                        setOpen(false)
                      }}
                    >
                      <span className="result-name">
                        <span className="suggest-icon" aria-hidden="true">🚏</span> {r.name}
                      </span>
                      <span className="result-operator">{r.operator_name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {town && (
            <ul className="search-results" role="listbox">
              {townLoading && <li className="suggest-loading">ricerca fermate…</li>}
              {!townLoading && townStops.length === 0 && (
                <li className="suggest-loading">nessuna fermata trovata a {town}</li>
              )}
              {townStops.map((r) => (
                <li key={`${r.operator_code}-${r.id}`}>
                  <button
                    role="option"
                    onClick={() => {
                      onSelect(r)
                      setTerm(r.name)
                      setOpen(false)
                    }}
                  >
                    <span className="result-name">
                      <span className="suggest-icon" aria-hidden="true">🚏</span> {r.name}
                    </span>
                    <span className="result-operator">{r.operator_name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!town && comuni.length === 0 && results.length === 0 && !loading && (
            <div className="search-empty">Nessuna fermata trovata per «{term}»</div>
          )}
        </div>
      )}
    </div>
  )
}
