// Trasportu e Sardigna — adattatore dati.
// L'interfaccia (prototipo "Trasportu e Sardigna — app") è scritta contro un
// contratto REST generico (/api/suggest, /api/journeys, /api/stops/...,
// /api/lines/...). Questo modulo implementa lo stesso contratto chiamando
// direttamente il backend reale:
//   - RPC Supabase: search_stops, nearby_stops, stop_departures,
//     trip_stop_times, search_itineraries, active_service_ids
//   - REST Supabase: tabelle stops/routes/trips/shapes/trip_updates (RLS pubblico)
//   - Edge Function ctm-cache: fermate, partenze e corse CTM in streaming
// Nessun dato viene simulato: il tempo reale appare solo se trip_updates
// contiene aggiornamenti recenti di una fonte GTFS-RT valida.

import { searchPlaceIndex } from './placeindex.js'
import { SUPABASE_URL, REST_BASE, FUNCTIONS_BASE, ANON_KEY } from './config.js'

const AUTH_BASE = `${SUPABASE_URL}/auth/v1`

const AUTH_HEADERS = {
  apikey: ANON_KEY,
  Authorization: `Bearer ${ANON_KEY}`,
}

// ---------------------------------------------------------------------------
// Trasporto HTTP comune: timeout esplicito ed errori leggibili.
// ---------------------------------------------------------------------------

async function fetchJson(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      ...options,
      headers: { Accept: 'application/json', ...AUTH_HEADERS, ...(options.headers || {}) },
      signal: controller.signal,
    })
    let data = null
    try {
      data = await response.json()
    } catch {
      throw new Error('Il servizio ha restituito una risposta non leggibile.')
    }
    if (!response.ok) {
      const detail =
        data?.error?.message ||
        (typeof data?.error === 'string' ? data.error : null) ||
        data?.error_description ||
        data?.msg ||
        data?.message ||
        (typeof data?.detail === 'string' ? data.detail : null)
      const error = new Error(detail || 'Servizio temporaneamente non disponibile.')
      error.data = data
      error.status = response.status
      throw error
    }
    return data
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error('Il servizio non ha risposto in tempo. Riprova tra poco.')
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

async function rpc(name, params, timeoutMs = 12000) {
  return fetchJson(
    `${REST_BASE}/rpc/${name}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    timeoutMs
  )
}

async function restGet(path) {
  return fetchJson(`${REST_BASE}${path}`)
}

// ---------------------------------------------------------------------------
// Cache in memoria con TTL: riduce le chiamate ripetute a Supabase/Edge
// (free tier: meno egress e compute) e rende immediati i passaggi tra le
// viste. Memorizza solo i successi (gli errori propagano), copia i valori
// con structuredClone (i chiamanti possono mutare gli array), limite 300
// chiavi con espulsione FIFO.
// ---------------------------------------------------------------------------

const API_TTL = {
  stats: 5 * 60 * 1000,
  feeds: 30 * 60 * 1000,
  alerts: 60 * 1000,
  stops: 10 * 60 * 1000,
  nearby: 60 * 1000,
  departures: 30 * 1000,
  trip: 10 * 60 * 1000,
  shape: 6 * 60 * 60 * 1000,
  lines: 10 * 60 * 1000,
  lineDetail: 30 * 60 * 1000,
}
const apiCache = new Map()

function cacheGet(key) {
  const entry = apiCache.get(key)
  if (!entry) return undefined
  if (Date.now() > entry.exp) {
    apiCache.delete(key)
    return undefined
  }
  return entry.value
}

function cacheSet(key, value, ttl) {
  if (apiCache.size >= 300) apiCache.delete(apiCache.keys().next().value)
  apiCache.set(key, { value, exp: Date.now() + ttl })
}

async function cached(key, ttl, loader) {
  const hit = cacheGet(key)
  if (hit !== undefined) return structuredClone(hit)
  const value = await loader()
  if (value !== undefined) cacheSet(key, structuredClone(value), ttl)
  return structuredClone(value)
}

async function edgeFunction(name, query = '') {
  return fetchJson(`${FUNCTIONS_BASE}/${name}${query}`)
}

// ---------------------------------------------------------------------------
// Orari GTFS: secondi dalla mezzanotte del giorno di servizio (possono
// superare 86400 → "+1", mai troncati). Fuso orario di servizio: Europe/Rome.
// ---------------------------------------------------------------------------

function romeDateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Rome',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  return Object.fromEntries(parts.map((part) => [part.type, part.value]))
}

export function localDateString(date = new Date()) {
  const p = romeDateParts(date)
  return `${p.year}-${p.month}-${p.day}`
}

export function localDateTimeValue(date = new Date()) {
  const p = romeDateParts(date)
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

function secondsToClock(seconds) {
  if (seconds == null || !Number.isFinite(Number(seconds))) return '—'
  const s = ((Number(seconds) % 86400) + 86400) % 86400
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

// Istante (epoch ms) di un orario di servizio nel fuso Europe/Rome.
function romeServiceEpoch(serviceDate, seconds) {
  const noonUtc = Date.parse(`${serviceDate}T12:00:00Z`)
  if (!Number.isFinite(noonUtc)) return null
  const parts = romeDateParts(new Date(noonUtc))
  const asUTC = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute)
  )
  const offsetMinutes = Math.round((asUTC - noonUtc) / 60000)
  return noonUtc - offsetMinutes * 60000 + (Number(seconds) - 43200) * 1000
}

function isoFromService(serviceDate, seconds) {
  const epoch = romeServiceEpoch(serviceDate, seconds)
  return epoch != null && Number.isFinite(epoch) ? new Date(epoch).toISOString() : null
}

function routeMode(routeType) {
  if (routeType === 2) return 'train'
  if (routeType === 3) return 'bus'
  return 'other'
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function quotedList(values) {
  return `(${values.map((v) => `"${encodeURIComponent(String(v))}"`).join(',')})`
}

// ---------------------------------------------------------------------------
// Tempo reale (GTFS-RT): tabella trip_updates, aggiornamenti recenti.
// Se la tabella è vuota resta tutto "programmato" (mai live simulato).
// ---------------------------------------------------------------------------

// Finestra di ricerca aggiornamenti: larga, così da rilevare anche i dati scaduti.
const LIVE_WINDOW_MS = 6 * 3600 * 1000
// Soglia di freschezza: oltre questo intervallo l'aggiornamento è considerato scaduto.
const LIVE_FRESH_MS = 3 * 60 * 1000

async function fetchLiveUpdates(gtfsTripIds) {
  const map = new Map()
  if (!gtfsTripIds.length) return map
  try {
    const since = new Date(Date.now() - LIVE_WINDOW_MS).toISOString()
    const ids = gtfsTripIds.filter(Boolean).slice(0, 40)
    const rows = await restGet(
      `/trip_updates?select=gtfs_trip_id,delay_seconds,schedule_relationship,update_timestamp,acquired_at&acquired_at=gte.${since}&gtfs_trip_id=in.(${ids
        .map((id) => `"${encodeURIComponent(String(id))}"`)
        .join(',')})&order=acquired_at.desc&limit=100`
    )
    for (const row of Array.isArray(rows) ? rows : []) {
      if (row.gtfs_trip_id && !map.has(row.gtfs_trip_id)) {
        map.set(row.gtfs_trip_id, {
          delay_seconds: Number.isFinite(Number(row.delay_seconds)) ? Number(row.delay_seconds) : 0,
          schedule_relationship: row.schedule_relationship || null,
          acquired_at: row.update_timestamp || row.acquired_at || null,
          updated_ms: Date.parse(row.update_timestamp || row.acquired_at || '') || 0,
        })
      }
    }
  } catch {
    // nessun dato di tracciamento: si resta sugli orari programmati
  }
  return map
}

// ---------------------------------------------------------------------------
// Fermate: database + CTM in un unico formato.
// ---------------------------------------------------------------------------

function dbStop(row, distanceMeters) {
  // Fermate CTM nel modello canonico: la corsa usa l'uuid del DB
  // (db_stop_id), mentre il tabellone partenze resta sull'edge ctm-cache
  // (stop_id = gtfs_stop_id).
  if (row.operator_code === 'ctm') {
    const ctmPlace = {
      kind: 'stop',
      label: row.name,
      name: row.name,
      subtitle: 'Fermata · CTM Cagliari',
      feed_id: 'ctm',
      operator_code: 'ctm',
      stop_id: row.gtfs_stop_id,
      db_stop_id: row.id,
      gtfs_stop_id: row.gtfs_stop_id,
      lat: row.latitude,
      lon: row.longitude,
      operator_name: 'CTM Cagliari',
      external: true,
    }
    if (distanceMeters != null && Number.isFinite(Number(distanceMeters))) {
      ctmPlace.distance_km = Math.round(Number(distanceMeters) / 100) / 10
    }
    return ctmPlace
  }
  const place = {
    kind: 'stop',
    label: row.name,
    name: row.name,
    subtitle: `Fermata · ${row.operator_name || 'operatore'}`,
    feed_id: 'db',
    operator_code: row.operator_code,
    stop_id: row.id,
    gtfs_stop_id: row.gtfs_stop_id,
    lat: row.latitude,
    lon: row.longitude,
    operator_name: row.operator_name,
    external: false,
  }
  if (distanceMeters != null && Number.isFinite(Number(distanceMeters))) {
    place.distance_km = Math.round((Number(distanceMeters) / 100) ) / 10
  }
  return place
}

function ctmStop(stop) {
  return {
    kind: 'stop',
    label: stop.name,
    name: stop.name,
    subtitle: 'Fermata · CTM Cagliari',
    feed_id: 'ctm',
    operator_code: 'ctm',
    stop_id: stop.gtfs_stop_id,
    gtfs_stop_id: stop.gtfs_stop_id,
    lat: stop.latitude,
    lon: stop.longitude,
    operator_name: 'CTM Cagliari',
    external: true,
  }
}

// Filtra i risultati per codice operatore. `operators` è null/[] = tutti i
// servizi (ricerca incrociata); altrimenti solo gli operatori indicati.
function matchesOperators(row, operators) {
  if (!Array.isArray(operators) || operators.length === 0) return true
  return operators.includes(row.operator_code)
}

async function searchAllStops(term, limit, operators = null) {
  const operatorKey = Array.isArray(operators) ? operators.join(',') : ''
  return cached(`stops:${term}:${limit}:${operatorKey}`, API_TTL.stops, async () => {
  // Prova prima la RPC con il filtro lato database (search_stops v2 con
  // p_operators); se la funzione remota è ancora la versione senza il
  // parametro, ripete senza filtro e filtra qui i risultati.
  let dbRows = []
  const hasFilter = Array.isArray(operators) && operators.length > 0
  try {
    // Senza filtro si omette p_operators: la chiamata funziona sia con la
    // RPC v2 sia con la vecchia search_stops(text, integer).
    dbRows = await rpc('search_stops', hasFilter
      ? { p_term: term, p_limit: limit, p_operators: operators }
      : { p_term: term, p_limit: limit })
  } catch {
    // RPC v2 non ancora distribuita (o errore di rete): riprova senza il
    // parametro e filtra i risultati qui.
    try {
      dbRows = await rpc('search_stops', { p_term: term, p_limit: limit })
    } catch {
      dbRows = []
    }
    if (!Array.isArray(dbRows)) dbRows = []
    if (hasFilter) dbRows = dbRows.filter((row) => matchesOperators(row, operators))
  }
  // nomi scritti con errori: ricerca tollerante (RPC search_stops_fuzzy, se presente)
  if (dbRows.length < 3 && String(term).trim().length >= 4) {
    try {
      const fuzzy = await rpc('search_stops_fuzzy', hasFilter
        ? { p_term: term, p_limit: limit, p_operators: operators }
        : { p_term: term, p_limit: limit })
      if (Array.isArray(fuzzy)) dbRows = [...dbRows, ...fuzzy.filter((f) => !dbRows.some((r) => r.id === f.id))]
    } catch { /* funzione non ancora nel database: si resta alla ricerca esatta */ }
  }
  const wantCtm = matchesOperators({ operator_code: 'ctm' }, operators)
  const ctmPromise =
    wantCtm
      ? edgeFunction('ctm-cache', `?q=${encodeURIComponent(term)}&limit=${limit}`).catch(() => null)
      : Promise.resolve(null)
  const ctmRows = (await ctmPromise)?.stops
  // Le fermate CTM del DB (ora con db_stop_id) primano su quelle dell'edge:
  // l'edge aggiunge solo le fermate non ancora presenti nel DB (dedup per
  // gtfs_stop_id), così non si duplicano i risultati.
  const dbPlaces = dbRows.map((row) => dbStop(row))
  const edgeOnly = Array.isArray(ctmRows)
    ? ctmRows.filter(
        (stop) =>
          !dbPlaces.some(
            (place) =>
              place.feed_id === 'ctm' &&
              place.gtfs_stop_id != null &&
              place.gtfs_stop_id === stop?.gtfs_stop_id
          )
      )
    : []
  return [...dbPlaces, ...edgeOnly.map(ctmStop)]
  })
}

// ---------------------------------------------------------------------------
// Geocodifica di luoghi e indirizzi (Nominatim/OpenStreetMap), limitata alla
// Sardegna. Politica di utilizzo: massimo circa 1 richiesta al secondo e
// cache per termine (il debounce dell'autocomplete fa il resto).
// ---------------------------------------------------------------------------

const geoCache = new Map()
const GEO_TTL_MS = 10 * 60 * 1000
// Coda "latest wins" verso Nominatim: la policy del servizio richiede max
// 1 richiesta/secondo, quindi i termini digitati non accodano richieste
// inutili: resta solo l'ultimo (quello che l'utente sta guardando).
let geoQueued = null
let geoBusy = false
let geoLastCall = 0

// Nome del comune di un risultato Nominatim (addressdetails=1).
function geoTown(row) {
  const a = row?.address || {}
  return a.city || a.town || a.village || a.municipality || a.hamlet || ''
}

function normTown(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split('/')
    .map((part) => part.replace(/[^a-z' ]/g, '').trim())
}

async function nominatim(params, timeoutMs = 5000) {
  const wait = Math.max(0, geoLastCall + 1100 - Date.now())
  geoLastCall = Date.now() + wait
  if (wait) await new Promise((r) => setTimeout(r, wait))
  geoLastCall = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const query = new URLSearchParams({
      format: 'jsonv2',
      limit: '5',
      addressdetails: '1',
      'accept-language': 'it',
      countrycodes: 'it',
      viewbox: '7.95,41.65,10.55,38.65',
      bounded: '1',
      ...params,
    })
    const response = await fetch(`https://nominatim.openstreetmap.org/search?${query}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    if (!response.ok) return []
    const rows = await response.json()
    return Array.isArray(rows) ? rows : []
  } finally {
    clearTimeout(timer)
  }
}

// Numero civico: «Via Roma 10», «Via Roma, 10», «Via Roma n. 10/A, Cagliari».
// OpenStreetMap ha molti civici ma non tutti: se manca, Nominatim restituisce
// la via (o niente). Si cerca prima col civico, poi la sola via, e la voce
// mostra sempre il civico scritto, segnalando quando il punto è indicativo.
const ROAD_NUMBER_RE = /\b(s\.?s\.?|s\.?p\.?|strada (statale|provinciale)|km|statale|provinciale)\s*$/i
export function splitHouseNumber(term) {
  const text = String(term || '').trim().replace(/\s+/g, ' ')
  // «Via Roma, 10[, Cagliari]» -> «Via Roma 10[, Cagliari]»
  const joined = text.replace(/^([^,]*[a-zà-ú'.)])\s*,\s*((?:n\.?\s*|nr\.?\s*|civico\s+)?\d{1,4}(?:\s?[a-z]\b|\/\s?[a-z0-9]+)?)\s*(?=,|$)/i, '$1 $2')
  const comma = joined.indexOf(',')
  const head = comma > 0 ? joined.slice(0, comma).trim() : joined
  const town = comma > 0 ? joined.slice(comma + 1).trim() : ''
  const NUM = "(\\d{1,4}(?:\\s?[a-z]\\b|\\/\\s?[a-z0-9]+)?)"
  let m = head.match(new RegExp(`^(.*[a-zà-ú'.)])\\s+${NUM}$`, 'i'))
  let town2 = ''
  if (!m && !town) {
    // «Via Dante 7 Nuoro»: comune scritto dopo il civico, senza virgola
    m = head.match(new RegExp(`^(.*[a-zà-ú'.)])\\s+${NUM}\\s+([a-zà-ú' ]{3,})$`, 'i'))
    if (m && /^(bis|ter|scala|int|interno|piano)\b/i.test(m[3])) m = null
    if (m) town2 = m[3].trim()
  }
  const street = m ? m[1].replace(/\s+(n\.?|nr\.?|num\.?|civico)$/i, '').trim() : ''
  // dopo «Via», «Piazza»… serve un nome: «Via 4 Novembre» non è «Via» al civico 4
  const named = street.split(' ').filter((w) => !/^(via|viale|v\.le|piazza|p\.za|piazzale|corso|c\.so|largo|vico|vicolo|strada|località|loc\.?|lungomare|contrada|traversa)$/i.test(w))
  if (!m || ROAD_NUMBER_RE.test(street) || !/[a-zà-ú]{3}/i.test(street) || !named.some((w) => /[a-zà-ú]{2}/i.test(w))) return null
  const number = m[2].replace(/\s+/g, '').toUpperCase()
  if (town2) return { street, number, town: town2, clean: `${street} ${number}, ${town2}`, streetOnly: `${street}, ${town2}` }
  return { street, number, town, clean: `${street} ${number}${town ? `, ${town}` : ''}`, streetOnly: `${street}${town ? `, ${town}` : ''}` }
}

function geoPlace(row, wantedNumber = null) {
  const displayName = String(row.display_name || '')
  const parts = displayName.split(',').map((p) => p.trim()).filter(Boolean)
  let label = (row.name && row.name.length > 1 && row.name !== displayName)
    ? row.name
    : (parts[0] || displayName)
  const t = String(row.addresstype || row.type || '')
  let kind =
    ['house', 'road', 'residential', 'tertiary', 'secondary', 'primary', 'pedestrian', 'living_street', 'unclassified', 'service', 'square'].includes(t) ? 'Indirizzo' :
    ['suburb', 'neighbourhood', 'quarter', 'village', 'town', 'city', 'municipality'].includes(t) ? 'Località' :
    'Luogo'
  const a = row.address || {}
  const road = a.road || a.pedestrian || a.square || a.footway || a.path || ''
  let note = ''
  let exact = false
  if (a.house_number && road) {
    // civico presente in mappa: «Via Sidney Sonnino 10» (prima l'etichetta era solo «10»)
    label = `${road} ${a.house_number}`
    kind = 'Indirizzo'
    exact = !wantedNumber || String(a.house_number).replace(/\s+/g, '').toUpperCase() === wantedNumber
  } else if (wantedNumber && road && (row.category === 'highway' || kind === 'Indirizzo')) {
    label = `${road} ${wantedNumber}`
    kind = 'Indirizzo'
    note = ' · civico non in mappa, punto sulla via'
  }
  const town = geoTown(row)
  const province = row.address?.county || row.address?.province || ''
  const context = town
    ? `${town}${province && normTown(province)[0] !== normTown(town)[0] ? ` (${province})` : ''}`
    : parts.slice(1, 3).join(', ')
  return {
    kind: 'place',
    label,
    subtitle: `${kind} · ${context || 'Sardegna'}${note}`,
    exact,
    town,
    lat: Number(row.lat),
    lon: Number(row.lon),
    source: 'openstreetmap',
  }
}

// Geocodifica di un termine. Con «via, Comune» Nominatim interpreta spesso il
// comune come PROVINCIA omonima (es. «Via Dante, Nuoro» -> Mamoiada, «Via
// Manno, Cagliari» -> Villaputzu) o non trova la via se in OSM ha il nome
// completo («Via Giacomo Matteotti»): il sito proponeva in silenzio un altro
// paese. Ora: i risultati nel comune scritto vengono prima; se nessuno è in
// quel comune si propone in testa il CENTRO del comune (il percorso parte
// dalla fermata più vicina) e gli altri paesi restano visibili nel sottotitolo.
function fetchGeoTerm(term, key) {
  const run = async () => {
    try {
      const house = splitHouseNumber(term)
      const num = house?.number || null
      const toPlace = (row) => geoPlace(row, num)
      if (house) term = house.clean
      let rows = await nominatim({ q: term })
      // civico assente in OpenStreetMap: si cerca la via e si tiene il civico scritto
      if (house && !rows.length) rows = await nominatim({ q: house.streetOnly })
      const comma = term.lastIndexOf(',')
      const typedTown = comma > 0 ? term.slice(comma + 1).trim() : ''
      let places = rows.map(toPlace)
      if (typedTown.length >= 3) {
        const wanted = normTown(typedTown)[0]
        const inTown = (place) => normTown(place.town).includes(wanted)
        const matching = places.filter(inTown)
        if (matching.length) {
          places = [...matching, ...places.filter((place) => !inTown(place))]
        } else {
          const townRows = await nominatim({ q: typedTown, limit: '8' })
          const settlement = townRows.find((row) =>
            ['city', 'town', 'village', 'municipality'].includes(String(row.addresstype || '')) &&
            normTown(geoTown(row) || row.name).includes(wanted)
          ) || townRows.find((row) => normTown(row.name).includes(wanted) &&
            String(row.addresstype || '') !== 'county' && String(row.addresstype || '') !== 'province')
          if (settlement) {
            const center = toPlace(settlement)
            // la via cercata solo dentro un riquadro di ~5 km attorno al
            // comune (es. «Via Manno, Cagliari» -> Via Giuseppe Manno)
            const street = term.slice(0, comma).trim()
            const d = 0.045
            const box = `${center.lon - d},${center.lat + d},${center.lon + d},${center.lat - d}`
            let local = street.length >= 3
              ? (await nominatim({ q: street, viewbox: box })).map(toPlace).filter(inTown)
              : []
            if (!local.length && house && house.street.length >= 3) {
              local = (await nominatim({ q: house.street, viewbox: box })).map(toPlace).filter(inTown)
            }
            if (local.length) {
              places = [...local, ...places]
            } else places = [{
              ...center,
              label: center.town || settlement.name || typedTown,
              subtitle: `Centro del comune · via non trovata in ${center.town || typedTown}`,
            }, ...places]
          }
        }
      }
      const seen = new Set()
      // con il civico: prima i punti esatti in mappa (a parità di comune)
      if (house) {
        const town0 = places[0]?.town
        places = [...places.filter((p) => p.exact && p.town === town0), ...places.filter((p) => !(p.exact && p.town === town0))]
      }
      places = places
        .filter((place) => place.label && Number.isFinite(place.lat) && Number.isFinite(place.lon))
        .filter((place) => {
          const dedupeKey = `${place.label}·${place.subtitle}`
          if (seen.has(dedupeKey)) return false
          seen.add(dedupeKey)
          return true
        })
        .slice(0, 5)
      geoCache.set(key, { at: Date.now(), places })
      return places
    } catch {
      return []
    }
  }
  return run()
}

// Suggerimenti dall'elenco locale di vie e luoghi (placeindex.js): tollerano gli
// errori di battitura e completano mentre si scrive. Con il numero civico si
// chiede a Nominatim solo il punto esatto, col nome della via già corretto
// (una richiesta, nella stessa coda e con lo stesso limite di 1 al secondo).
// Restituisce null se l'elenco non è disponibile (si usa il percorso classico).
let localRefineSeq = 0
async function localGeo(area, term, nominatimParams = {}) {
  const house = splitHouseNumber(term)
  const q = house ? `${house.street}${house.town ? ` ${house.town}` : ''}` : term
  let hits
  try {
    // in città (viewbox «lon sx, lat alto, lon dx, lat basso»): a parità, prima i risultati vicini al centro
    const vb = String(nominatimParams.viewbox || '').split(',').map(Number)
    const near = vb.length === 4 && vb.every(Number.isFinite) ? [(vb[1] + vb[3]) / 2, (vb[0] + vb[2]) / 2] : null
    const preferTown = area !== 'sardegna' ? area[0].toUpperCase() + area.slice(1) : null
    hits = await searchPlaceIndex(area, q, { limit: 6, near, preferTown })
  } catch {
    return null
  }
  const places = hits.map((h) => {
    const onStreet = house && h.kind === 2
    return {
      kind: 'place',
      label: onStreet ? `${h.name} ${house.number}` : h.name,
      subtitle: `${onStreet ? 'Indirizzo' : h.kindLabel} · ${h.town}${onStreet ? ' · civico non in mappa, punto sulla via' : ''}`,
      exact: !house,
      town: h.town,
      lat: h.lat,
      lon: h.lon,
      score: h.score,
      source: 'openstreetmap',
    }
  })
  if (house && hits[0]?.kind === 2) {
    const seq = ++localRefineSeq
    await new Promise((r) => setTimeout(r, 350)) // si aspetta che finisca di scrivere il civico
    if (seq === localRefineSeq) {
      try {
        const rows = await nominatim({ q: `${hits[0].name} ${house.number}, ${hits[0].town}`, limit: '3', ...nominatimParams })
        const row = rows.find((r) => r.address?.house_number && normTown(geoTown(r)).includes(normTown(hits[0].town)[0]))
          || rows.find((r) => r.address?.house_number)
        if (row) {
          const exact = geoPlace(row, house.number)
          places[0] = { ...places[0], label: exact.label, subtitle: `Indirizzo · ${hits[0].town}${exact.exact ? '' : ' · civico vicino'}`, exact: exact.exact, lat: exact.lat, lon: exact.lon }
        }
      } catch { /* resta il punto sulla via */ }
    }
  }
  return places
}

// «Viaggia in continente»: indirizzi dentro il riquadro di una città (es. Roma).
// Stessa coda/limite di Nominatim di geocodePlaces (max 1 richiesta/s, cache).
const cityGeoCache = new Map()
export async function geocodeInCity(term, viewbox, area = null, country = 'it') {
  const key = `${viewbox}|${term.trim().toLowerCase()}`
  if (term.trim().length < 3) return []
  const cached = cityGeoCache.get(key)
  if (cached && Date.now() - cached.at < GEO_TTL_MS) return cached.places
  if (area) {
    const local = await localGeo(area, term, { viewbox, bounded: '1', countrycodes: country })
    if (local && local.length && local[0].score >= 0.55) {
      const places = local.map((p) => ({ label: p.label, subtitle: p.subtitle, lat: p.lat, lon: p.lon }))
      cityGeoCache.set(key, { at: Date.now(), places })
      return places
    }
  }
  try {
    const house = splitHouseNumber(term)
    let rows = await nominatim({ q: house ? house.clean : term, viewbox, bounded: '1', limit: '6', countrycodes: country })
    if (house && !rows.length) rows = await nominatim({ q: house.streetOnly, viewbox, bounded: '1', limit: '6', countrycodes: country })
    if (house) rows = [...rows.filter((r) => r.address?.house_number), ...rows.filter((r) => !r.address?.house_number)]
    const places = rows.map((row) => {
      const p = geoPlace(row, house?.number || null)
      return { label: p.label, subtitle: String(p.subtitle || p.kind || '').replace(/ · Sardegna$/, ''), lat: Number(row.lat), lon: Number(row.lon) }
    }).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon))
      // una sola voce per luogo: stessi nome e zona entro ~400 m (tratti di strada, ingressi)
      .filter((p, i, all) => !all.slice(0, i).some((q) => q.label === p.label && q.subtitle.replace(/^\S+ · /, '') === p.subtitle.replace(/^\S+ · /, '') &&
        ((Math.abs(q.lat - p.lat) < 0.004 && Math.abs(q.lon - p.lon) < 0.005) || p.subtitle.includes('civico non in mappa'))))
    cityGeoCache.set(key, { at: Date.now(), places })
    return places
  } catch {
    return []
  }
}

async function geocodePlaces(term) {
  const key = term.trim().toLowerCase()
  if (key.length < 3) return []
  const cached = geoCache.get(key)
  if (cached && Date.now() - cached.at < GEO_TTL_MS) return cached.places
  // prima l'elenco locale (istantaneo, tollera gli errori); Nominatim solo se qui non c'è
  const local = await localGeo('sardegna', term)
  if (local && local.length && local[0].score >= 0.55) {
    geoCache.set(key, { at: Date.now(), places: local.slice(0, 6) })
    return local.slice(0, 6)
  }
  const fromNominatim = await new Promise((resolve) => {
    // soppianta la richiesta precedente ancora in attesa: risolve con lista vuota
    if (geoQueued) geoQueued.resolve([])
    geoQueued = { term, key, resolve }
    ;(async () => {
      if (geoBusy) return
      geoBusy = true
      try {
        while (geoQueued) {
          const job = geoQueued
          geoQueued = null
          const places = await fetchGeoTerm(job.term, job.key)
          job.resolve(places)
        }
      } finally {
        geoBusy = false
      }
    })()
  })
  // niente da Nominatim: meglio i suggerimenti incerti dell'elenco che nessuno
  return fromNominatim.length ? fromNominatim : (local || []).slice(0, 4)
}

// /api/suggest — suggerimenti per il pianificatore. Fermate e luoghi sono
// esportati separatamente così l'interfaccia può mostrare subito le fermate
// e aggiungere gli indirizzi appena la geocodifica risponde.
export async function suggestStops(q, limit = 8, operators = null) {
  return searchAllStops(q, Math.min(limit, 30), operators)
}

export async function suggestPlaces(q, limit = 4) {
  const places = await geocodePlaces(q).catch(() => [])
  return (Array.isArray(places) ? places : []).slice(0, limit)
}

export async function suggest(q, limit = 8, operators = null) {
  const [stops, places] = await Promise.all([
    suggestStops(q, limit, operators),
    suggestPlaces(q, Math.min(limit, 4)),
  ])
  return [...stops, ...places]
}

// /api/stops/search — ricerca fermate nella sezione Fermate.
export async function searchStops(q, limit = 14, operators = null) {
  return searchAllStops(q, Math.min(limit, 30), operators)
}

// /api/stops/nearby — fermate vicine per GPS (solo database: le fermate CTM
// non hanno coordinate nel DB e restano raggiungibili tramite la ricerca).
export async function nearbyStops(lat, lon, radiusKm = 2, limit = 20) {
  const key = `nearby:${lat.toFixed(3)}:${lon.toFixed(3)}:${radiusKm}:${limit}`
  return cached(key, API_TTL.nearby, async () => {
  const rows = await rpc('nearby_stops', {
    p_latitude: lat,
    p_longitude: lon,
    p_radius_m: Math.max(100, Math.round(radiusKm * 1000)),
    p_limit: Math.min(limit, 100),
  })
  return (Array.isArray(rows) ? rows : []).map((row) => dbStop(row, row.distance_meters))
  })
}

// ---------------------------------------------------------------------------

// Fermate della rete in un riquadro geografico (mappa della rete, RPC
// stops_in_bbox). Le fermate CTM non hanno coordinate nel DB e restano fuori.
export async function stopsInBbox(minLat, minLon, maxLat, maxLon, limit = 300) {
  const rows = await rpc('stops_in_bbox', {
    p_min_lat: minLat,
    p_min_lon: minLon,
    p_max_lat: maxLat,
    p_max_lon: maxLon,
    p_limit: limit,
  })
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    kind: 'stop',
    label: row.name,
    name: row.name,
    subtitle: `Fermata · ${row.operator_name || (row.operator_code ? String(row.operator_code).toUpperCase() : 'operatore')}`,
    feed_id: 'db',
    stop_id: row.id,
    gtfs_stop_id: row.gtfs_stop_id,
    lat: row.latitude,
    lon: row.longitude,
    external: false,
  }))
}

// Statistiche generali della rete (RPC overview_stats).
export async function overviewStats() {
  return cached('stats', API_TTL.stats, () => rpc('overview_stats', {}))
}

// Stato dei feed GTFS importati (sezione Avvisi). Tabelle pubbliche in lettura.
export async function feedsOverview() {
  return cached('feeds', API_TTL.feeds, async () => {
  const [feeds, operators] = await Promise.all([
    restGet(
      '/feeds?select=id,feed_type,feed_version,valid_from,valid_until,last_imported_at,status,last_error,operator:operators(name,code)&order=created_at'
    ),
    restGet('/operators?select=id,code,name&order=name'),
  ])
  return {
    feeds: Array.isArray(feeds) ? feeds : [],
    operators: Array.isArray(operators) ? operators : [],
  }
  })
}

// Avvisi di servizio (tabella service_alerts, popolata dai feed GTFS-RT
// quando disponibili). Nessun avviso viene mai simulato.
export async function serviceAlerts() {
  return cached('alerts', API_TTL.alerts, async () => {
  const rows = await restGet(
    '/service_alerts?select=id,external_id,header_text,description_text,severity,active_from,active_until,acquired_at,operator:operators(name)&order=acquired_at.desc&limit=30'
  )
  return Array.isArray(rows) ? rows : []
  })
}

// ---------------------------------------------------------------------------
// Tabellone partenze (/api/stops/{feed}/{stop}/departures).
// ---------------------------------------------------------------------------

export async function stopDepartures(stop, at = localDateTimeValue()) {
  const depKey = `dep:${stop.feed_id || 'db'}:${stop.stop_id}:${at}`
  return cached(depKey, API_TTL.departures, async () => {
  const serviceDate = at.slice(0, 10)
  const fromSeconds = Number(at.slice(11, 13)) * 3600 + Number(at.slice(14, 16)) * 60

  let rows
  if (stop.feed_id === 'ctm') {
    const data = await edgeFunction(
      'ctm-cache',
      `?stop=${encodeURIComponent(stop.stop_id)}&date=${serviceDate}&after=${fromSeconds}&limit=30`
    )
    rows = Array.isArray(data?.departures) ? data.departures : []
  } else {
    const data = await rpc('stop_departures', {
      p_stop_id: stop.stop_id,
      p_service_date: serviceDate,
      p_from_seconds: fromSeconds,
      p_limit: 30,
    })
    rows = Array.isArray(data) ? data : []
  }

  const liveMap = await fetchLiveUpdates(rows.map((row) => row.gtfs_trip_id).filter(Boolean))

  const departures = rows.map((row) => {
    const live = liveMap.get(row.gtfs_trip_id) || null
    const fresh = live && (Date.now() - (live.updated_ms || 0)) <= LIVE_FRESH_MS
    const scheduled = Number(row.departure_seconds) || 0
    const effective = live ? scheduled + live.delay_seconds : scheduled
    const afterMidnight = row.is_after_midnight || scheduled >= 86400
    return {
      line: row.route_short_name || row.route_long_name || 'Linea',
      headsign: row.headsign || row.route_long_name || null,
      agency: row.operator_name || 'Operatore',
      mode: routeMode(row.route_type),
      time: `${secondsToClock(scheduled)}${afterMidnight ? ' +1' : ''}`,
      departure: isoFromService(serviceDate, scheduled),
      expected_at: fresh ? isoFromService(serviceDate, effective) : null,
      realtime: !!fresh,
      stale_realtime: !fresh && !!live,
      realtime_updated_at: live?.acquired_at || null,
      cancelled: !!(live && fresh && String(live.schedule_relationship || '').toUpperCase() === 'CANCELED'),
      trip_id: stop.feed_id === 'ctm' ? row.gtfs_trip_id : row.trip_id,
      gtfs_trip_id: row.gtfs_trip_id || null,
      feed_id: stop.feed_id,
    }
  })

  return {
    departures,
    realtime: { available: departures.some((dep) => dep.realtime && !dep.cancelled) },
  }
  })
}

// ---------------------------------------------------------------------------
// Percorso di una corsa (/api/trips/{feed}/{trip}/stops).
// Per il database accetta sia l'uuid interno sia il gtfs_trip_id.
// ---------------------------------------------------------------------------

const tripIdCache = new Map()

async function resolveTripUuid(gtfsTripId) {
  if (UUID_RE.test(String(gtfsTripId))) return gtfsTripId
  if (tripIdCache.has(gtfsTripId)) return tripIdCache.get(gtfsTripId)
  const rows = await restGet(
    `/trips?select=id&gtfs_trip_id=eq.${encodeURIComponent(gtfsTripId)}&limit=1`
  )
  const uuid = Array.isArray(rows) && rows[0]?.id ? rows[0].id : null
  tripIdCache.set(gtfsTripId, uuid)
  return uuid
}

export async function tripStops(feedId, tripId) {
  return cached(`trip:${feedId}:${tripId}`, API_TTL.trip, async () => {
  if (feedId === 'ctm') {
    const data = await edgeFunction('ctm-cache', `?trip=${encodeURIComponent(tripId)}`)
    const stops = (Array.isArray(data?.stops) ? data.stops : []).map((stop) => ({
      stop_id: stop.gtfs_stop_id,
      name: stop.stop_name,
      lat: stop.latitude,
      lon: stop.longitude,
      departure: secondsToClock(stop.departure_seconds),
      arrival: secondsToClock(stop.arrival_seconds),
    }))
    return { stops }
  }
  const uuid = await resolveTripUuid(tripId)
  if (!uuid) return { stops: [] }
  const rows = await rpc('trip_stop_times', { p_trip_id: uuid })
  const stops = (Array.isArray(rows) ? rows : []).map((stop) => ({
    stop_id: stop.stop_id,
    name: stop.stop_name,
    lat: stop.latitude,
    lon: stop.longitude,
    departure: secondsToClock(stop.departure_seconds),
    arrival: secondsToClock(stop.arrival_seconds),
  }))
  return { stops }
  })
}

// Geometria della corsa (shapes.txt) quando il feed la fornisce.
// Usata per disegnare il tracciato sulla mappa del viaggio selezionato.
export async function legShape(feedId, tripId) {
  if (feedId === 'ctm') return null
  // La geometria di una corsa cambia solo con un nuovo import del feed:
  // TTL lungo, chiave per corsa. Il null (feed senza geometria o errore
  // momentaneo) resta in cache solo 60 s: un errore transitorio non deve
  // bloccare la geometria per ore.
  const shapeKey = `shape:${feedId}:${tripId}`
  const hit = cacheGet(shapeKey)
  if (hit !== undefined) return structuredClone(hit)
  let points = null
  try {
    const rows = await restGet(
      `/trips?select=shape_id,operator_id&gtfs_trip_id=eq.${encodeURIComponent(tripId)}&limit=1`
    )
    const trip = Array.isArray(rows) && rows[0] ? rows[0] : null
    if (trip?.shape_id) {
      const raw = await restGet(
        `/shapes?operator_id=eq.${trip.operator_id}&gtfs_shape_id=eq.${encodeURIComponent(
          trip.shape_id
        )}&order=pt_sequence&select=latitude,longitude&limit=2000`
      )
      if (Array.isArray(raw) && raw.length >= 2) points = raw.map((p) => [p.latitude, p.longitude])
    }
  } catch {
    points = null
  }
  cacheSet(shapeKey, structuredClone(points), points ? API_TTL.shape : 60 * 1000)
  return structuredClone(points)
}

// ---------------------------------------------------------------------------
// Pianificatore (/api/journeys): RPC search_itineraries (diretti + 1 cambio,
// cluster di fermate entro 2 km a piedi).
// ---------------------------------------------------------------------------

// Risolve il punto richiesto (fermata selezionata, posizione GPS o luogo
// geocodificato) nella fermata di partenza/arrivo per il motore di ricerca.
// Restituisce { stop, walkFrom } dove walkFrom descrive il tratto a piedi
// dal punto indicato alla fermata risolta (se il punto non è una fermata).
async function resolvePointForRouting(point, role) {
  if (point?.feed_id === 'ctm' || point?.external) {
    // Fermata CTM presente nel DB: la corsa usa l'uuid, l'etichetta resta
    // quella scelta dall'utente.
    if (point?.db_stop_id) {
      return { stop: { ...point, stop_id: point.db_stop_id }, walkFrom: null }
    }
    throw new Error(
      `Le fermate CTM non sono al momento raggiungibili dal calcolo del percorso. Prova a scegliere la fermata dall'elenco dei suggerimenti.`
    )
  }
  if (point?.stop_id) return { stop: point, walkFrom: null }

  // Risolve un punto con coordinate nella fermata più vicina (entro 1,5 km)
  // restituendo anche il tratto a piedi dal punto indicato.
  const resolveNearby = async (lat, lon, label) => {
    const rows = await rpc('nearby_stops', {
      p_latitude: lat,
      p_longitude: lon,
      p_radius_m: 1500,
      p_limit: 1,
    })
    if (Array.isArray(rows) && rows[0]) {
      const stop = dbStop(rows[0])
      // conserva l'etichetta scelta dall'utente (es. "La mia posizione");
      // per le fermate CTM il calcolo usa l'uuid del DB, non il codice GTFS
      // (prima: «invalid input syntax for type uuid» partendo da un indirizzo di Cagliari)
      const resolved = { ...stop, label: label || stop.label, ...(stop.db_stop_id ? { stop_id: stop.db_stop_id } : {}) }
      return {
        stop: resolved,
        walkFrom: {
          label: label || 'Posizione indicata',
          lat,
          lon,
          stop: resolved,
          meters: Number(rows[0].distance_meters) || 0,
        },
      }
    }
    throw new Error(
      `Nessuna fermata trovata entro 1,5 km dalla ${role}. Spostati su una località più vicina a una fermata.`
    )
  }

  if (point?.lat != null && point?.lon != null) {
    return resolveNearby(point.lat, point.lon, point.label)
  }

  // Testo libero: la selezione di un suggerimento non è obbligatoria. Il testo
  // digitato viene risolto con le stesse ricerche dell'autocomplete (fermate e
  // geocodifica già in cache/coda); un risultato ambiguo non viene mai scelto
  // in silenzio.
  const freeText = typeof point?.text === 'string' ? point.text.trim() : ''
  if (freeText.length >= 2) {
    const [rawStops, rawPlaces] = await Promise.all([
      searchAllStops(freeText, 5).catch(() => []),
      geocodePlaces(freeText).catch(() => []),
    ])
    const stops = Array.isArray(rawStops) ? rawStops : []
    let places = Array.isArray(rawPlaces) ? rawPlaces : []
    // La coda "latest wins" può aver soppiantato la nostra richiesta di
    // geocodifica (es. stesso termine digitato nell'autocomplete): un secondo
    // tentativo, uno solo, dopo il rate di Nominatim usa la cache se calda o
    // riaccoda il termine. Mai più di 2 tentativi in totale.
    if (!stops.length && !places.length) {
      await new Promise((resolve) => setTimeout(resolve, 1600))
      places = await geocodePlaces(freeText).catch(() => [])
      if (!Array.isArray(places)) places = []
    }
    // Un candidato è instradabile se non è una fermata CTM dell'edge (le
    // fermate CTM del DB hanno db_stop_id). I luoghi geocodificati non hanno
    // stop_id: restano candidati e passano dal ramo lat/lon.
    const isRoutable = (item) => !(item?.feed_id === 'ctm' && !item?.db_stop_id)
    const routable = [...stops, ...places].filter(isRoutable)
    const ctmOnly = [...stops, ...places].filter(
      (item) => item?.feed_id === 'ctm' && !item?.db_stop_id
    )
    const candidates = routable
    if (!candidates.length && ctmOnly.length) {
      throw new Error(
        `Le fermate CTM non sono al momento raggiungibili dal calcolo del percorso. Prova a scegliere la fermata dall'elenco dei suggerimenti.`
      )
    }
    if (candidates.length === 1) {
      const candidate = candidates[0]
      if (candidate?.stop_id) {
        // per le CTM la corsa usa l'uuid del DB
        if (candidate?.feed_id === 'ctm') {
          return { stop: { ...candidate, stop_id: candidate.db_stop_id }, walkFrom: null }
        }
        return { stop: candidate, walkFrom: null }
      }
      if (candidate?.lat != null && candidate?.lon != null) {
        return resolveNearby(candidate.lat, candidate.lon, point.label || candidate.label)
      }
      throw new Error(
        `Non ho trovato «${freeText}». Prova a scrivere un indirizzo più completo o scegli un suggerimento.`
      )
    }
    if (candidates.length > 1) {
      const labels = candidates
        .slice(0, 3)
        .map((candidate) => candidate?.label || candidate?.subtitle || candidate?.name || '')
        .filter(Boolean)
      const detail = labels.length ? `: ${labels.join(', ')}` : ''
      throw new Error(
        `Più luoghi corrispondono a «${freeText}»${detail}. Scegline uno dall'elenco dei suggerimenti.`
      )
    }
    throw new Error(
      `Non ho trovato «${freeText}». Prova a scrivere un indirizzo più completo o scegli un suggerimento.`
    )
  }

  throw new Error(
    `Scrivi la ${role} o scegli un risultato dall'elenco dei suggerimenti.`
  )
}

// Velocità di camminata ~4,9 km/h: stima prudenziale del tempo a piedi.
const WALK_MPS = 1.35
const walkMinutes = (meters) => Math.max(1, Math.round((meters || 0) / 60 / WALK_MPS))

function shiftIso(iso, minutes) {
  const epoch = Date.parse(iso)
  if (!Number.isFinite(epoch)) return null
  return new Date(epoch + minutes * 60000).toISOString()
}

function walkShape(points) {
  const shape = []
  for (const point of points) {
    if (point && Number.isFinite(point[0]) && Number.isFinite(point[1])) {
      const last = shape[shape.length - 1]
      if (!last || last[0] !== point[0] || last[1] !== point[1]) shape.push(point)
    }
  }
  return shape.length > 1 ? shape : null
}

async function enrichLegCoordinates(itineraries, serviceDate) {
  const ids = new Set()
  for (const it of itineraries) {
    for (const leg of it.legs || []) {
      if (leg.start_stop_id) ids.add(leg.start_stop_id)
      if (leg.end_stop_id) ids.add(leg.end_stop_id)
    }
  }
  if (!ids.size) return
  const list = [...ids].slice(0, 120)
  const rows = await restGet(
    `/stops?id=in.(${list.join(',')})&select=id,latitude,longitude&limit=200`
  )
  const coords = new Map((Array.isArray(rows) ? rows : []).map((row) => [row.id, row]))
  for (const it of itineraries) {
    for (const leg of it.legs || []) {
      const from = coords.get(leg.start_stop_id)
      const to = coords.get(leg.end_stop_id)
      if (from) {
        leg.from_lat = from.latitude
        leg.from_lon = from.longitude
      }
      if (to) {
        leg.to_lat = to.latitude
        leg.to_lon = to.longitude
      }
    }
  }
}

export async function searchJourneys({ origin, destination, datetime, modes, max_transfers }) {
  const originResolved = await resolvePointForRouting(origin, 'partenza')
  const destinationResolved = await resolvePointForRouting(destination, 'destinazione')
  const originStop = originResolved.stop
  const destinationStop = destinationResolved.stop

  const when = String(datetime || localDateTimeValue())
  const serviceDate = when.slice(0, 10)
  const hours = Number(when.slice(11, 13))
  const minutes = Number(when.slice(14, 16))
  const departAfterSeconds =
    (Number.isFinite(hours) ? hours : 0) * 3600 + (Number.isFinite(minutes) ? minutes : 0) * 60

  // La RPC di routing ha statement_timeout 15 s lato DB: il timeout del
  // client resta sopra (16 s) cosi' se la query sfora arriva l'errore
  // leggibile del DB invece del generico «servizio non ha risposto».
  const data = await rpc('search_itineraries', {
    p_origin_stop_id: originStop.stop_id,
    p_destination_stop_id: destinationStop.stop_id,
    p_service_date: serviceDate,
    p_depart_after_seconds: departAfterSeconds,
    p_limit: 30,
  }, 16000)

  const allowed = new Set(Array.isArray(modes) && modes.length ? modes : ['bus', 'train', 'other'])

  let itineraries = (data?.itineraries || []).map((it) => ({
    transfers: it.type === 'two_transfer' ? 2 : it.type === 'one_transfer' ? 1 : 0,
    departure: isoFromService(serviceDate, it.depart_seconds),
    arrival: isoFromService(serviceDate, it.arrive_seconds),
    duration_minutes: Math.max(1, Math.round((it.duration_seconds || 0) / 60)),
    origin_walk_meters: it.origin_walk_meters || 0,
    dest_walk_meters: it.dest_walk_meters || 0,
    transfer_wait_seconds: it.transfer_wait_seconds || null,
    transfer_walk_meters: it.transfer_walk_meters || 0,
    transfer_walks: Array.isArray(it.transfer_walks) ? it.transfer_walks : null,
    legs: (it.legs || []).map((leg) => ({
      mode: routeMode(leg.route_type),
      line: leg.route_short_name || leg.route_long_name || '',
      agency: leg.operator_name || 'Operatore',
      headsign: leg.headsign || null,
      from: leg.from_stop_name,
      to: leg.to_stop_name,
      departure: isoFromService(serviceDate, leg.from_seconds),
      arrival: isoFromService(serviceDate, leg.to_seconds),
      feed_id: 'db',
      trip_id: leg.gtfs_trip_id,
      start_stop_id: leg.from_stop_id,
      end_stop_id: leg.to_stop_id,
    })),
  }))

  // Cambi con tratto a piedi fra corse consecutive (transfer_walks dal
  // routing, uno per cambio; 1 o 2 cambi): inserisce la gamba «A piedi».
  for (const it of itineraries) {
    const transit = it.legs || []
    if (transit.length < 2) continue
    const walks = it.transfer_walks || [it.transfer_walk_meters]
    const legs = [transit[0]]
    for (let k = 1; k < transit.length; k += 1) {
      const prev = transit[k - 1]
      const next = transit[k]
      const walkMeters = Math.round(Number(walks[k - 1]) || 0)
      if (walkMeters > 40) {
        const minutes = walkMinutes(walkMeters)
        legs.push({
          mode: 'walk',
          line: '',
          agency: 'A piedi',
          from: prev.to,
          to: next.from,
          departure: prev.arrival,
          arrival: shiftIso(prev.arrival, minutes) || next.departure,
          feed_id: null,
          trip_id: null,
          walk_meters: walkMeters,
          shape: null,
        })
      }
      legs.push(next)
    }
    it.legs = legs
  }

  // Filtri lato client: mezzi selezionati e numero massimo di cambi.
  itineraries = itineraries.filter((it) => {
    const maxT = Number.isFinite(Number(max_transfers)) ? Number(max_transfers) : 2
    if (it.transfers > maxT) return false
    const transit = it.legs.filter((leg) => leg.mode !== 'walk')
    if (!transit.length) return false
    return transit.every((leg) => allowed.has(leg.mode))
  })

  try {
    await enrichLegCoordinates(itineraries, serviceDate)
  } catch {
    // senza coordinate la mappa mostra comunque pin e descrizione testuale
  }

  // Tratti a piedi: posizione/luogo -> fermata di salita, fermata di discesa ->
  // posizione/luogo. Le coincidenze avvengono alla stessa fermata (attesa).
  for (const it of itineraries) {
    const transit = it.legs.filter((leg) => leg.mode !== 'walk')
    const first = transit[0]
    const last = transit[transit.length - 1]
    if (!first || !last) continue

    const preMeters = (originResolved.walkFrom?.meters || 0) + (it.origin_walk_meters || 0)
    if (preMeters > 40) {
      const shape = walkShape([
        originResolved.walkFrom ? [originResolved.walkFrom.lat, originResolved.walkFrom.lon] : null,
        originResolved.walkFrom ? [originResolved.walkFrom.stop.lat, originResolved.walkFrom.stop.lon] : null,
        first.from_lat != null ? [first.from_lat, first.from_lon] : null,
      ])
      const minutes = walkMinutes(preMeters)
      const leg = {
        mode: 'walk',
        line: '',
        agency: 'A piedi',
        from: originResolved.walkFrom ? originResolved.walkFrom.label : originStop.label,
        to: first.from || 'fermata di salita',
        departure: shiftIso(first.departure, -minutes),
        arrival: first.departure,
        feed_id: null,
        trip_id: null,
        walk_meters: Math.round(preMeters),
        shape,
      }
      it.legs = [leg, ...it.legs]
    }

    const postMeters = (destinationResolved.walkFrom?.meters || 0) + (it.dest_walk_meters || 0)
    if (postMeters > 40) {
      const shape = walkShape([
        last.to_lat != null ? [last.to_lat, last.to_lon] : null,
        destinationResolved.walkFrom ? [destinationResolved.walkFrom.stop.lat, destinationResolved.walkFrom.stop.lon] : null,
        destinationResolved.walkFrom ? [destinationResolved.walkFrom.lat, destinationResolved.walkFrom.lon] : null,
      ])
      const minutes = walkMinutes(postMeters)
      const leg = {
        mode: 'walk',
        line: '',
        agency: 'A piedi',
        from: last.to || 'fermata di discesa',
        to: destinationResolved.walkFrom
          ? destinationResolved.walkFrom.label
          : destinationStop.label,
        departure: last.arrival,
        arrival: shiftIso(last.arrival, minutes),
        feed_id: null,
        trip_id: null,
        walk_meters: Math.round(postMeters),
        shape,
      }
      it.legs = [...it.legs, leg]
    }

    it.transit_legs = transit.length
    const startIso = it.legs[0]?.departure
    const endIso = it.legs[it.legs.length - 1]?.arrival
    if (startIso && endIso) {
      // Orari «porta a porta»: partenza e arrivo includono i tratti a piedi,
      // così la card, il titolo dei dettagli e l'ordinamento per arrivo
      // coincidono con la timeline (prima l'arrivo escludeva la camminata finale).
      it.departure = startIso
      it.arrival = endIso
      const totalMinutes = Math.max(1, Math.round((Date.parse(endIso) - Date.parse(startIso)) / 60000))
      if (totalMinutes > it.duration_minutes) it.duration_minutes = totalMinutes
    }
    it.walk_meters_total = it.legs
      .filter((leg) => leg.mode === 'walk')
      .reduce((sum, leg) => sum + (Number(leg.walk_meters) || 0), 0)
  }

  // Tempo reale sulla prima corsa di ogni percorso (se trip_updates la copre):
  // abilita badge "Live" e orario stimato nel pianificatore.
  try {
    const firstTrips = itineraries
      .map((it) => it.legs.find((leg) => leg.mode !== 'walk'))
      .filter(Boolean)
    const liveMap = await fetchLiveUpdates(firstTrips.map((leg) => leg.trip_id))
    itineraries.forEach((it) => {
      const first = it.legs.find((leg) => leg.mode !== 'walk')
      if (!first) return
      const live = liveMap.get(first.trip_id)
      if (live) {
        const fresh = (Date.now() - (live.updated_ms || 0)) <= LIVE_FRESH_MS
        first.realtime = fresh
        first.stale_realtime = !fresh && !!live
        first.cancelled = !!(fresh && String(live.schedule_relationship || '').toUpperCase() === 'CANCELED')
        if (fresh) {
          first.expected_departure = live.delay_seconds
            ? shiftIso(first.departure, Math.round(live.delay_seconds / 60))
            : first.departure
          first.expected_at = first.expected_departure
        }
        it.realtime = { available: !!live && fresh && !first.cancelled }
      } else {
        it.realtime = { available: false }
      }
    })
  } catch {
    // senza dati di tracciamento restano gli orari programmati
  }

  return {
    itineraries,
    message: `${itineraries.length} percorsi trovati · ${origin?.label || 'partenza'} → ${
      destination?.label || 'destinazione'
    }`,
  }
}

// ---------------------------------------------------------------------------
// Linee (/api/lines/search, /api/lines/{feed}/{route}).
// Solo database: le linee CTM non sono nel DB (orari in streaming).
// ---------------------------------------------------------------------------

export async function searchLines(q, limit = 30) {
  const term = String(q || '').trim()
  if (!term) return { lines: [] }
  return cached(`lines:${term}:${limit}`, API_TTL.lines, async () => {
  const filter = `or=${encodeURIComponent(
    `(short_name.ilike.*${term}*,long_name.ilike.*${term}*)`
  )}`
  const rows = await restGet(
    `/routes?select=id,gtfs_route_id,short_name,long_name,route_type,operator_id,operators(code,name)&${filter}&order=short_name.asc.nullslast,long_name.asc.nullslast&limit=${Math.min(
      limit,
      50
    )}`
  )
  const lines = (Array.isArray(rows) ? rows : []).map((row) => ({
    feed_id: 'db',
    route_id: row.id,
    gtfs_route_id: row.gtfs_route_id,
    mode: routeMode(row.route_type),
    short_name: row.short_name,
    long_name: row.long_name,
    agency: row.operators?.name || 'Operatore',
    operator_id: row.operator_id,
  }))
  return { lines }
  })
}

// Orario della linea per direzione e giorno (Sardegna): tutte le corse attive
// quel giorno, con l'orario di partenza a ogni fermata. Solo letture pubbliche
// (trips, stop_times, stops), a blocchi per restare sotto le 1000 righe di
// PostgREST. Restituisce { date, stops:[{id,name}], trips:[{headsign,times:{stopId:secs},last}] }.
export async function lineTimetable(line, directionKey, date) {
  const key = `linett:${line?.route_id}:${directionKey}:${date}`
  return cached(key, API_TTL.lineDetail, async () => {
    const services = await rpc('active_service_ids', { p_date: date }).catch(() => [])
    const active = new Set((Array.isArray(services) ? services : [])
      .filter((row) => row.operator_id === line.operator_id).map((row) => row.gtfs_service_id))
    if (!active.size) return { date, stops: [], trips: [] }
    const rows = await restGet(`/trips?select=id,gtfs_service_id,direction_id,headsign&route_id=eq.${line.route_id}&limit=3000`)
    const trips = (Array.isArray(rows) ? rows : []).filter((t) => active.has(t.gtfs_service_id) &&
      (t.direction_id == null ? 'x' : String(t.direction_id)) === String(directionKey))
    if (!trips.length) return { date, stops: [], trips: [] }
    const chunks = []
    for (let i = 0; i < trips.length; i += 12) chunks.push(trips.slice(i, i + 12))
    const times = []
    // massimo 6 richieste alla volta
    for (let i = 0; i < chunks.length; i += 6) {
      const part = await Promise.all(chunks.slice(i, i + 6).map((c) => restGet(
        `/stop_times?select=trip_id,stop_id,stop_sequence,departure_seconds,arrival_seconds&trip_id=in.(${c.map((t) => t.id).join(',')})&order=trip_id,stop_sequence&limit=1000`,
      ).catch(() => [])))
      for (const p of part) if (Array.isArray(p)) times.push(...p)
    }
    const byTrip = new Map()
    for (const r of times) {
      if (!byTrip.has(r.trip_id)) byTrip.set(r.trip_id, [])
      byTrip.get(r.trip_id).push(r)
    }
    // ordine delle fermate: si parte dalla corsa più lunga e si inseriscono
    // le fermate delle altre dopo la loro fermata precedente
    const seqs = [...byTrip.values()].map((l) => l.sort((a, b) => a.stop_sequence - b.stop_sequence).map((r) => r.stop_id))
    seqs.sort((a, b) => b.length - a.length)
    const order = [...(seqs[0] || [])]
    for (const sq of seqs.slice(1)) {
      let prev = -1
      for (const id of sq) {
        const at = order.indexOf(id)
        if (at >= 0) { prev = at; continue }
        order.splice(prev + 1, 0, id)
        prev += 1
      }
    }
    const names = new Map()
    for (let i = 0; i < order.length; i += 80) {
      const ids = order.slice(i, i + 80)
      const st = await restGet(`/stops?id=in.(${ids.join(',')})&select=id,name&limit=200`).catch(() => [])
      for (const s of Array.isArray(st) ? st : []) names.set(s.id, s.name)
    }
    const tripInfo = new Map(trips.map((t) => [t.id, t]))
    const out = []
    for (const [tripId, list] of byTrip) {
      const t = {}
      for (const r of list) t[r.stop_id] = r.departure_seconds ?? r.arrival_seconds
      const last = list[list.length - 1]
      out.push({ headsign: tripInfo.get(tripId)?.headsign || names.get(last?.stop_id) || '', times: t, last: last?.stop_id })
    }
    return { date, stops: order.map((id) => ({ id, name: names.get(id) || 'Fermata' })), trips: out }
  })
}

// Fermata dal suo uuid nel DB (dall'elenco fermate di una linea al tabellone).
export async function stopById(id) {
  if (!UUID_RE.test(String(id))) throw new Error('Fermata non valida.')
  let rows
  try {
    rows = await restGet(`/stops?id=eq.${id}&select=id,gtfs_stop_id,name,latitude,longitude,operators(code,name)&limit=1`)
  } catch {
    rows = await restGet(`/stops?id=eq.${id}&select=id,gtfs_stop_id,name,latitude,longitude&limit=1`)
  }
  const row = Array.isArray(rows) ? rows[0] : null
  if (!row) throw new Error('Fermata non trovata.')
  const op = row.operators || {}
  // stesso formato della ricerca: CTM con tabellone via ctm-cache (gtfs_stop_id)
  return dbStop({ ...row, operator_code: op.code, operator_name: op.name })
}

// Fermata CTM dal codice GTFS (fermate di una tappa CTM nel viaggio).
export async function stopByGtfs(gtfsId, operatorCode = 'ctm') {
  const sel = 'id,gtfs_stop_id,name,latitude,longitude,operators!inner(code,name)'
  const rows = await restGet(`/stops?select=${sel}&gtfs_stop_id=eq.${encodeURIComponent(gtfsId)}&operators.code=eq.${operatorCode}&limit=1`)
  const row = Array.isArray(rows) ? rows[0] : null
  if (!row) throw new Error('Fermata non trovata.')
  return dbStop({ ...row, operator_code: row.operators?.code, operator_name: row.operators?.name })
}

// Linea di una partenza del tabellone (per aprire percorso, fermate e orari).
export async function lineFromTrip(dep) {
  const tid = dep?.trip_id
  const filter = tid && UUID_RE.test(String(tid))
    ? `id=eq.${tid}`
    : `gtfs_trip_id=eq.${encodeURIComponent(dep?.gtfs_trip_id || tid || '')}`
  const rows = await restGet(`/trips?select=routes(id,gtfs_route_id,short_name,long_name,route_type,operator_id,operators(name))&${filter}&limit=8`)
  const list = (Array.isArray(rows) ? rows : []).map((x) => x.routes).filter(Boolean)
  // lo stesso gtfs_trip_id può esistere in più gestori: si preferisce la linea col numero giusto
  const r = list.find((x) => dep?.line && (x.short_name === dep.line || x.long_name === dep.line)) || list[0]
  if (!r) throw new Error('Linea non trovata.')
  return {
    feed_id: 'db',
    route_id: r.id,
    gtfs_route_id: r.gtfs_route_id,
    mode: routeMode(r.route_type),
    short_name: r.short_name,
    long_name: r.long_name,
    agency: r.operators?.name || 'Operatore',
    operator_id: r.operator_id,
  }
}

export async function lineDetail(line) {
  const lineKey = `linedetail:${line?.feed_id || ''}:${line?.route_id || line?.id || line?.gtfs_route_id || ''}`
  return cached(lineKey, API_TTL.lineDetail, async () => {
  // Prova oggi e, se non ci sono corse attive, anche domani: alcune linee
  // non hanno servizio tutti i giorni.
  const serviceDates = [localDateString(), localDateString(new Date(Date.now() + 86400000))]
  let routeTrips = null

  for (const serviceDate of serviceDates) {
    // Servizi attivi per l'operatore della linea.
    let serviceIds = []
    try {
      const services = await rpc('active_service_ids', { p_date: serviceDate })
      serviceIds = (Array.isArray(services) ? services : [])
        .filter((row) => row.operator_id === line.operator_id)
        .map((row) => row.gtfs_service_id)
    } catch {
      serviceIds = []
    }

    // Prima si passavano solo i primi 40 service_id nella query: CTM (50),
    // Trenitalia (~220) e ATP Nuoro (~240) ne hanno molti di più in un giorno,
    // quindi per tante linee non risultava nessuna corsa («Dettagli delle
    // direzioni non disponibili»). Ora si leggono le corse della linea (max
    // ~720 per linea nei feed attuali) e si filtrano qui per servizio attivo.
    let trips = []
    if (serviceIds.length) {
      const active = new Set(serviceIds)
      if (!routeTrips) {
        const rows = await restGet(
          `/trips?select=id,gtfs_trip_id,gtfs_service_id,direction_id,headsign,shape_id,operator_id&route_id=eq.${
            line.route_id
          }&limit=3000`
        )
        routeTrips = Array.isArray(rows) ? rows : []
      }
      trips = routeTrips.filter((trip) => active.has(trip.gtfs_service_id))
    }
    if (!trips.length) continue

    // Raggruppa per direzione; per ogni direzione usa come riferimento la
    // corsa con più fermate tra le prime candidate (max 3 richieste).
    const groups = new Map()
    for (const trip of trips) {
      const key = trip.direction_id == null ? 'x' : String(trip.direction_id)
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(trip)
    }

    const directions = []
    for (const [groupKey, group] of groups) {
      let best = null
      let bestStops = []
      for (const trip of group.slice(0, 3)) {
        let stops = []
        try {
          const data = await rpc('trip_stop_times', { p_trip_id: trip.id })
          stops = (Array.isArray(data) ? data : []).map((stop) => ({
            id: stop.stop_id,
            name: stop.stop_name,
            lat: stop.latitude,
            lon: stop.longitude,
            departure: secondsToClock(stop.departure_seconds),
            arrival: secondsToClock(stop.arrival_seconds),
          }))
        } catch {
          stops = []
        }
        if (stops.length > bestStops.length) {
          best = trip
          bestStops = stops
        }
        if (bestStops.length >= 2 && (trip.headsign || bestStops.length > 30)) break
      }
      if (!best) continue
      let shape = null
      if (best.shape_id) {
        try {
          const points = await restGet(
            `/shapes?operator_id=eq.${best.operator_id}&gtfs_shape_id=eq.${encodeURIComponent(
              best.shape_id
            )}&order=pt_sequence&select=latitude,longitude&limit=2000`
          )
          if (Array.isArray(points) && points.length > 1) {
            shape = points.map((p) => [p.latitude, p.longitude])
          }
        } catch {
          shape = null
        }
      }
      const headsign =
        best.headsign ||
        bestStops[bestStops.length - 1]?.name ||
        line.long_name ||
        `Direzione ${directions.length + 1}`
      directions.push({ key: groupKey, headsign, stops: bestStops, shape })
    }

    if (directions.length) {
      return {
        line: {
          short_name: line.short_name,
          long_name: line.long_name,
          agency: line.agency,
        },
        directions,
        service_date: serviceDate,
      }
    }
  }

  return {
    line: {
      short_name: line.short_name,
      long_name: line.long_name,
      agency: line.agency,
    },
    directions: [],
    service_date: serviceDates[0],
  }
  })
}

// ---------------------------------------------------------------------------
// Account (Supabase Auth, email + password) e preferiti sincronizzati
// (tabella user_favorites, RLS: ogni utente vede solo i propri).
// Senza account i preferiti restano su questo dispositivo (localStorage).
// ---------------------------------------------------------------------------

const SESSION_KEY = 'tes:session'

export function storedSession() {
  try {
    const session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null')
    return session && session.access_token ? session : null
  } catch {
    return null
  }
}

export function storeSession(session) {
  if (!session?.access_token) return
  localStorage.setItem(
    SESSION_KEY,
    JSON.stringify({
      access_token: session.access_token,
      refresh_token: session.refresh_token || null,
      user: session.user || null,
      expires_at: session.expires_at || null,
    })
  )
}

export function clearSession() {
  localStorage.removeItem(SESSION_KEY)
}

async function authFetch(url, options = {}, timeoutMs = 12000, retried = false) {
  const session = storedSession()
  if (!session) throw new Error('Non sei connesso: accedi per usare i preferiti sincronizzati.')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      ...options,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        apikey: ANON_KEY,
        Authorization: `Bearer ${session.access_token}`,
        ...(options.headers || {}),
      },
      signal: controller.signal,
    })
    // token scaduto: prova il refresh una sola volta, poi riprova
    if (response.status === 401 && session.refresh_token && !retried) {
      const refreshed = await refreshSession()
      if (refreshed) {
        return authFetch(url, options, timeoutMs, true)
      }
    }
    let data = null
    try {
      data = await response.json()
    } catch {
      data = null
    }
    if (!response.ok) {
      throw new Error(data?.msg || data?.error_description || data?.message || 'Non è stato possibile completare l’operazione.')
    }
    return data
  } finally {
    clearTimeout(timer)
  }
}

export async function refreshSession() {
  const session = storedSession()
  if (!session?.refresh_token) {
    clearSession()
    return null
  }
  try {
    const response = await fetch(`${AUTH_BASE}/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ANON_KEY },
      body: JSON.stringify({ refresh_token: session.refresh_token }),
    })
    const data = await response.json()
    if (!response.ok || !data?.access_token) throw new Error('sessione scaduta')
    storeSession(data)
    return data
  } catch {
    clearSession()
    return null
  }
}

const AUTH_ERRORS = {
  invalid_credentials: 'Email o password non corretti.',
  user_not_found: 'Email o password non corretti.',
  email_exists: 'Esiste già un account con questa email.',
  user_already_exists: 'Esiste già un account con questa email.',
  weak_password: 'La password è troppo debole: usa almeno 8 caratteri.',
  email_not_confirmed: 'Conferma l’account dal link ricevuto via email prima di accedere.',
  over_request_rate_limit: 'Troppe richieste: attendi qualche secondo e riprova.',
  same_password: 'La nuova password deve essere diversa dalla precedente.',
  over_email_send_rate_limit: 'Abbiamo appena inviato una email a questo indirizzo: attendi un minuto e riprova.',
  email_address_invalid: 'Questo indirizzo email non è valido.',
}

function friendlyAuthError(error, data) {
  const code = data?.error_code || data?.error || data?.msg
  for (const [key, message] of Object.entries(AUTH_ERRORS)) {
    if (String(code).includes(key)) return message
  }
  return error?.message || 'Operazione non riuscita.'
}

export async function signUp(email, password) {
  let response
  try {
    response = await fetchJson(`${AUTH_BASE}/signup?redirect_to=${encodeURIComponent(authRedirectUrl())}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: String(email).trim(), password }),
    })
  } catch (error) {
    throw new Error(friendlyAuthError(error, error?.data))
  }
  // se la conferma email è attiva non arriva una sessione: l'utente deve
  // confermare dalla email prima di accedere.
  if (response?.access_token) storeSession(response)
  return response
}

export async function signInWithPassword(email, password) {
  let data
  try {
    data = await fetchJson(`${AUTH_BASE}/token?grant_type=password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: String(email).trim(), password }),
    })
  } catch (error) {
    throw new Error(friendlyAuthError(error, error?.data))
  }
  if (!data?.access_token) throw new Error('Accesso non riuscito.')
  storeSession(data)
  return data
}

// --- recupero password e link ricevuti via email -------------------------
// I link delle mail portano al sito con ?token_hash=…&type=… (modelli in
// supabase/templates) oppure, con i modelli predefiniti di Supabase, con
// #access_token=…&type=recovery. Qui si gestiscono entrambi.

function authRedirectUrl() {
  return `${location.origin}/`
}

export async function requestPasswordReset(email) {
  const url = `${AUTH_BASE}/recover?redirect_to=${encodeURIComponent(authRedirectUrl())}`
  try {
    await fetchJson(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: String(email).trim() }),
    })
  } catch (error) {
    throw new Error(friendlyAuthError(error, error?.data))
  }
}

export async function updatePassword(password) {
  let data
  try {
    data = await authFetch(`${AUTH_BASE}/user`, {
      method: 'PUT',
      body: JSON.stringify({ password }),
    })
  } catch (error) {
    const message = String(error?.message || '')
    if (/different from the old/i.test(message)) throw new Error(AUTH_ERRORS.same_password)
    if (/at least|weak|characters/i.test(message)) throw new Error(AUTH_ERRORS.weak_password)
    if (/non sei connesso|jwt|expired|session/i.test(message)) {
      throw new Error('Il link è scaduto: chiedi un nuovo link da «Password dimenticata?».')
    }
    throw new Error(message || 'Non è stato possibile salvare la password.')
  }
  const session = storedSession()
  if (session && data?.email) storeSession({ ...session, user: data })
  return data
}

async function fetchUser(accessToken) {
  try {
    const response = await fetch(`${AUTH_BASE}/user`, {
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${accessToken}` },
    })
    return response.ok ? await response.json() : null
  } catch {
    return null
  }
}

const LINK_TYPES = new Set(['recovery', 'signup', 'email', 'invite', 'magiclink', 'email_change'])

/**
 * Legge un eventuale link di autenticazione nell'indirizzo, lo verifica,
 * salva la sessione e pulisce l'indirizzo.
 * Restituisce null se non c'è nessun link, altrimenti { type, ok, error }.
 */
export async function consumeAuthRedirect() {
  const query = new URLSearchParams(location.search)
  const hash = new URLSearchParams(location.hash.replace(/^#/, ''))
  const tokenHash = query.get('token_hash')
  const queryType = query.get('type')
  const hashType = hash.get('type')
  const hashError = hash.get('error_description') || hash.get('error') || query.get('error_description')
  const hasLink = (tokenHash && queryType) || hash.get('access_token') || hashError
  if (!hasLink) return null

  const clean = () => {
    ;['token_hash', 'type', 'error', 'error_code', 'error_description'].forEach((k) => query.delete(k))
    const qs = query.toString()
    history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}`)
  }

  if (hashError) {
    clean()
    const expired = /expired|invalid/i.test(hashError) || hash.get('error_code') === 'otp_expired'
    return { type: hashType || queryType || null, ok: false, error: expired
      ? 'Il link è scaduto o è già stato usato. Chiedine uno nuovo.'
      : 'Il link non è valido. Chiedine uno nuovo.' }
  }

  if (hash.get('access_token')) {
    const session = {
      access_token: hash.get('access_token'),
      refresh_token: hash.get('refresh_token'),
      expires_at: Number(hash.get('expires_at')) || null,
      user: null,
    }
    // via subito il token dall'indirizzo (cronologia, schermate condivise), poi
    // si entra solo se Supabase lo riconosce
    clean()
    session.user = await fetchUser(session.access_token)
    if (!session.user) return { type: hashType || 'signup', ok: false, error: 'Il link non è valido. Chiedine uno nuovo.' }
    storeSession(session)
    return { type: hashType || 'signup', ok: true }
  }

  const type = LINK_TYPES.has(queryType) ? queryType : 'email'
  try {
    const data = await fetchJson(`${AUTH_BASE}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: type === 'signup' ? 'email' : type, token_hash: tokenHash }),
    })
    if (data?.access_token) storeSession(data)
    clean()
    return { type, ok: true }
  } catch (error) {
    clean()
    return { type, ok: false, error: 'Il link è scaduto o è già stato usato. Chiedine uno nuovo.' }
  }
}

export async function signOut() {
  try {
    await authFetch(`${AUTH_BASE}/logout`, { method: 'POST' })
  } catch {
    // la sessione locale viene comunque rimossa
  }
  clearSession()
}

// --- preferiti lato server ---------------------------------------------
// mapping tipo locale -> tipo user_favorites ('stop' | 'route' | 'itinerary')

const FAVORITE_TYPE = { stop: 'stop', line: 'route', journey: 'itinerary' }

export function favoriteRowFor(item) {
  const favoriteType = FAVORITE_TYPE[item.type]
  if (!favoriteType) return null
  let targetId = null
  if (item.type === 'stop' && item.stop?.feed_id === 'db') targetId = item.stop.stop_id
  if (item.type === 'line') targetId = item.line?.route_id || null
  return {
    favorite_type: favoriteType,
    target_id: targetId,
    label: item.label || '',
    payload: { item },
  }
}

export async function listFavoritesServer() {
  const rows = await authFetch(`${REST_BASE}/user_favorites?select=*&order=created_at.asc`)
  return Array.isArray(rows) ? rows : []
}

export async function insertFavoriteServer(item) {
  const row = favoriteRowFor(item)
  if (!row) return null
  return authFetch(`${REST_BASE}/user_favorites`, {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(row),
  })
}

export async function deleteFavoriteServer(rowId) {
  return authFetch(`${REST_BASE}/user_favorites?id=eq.${encodeURIComponent(rowId)}`, {
    method: 'DELETE',
  })
}
