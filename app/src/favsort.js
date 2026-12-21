// Ordine dei preferiti (fermate, linee, viaggi; Sardegna e Continente), scelto
// dall'utente: «Più vicini» (con la posizione), «Nome» o «Più recenti».
// La scelta vale per tutti gli elenchi e resta sul dispositivo (tes:favsort).
// La posizione si legge senza chiedere nulla solo se il permesso è già dato;
// altrimenti la chiede il gesto dell'utente (scelta di «Più vicini» o il pulsante).
import { getPosition, permissionState } from './geo.js'

const KEY = 'tes:favsort'
export const SORTS = [['near', 'Più vicini'], ['name', 'Nome'], ['added', 'Più recenti']]

let pos = null
let posAt = 0
let asking = null
let lastError = ''
const listeners = new Set()
const geo = new Map() // chiave → [[lat, lon], …] (fermate, linee, viaggi)
const loading = new Set()

export function getSort() {
  try { const v = localStorage.getItem(KEY); return SORTS.some(([k]) => k === v) ? v : 'added' } catch { return 'added' }
}
export function onFavSort(fn) { listeners.add(fn); return () => listeners.delete(fn) }
let emitTimer = 0
function emit() { clearTimeout(emitTimer); emitTimer = setTimeout(() => listeners.forEach((f) => { try { f() } catch { /* ignora */ } }), 30) }

export function setSort(v, { gesture = false } = {}) {
  try { localStorage.setItem(KEY, v) } catch { /* archivio non disponibile */ }
  document.querySelectorAll('select.fav-sort').forEach((s) => { s.value = v })
  if (v === 'near') ensurePosition(gesture)
  emit()
}

export function currentPosition() { return pos }
export function positionError() { return lastError }

/** Posizione per «Più vicini»: senza gesto solo se il permesso è già concesso. */
export async function ensurePosition(gesture = false) {
  if (pos && Date.now() - posAt < 90000) return pos
  if (asking) return asking
  if (!gesture && (await permissionState()) !== 'granted') return null
  asking = getPosition({ highAccuracy: false, timeout: 12000, maximumAge: 60000 })
    .then((p) => { pos = p; posAt = Date.now(); lastError = ''; emit(); return p })
    .catch((e) => { lastError = e?.message || 'Posizione non disponibile.'; emit(); return null })
    .finally(() => { asking = null })
  return asking
}

// se il GPS/il permesso viene attivato dopo, l'ordine per vicinanza si aggiorna da solo
;(async () => {
  try {
    const p = await navigator.permissions?.query({ name: 'geolocation' })
    if (p) p.onchange = () => { if (p.state === 'granted' && getSort() === 'near') ensurePosition() }
  } catch { /* browser senza Permissions API */ }
  if (getSort() === 'near') ensurePosition()
  setInterval(() => { if (getSort() === 'near' && !document.hidden) { posAt = 0; ensurePosition() } }, 120000)
  document.addEventListener('visibilitychange', () => { if (!document.hidden && getSort() === 'near') ensurePosition() })
})()

/** Punti di un preferito: subito se già noti, altrimenti li carica (una volta) e ridisegna. */
export function points(key, known, loader) {
  if (known?.length) return known
  if (geo.has(key)) return geo.get(key)
  if (loader && !loading.has(key) && getSort() === 'near' && pos) {
    loading.add(key)
    Promise.resolve().then(loader).then((pts) => {
      const ok = (pts || []).filter((p) => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1]))
      // linee lunghe: bastano un centinaio di punti per la distanza minima
      const step = Math.max(1, Math.ceil(ok.length / 120))
      geo.set(key, ok.filter((_, i) => i % step === 0))
      emit()
    }).catch(() => geo.set(key, [])).finally(() => loading.delete(key))
  }
  return null
}

function metres(a, b) {
  const R = 6371000, r = Math.PI / 180
  const dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

export function distLabel(m) {
  if (m == null || !Number.isFinite(m)) return ''
  if (m < 950) return `a ${Math.max(10, Math.round(m / 10) * 10)} m`
  return `a ${(m / 1000).toLocaleString('it-IT', { maximumFractionDigits: m < 10000 ? 1 : 0 })} km`
}

/**
 * Ordina gli elementi. opt: name(item), added(item, index) → numero (più grande = più recente),
 * pts(item) → [[lat, lon]…] o null. Restituisce [{ item, dist }].
 */
export function sortFavs(items, opt) {
  const mode = getSort()
  const rows = items.map((item, i) => {
    let dist = null
    if (pos) {
      const p = opt.pts?.(item)
      if (p?.length) dist = Math.min(...p.map((x) => metres([pos.lat, pos.lon], x)))
    }
    return { item, i, dist, name: String(opt.name(item) || ''), added: opt.added ? opt.added(item, i) : -i }
  })
  const byName = (a, b) => a.name.localeCompare(b.name, 'it', { numeric: true, sensitivity: 'base' })
  if (mode === 'name') rows.sort(byName)
  else if (mode === 'near' && pos) rows.sort((a, b) => (a.dist ?? Infinity) - (b.dist ?? Infinity) || byName(a, b))
  else rows.sort((a, b) => (b.added ?? -Infinity) - (a.added ?? -Infinity) || a.i - b.i)
  return rows
}

/** Riga «Ordina: [select]» + avviso per la posizione. */
export function sortControl(id) {
  const row = document.createElement('div')
  row.className = 'fav-sort-row'
  const lab = document.createElement('label')
  lab.htmlFor = id
  lab.textContent = 'Ordina'
  const sel = document.createElement('select')
  sel.id = id
  sel.className = 'fav-sort'
  for (const [k, t] of SORTS) { const o = document.createElement('option'); o.value = k; o.textContent = t; sel.append(o) }
  sel.value = getSort()
  sel.addEventListener('change', () => setSort(sel.value, { gesture: true }))
  row.append(lab, sel)
  if (getSort() === 'near' && !pos) {
    const note = document.createElement('span')
    note.className = 'fav-sort-note'
    if (asking) note.textContent = 'Cerco la tua posizione…'
    else {
      note.textContent = lastError ? 'Posizione non disponibile.' : 'Serve la posizione.'
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'fav-sort-pos'
      b.textContent = 'Usa la mia posizione'
      b.addEventListener('click', () => { note.textContent = 'Cerco la tua posizione…'; ensurePosition(true) })
      note.append(' ', b)
      if (lastError) note.title = lastError
    }
    row.append(note)
  }
  return row
}
