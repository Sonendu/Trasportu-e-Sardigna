// «Viaggia in continente»: adattatore verso l'Edge Function «continente»
// (orari compatti + tempo reale del gestore). Nessun dato nel database.

import { FUNCTIONS_BASE, ANON_KEY } from './config.js'
import { geocodeInCity } from './api.js'

// Città disponibili. Per aggiungerne una: voce qui + importer/continente.json
// + CITIES nell'Edge Function.
// stati, nell'ordine in cui compaiono nella scelta della città
const ITALIA = { id: 'it', name: 'Italia', flag: '🇮🇹' }
const GERMANIA = { id: 'de', name: 'Germania', flag: '🇩🇪' }

export const CITIES = [
  {
    id: 'roma',
    name: 'Roma',
    region: 'Lazio',
    country: ITALIA,
    colors: { bg: '#8a1538', fg: '#f6c344' }, // stemma di Roma: amaranto e oro
    operators: 'ATAC · Roma TPL · Metro',
    center: [41.8986, 12.4769],
    viewbox: '12.20,42.10,12.75,41.65', // lon sx, lat alto, lon dx, lat basso (indirizzi)
    // esempi nei campi di ricerca
    examples: { from: 'Es. La mia posizione, Termini, via del Corso 10', to: 'Es. Colosseo, San Pietro, Piazza Navona', stop: 'Es. Termini oppure 70101', line: 'Es. 64, 8, Metro A' },
    source: { name: 'Roma Servizi per la Mobilità', url: 'https://romamobilita.it/it/tecnologie/open-data' },
    // treni regionali: attribuzione richiesta dalla licenza CC BY 4.0 (vale anche se il server non la restituisce)
    extraSources: [{ id: 'trenitalia', page: 'https://github.com/deryclem/trenitalia-gtfs', attribution: 'orari Trenitalia dal Punto di accesso nazionale, conversione GTFS di Clément Desouche (CC BY 4.0)' }],
  },
  {
    id: 'torino',
    name: 'Torino',
    region: 'Piemonte',
    country: ITALIA,
    colors: { bg: '#1d4e9e', fg: '#f3c13a' }, // stemma di Torino: azzurro, toro d'oro
    operators: 'GTT · Metro · Trenitalia',
    center: [45.0703, 7.6869],
    viewbox: '7.50,45.17,7.82,44.97',
    examples: { from: 'Es. La mia posizione, Porta Nuova, via Roma 20', to: 'Es. Mole Antonelliana, Lingotto, Piazza Castello', stop: 'Es. Porta Nuova oppure Porta Susa', line: 'Es. 4, 15, M1' },
    // licenza GTT: citare la fonte con link a gtt.to.it; vietato l'uso commerciale senza autorizzazione scritta
    source: { name: 'GTT S.p.A. – Gruppo Torinese Trasporti', url: 'https://www.gtt.to.it' },
    extraSources: [{ id: 'trenitalia', page: 'https://github.com/deryclem/trenitalia-gtfs', attribution: 'orari Trenitalia dal Punto di accesso nazionale, conversione GTFS di Clément Desouche (CC BY 4.0)' }],
  },
  {
    id: 'milano',
    name: 'Milano',
    region: 'Lombardia',
    country: ITALIA,
    colors: { bg: '#c8102e', fg: '#ffffff' }, // stemma di Milano: croce rossa in campo bianco
    operators: 'ATM · Metro',
    center: [45.4642, 9.19],
    viewbox: '9.04,45.56,9.32,45.38',
    examples: { from: 'Es. La mia posizione, Cadorna, corso Buenos Aires 10', to: 'Es. Duomo, Navigli, Stazione Centrale', stop: 'Es. Duomo oppure Loreto', line: 'Es. M1, 90, 3' },
    // nessun tempo reale aperto: solo orari programmati (mai inventare il live)
    realtime: false,
    source: { name: 'Comune di Milano – orari ATM (CC BY 4.0)', url: 'https://dati.comune.milano.it/dataset/ds929-orari-del-trasporto-pubblico-locale-nel-comune-di-milano-in-formato-gtfs' },
  },
  {
    id: 'berlino',
    name: 'Berlino',
    region: 'Berlino',
    country: GERMANIA,
    colors: { bg: '#1f1f1f', fg: '#ffffff' }, // stemma di Berlino: orso nero in campo bianco
    operators: 'BVG · S-Bahn · VBB',
    center: [52.52, 13.405],
    viewbox: '13.08,52.68,13.77,52.33',
    examples: { from: 'Es. La mia posizione, Alexanderplatz, Unter den Linden 1', to: 'Es. Brandenburger Tor, Hauptbahnhof, East Side Gallery', stop: 'Es. Alexanderplatz oppure Zoologischer Garten', line: 'Es. U2, S7, M10, 100' },
    source: { name: 'VBB Verkehrsverbund Berlin-Brandenburg (CC BY 4.0)', url: 'https://unternehmen.vbb.de/digitale-services/datensaetze/' },
  }
]

const HEADERS = { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` }

async function call(city, op, params = {}, { signal } = {}) {
  const qs = new URLSearchParams({ city, op })
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') qs.set(k, String(v))
  let res
  try {
    res = await fetch(`${FUNCTIONS_BASE}/continente?${qs}`, { headers: HEADERS, signal })
  } catch (e) {
    if (e?.name === 'AbortError') throw e
    throw new Error('Connessione non disponibile. Controlla la rete e riprova.')
  }
  let body = null
  try { body = await res.json() } catch { /* corpo non JSON */ }
  if (!res.ok) throw new Error(body?.error || `Servizio non disponibile (${res.status})`)
  return body
}

const bboxOf = (b) => [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((x) => x.toFixed(5)).join(',')

export const continenteApi = {
  meta: (city) => call(city, 'meta'),
  search: (city, q, opts) => call(city, 'search', { q }, opts).then((r) => r.stops || []),
  // coordinate arrotondate a ~10 m: bastano per fermate e percorsi e riducono il dettaglio inviato
  nearby: (city, lat, lon, radius = 700) => call(city, 'nearby', { lat: +lat.toFixed(4), lon: +lon.toFixed(4), radius }).then((r) => r.stops || []),
  stopsInBounds: (city, bounds) => call(city, 'stops', { bbox: bboxOf(bounds) }).then((r) => r.stops || []),
  board: (city, id, minutes = 120) => call(city, 'stop', { id, minutes }),
  trip: (city, id, date) => call(city, 'trip', { id, date }),
  lines: (city, q = '') => call(city, 'lines', { q }).then((r) => r.lines || []),
  line: (city, id) => call(city, 'line', { id }),
  timetable: (city, id, dir, stop, date) => call(city, 'timetable', { id, dir, stop, date: date.replaceAll('-', '') }),
  vehiclesInBounds: (city, bounds) => call(city, 'vehicles', { bbox: bboxOf(bounds) }),
  alerts: (city) => call(city, 'alerts'),
  plan: (city, from, to, time) => call(city, 'plan', { from: `${from.lat.toFixed(4)},${from.lon.toFixed(4)}`, to: `${to.lat.toFixed(4)},${to.lon.toFixed(4)}`, time }),
  geocode: (city, term) => { const c = CITIES.find((x) => x.id === city) || CITIES[0]; return geocodeInCity(term, c.viewbox, city, c.country?.id || 'it') },
}
