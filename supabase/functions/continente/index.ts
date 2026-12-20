// Edge Function: continente
// Sezione «Viaggia in continente» (per ora Roma). Nessun dato nel database:
//  - orario: indice compatto costruito ogni notte da GitHub Actions
//    (workflow continente-index) e pubblicato come asset della release
//    «continente-<città>»; resta in memoria dell'isolato;
//  - tempo reale: feed GTFS-Realtime del gestore (Roma Mobilità), letti con
//    cache di 20 s, mai inventati: senza previsione valida si mostra l'orario.
//
// Endpoint (GET): ?city=roma&op=<operazione>
//   meta                                   info città, validità, stato live
//   search&q=<testo>                       fermate per nome o numero palina
//   nearby&lat=&lon=&radius=600            fermate vicine
//   stops&bbox=minLon,minLat,maxLon,maxLat fermate nel riquadro (mappa)
//   stop&id=<stop_id>&minutes=120          tabellone arrivi (programmati + live)
//   trip&id=<trip_id>[&date=YYYYMMDD]      fermate della corsa e posizione mezzo
//   lines[&q=<testo>]                      linee
//   line&id=<route_id>                     percorso per direzione + mezzi live
//   timetable&id=<route_id>&dir=0&stop=<stop_id>[&date=YYYYMMDD] orario della linea
//   vehicles&bbox=...                      mezzi live nel riquadro
//   alerts                                 avvisi del gestore
//   plan&from=lat,lon&to=lat,lon[&time=epoch] soluzioni di viaggio da A a B
//
// Deploy: npx supabase functions deploy continente --project-ref jayhcjuufgmtxrtpxwop

import {
  alertsFor, lineDetail, lineTimetable, meta, nearbyStops, parseIndex, Realtime, searchLines, searchStops,
  stopBoard, stopsInBbox, tripDetail, vehiclesInBbox,
} from './core.ts'
import type { CityIndex } from './core.ts'
import { plan } from './router.ts'

const CITIES = ['roma', 'torino', 'milano', 'berlino']
const INDEX_URL = (city: string) =>
  (Deno.env.get('CONTINENTE_INDEX_BASE') ??
    'https://github.com/Sonendu/Trasportu-e-Sardigna/releases/download/continente-{city}/{city}-index.bin.gz')
    .replaceAll('{city}', city)
const INDEX_TTL_MS = 3 * 3600_000

type CityState = { ix: CityIndex; rt: Realtime }
const cities = new Map<string, CityState>()
const loading = new Map<string, Promise<CityState>>()

async function fetchBytes(url: string): Promise<Uint8Array> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 15_000)
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'trasportuesardigna.it' } })
    if (!res.ok) throw new Error(`HTTP ${res.status} da ${new URL(url).host}`)
    return new Uint8Array(await res.arrayBuffer())
  } finally {
    clearTimeout(timer)
  }
}

async function loadCity(city: string): Promise<CityState> {
  const gz = await fetchBytes(INDEX_URL(city))
  const stream = new Blob([gz as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))
  const ix = parseIndex(await new Response(stream).arrayBuffer())
  const prev = cities.get(city)
  const rt = new Realtime(ix, fetchBytes)
  if (prev) rt.state = { ...prev.rt.state, tuByTrip: new Map(), rtOnlyByStop: new Map(), fetchedAt: {} }
  const st = { ix, rt }
  cities.set(city, st)
  return st
}

async function getCity(city: string): Promise<CityState> {
  const cur = cities.get(city)
  if (cur && Date.now() - cur.ix.loadedAt < INDEX_TTL_MS) return cur
  let p = loading.get(city)
  if (!p) {
    p = loadCity(city).finally(() => loading.delete(city))
    loading.set(city, p)
  }
  if (cur) {
    p.catch(() => {}) // indice vecchio ancora valido: aggiornamento in background
    return cur
  }
  return p
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, accept',
  'Access-Control-Max-Age': '86400',
}

function json(body: unknown, status = 200, maxAge = 0) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
    },
  })
}

function bboxParam(v: string | null): number[] | null {
  const b = (v ?? '').split(',').map(Number)
  if (b.length !== 4 || b.some((x) => !Number.isFinite(x))) return null
  if ((b[2] - b[0]) * (b[3] - b[1]) > 0.25) return null // riquadro troppo grande
  return b
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS })
  if (req.method !== 'GET') return json({ error: 'metodo non consentito' }, 405)
  const url = new URL(req.url)
  const q = url.searchParams
  const city = (q.get('city') ?? 'roma').toLowerCase()
  if (!CITIES.includes(city)) return json({ error: 'città non disponibile' }, 404)
  const op = q.get('op') ?? 'meta'
  let st: CityState
  try {
    st = await getCity(city)
  } catch (e) {
    return json({ error: 'orario della città non disponibile al momento', detail: String((e as Error).message || e) }, 503)
  }
  const { ix, rt } = st
  const now = Math.floor(Date.now() / 1000)
  try {
    switch (op) {
      case 'meta':
        await rt.refresh(['trip_updates'])
        return json(meta(ix, rt, now))
      case 'search':
        return json({ stops: searchStops(ix, q.get('q') ?? '', Math.min(Number(q.get('limit')) || 15, 40)) }, 200, 300)
      case 'nearby': {
        const lat = Number(q.get('lat')), lon = Number(q.get('lon'))
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return json({ error: 'lat e lon obbligatori' }, 400)
        const radius = Math.min(Math.max(Number(q.get('radius')) || 600, 100), 3000)
        return json({ stops: nearbyStops(ix, lat, lon, radius, 30) })
      }
      case 'stops': {
        const b = bboxParam(q.get('bbox'))
        if (!b) return json({ error: 'bbox non valido o troppo grande' }, 400)
        return json({ stops: stopsInBbox(ix, b) }, 200, 300)
      }
      case 'stop': {
        await rt.refresh(['trip_updates', 'vehicle_positions', 'alerts'])
        const board = stopBoard(ix, rt, q.get('id') ?? '', now, { minutes: Number(q.get('minutes')) || 120 })
        return board ? json(board) : json({ error: 'fermata non trovata' }, 404)
      }
      case 'trip': {
        await rt.refresh(['trip_updates', 'vehicle_positions'])
        const t = tripDetail(ix, rt, q.get('id') ?? '', q.get('date'), now)
        return t ? json(t) : json({ error: 'corsa non trovata' }, 404)
      }
      case 'lines':
        return json({ lines: searchLines(ix, q.get('q') ?? '', 500) }, 200, 300)
      case 'line': {
        await rt.refresh(['trip_updates', 'vehicle_positions', 'alerts'])
        const l = lineDetail(ix, rt, q.get('id') ?? '', now)
        return l ? json(l) : json({ error: 'linea non trovata' }, 404)
      }
      case 'timetable': {
        const date = q.get('date')
        if (date && !/^\d{8}$/.test(date)) return json({ error: 'data non valida (AAAAMMGG)' }, 400)
        const t = lineTimetable(ix, q.get('id') ?? '', Number(q.get('dir')) || 0, q.get('stop'), date, now)
        if (!t) return json({ error: 'linea o fermata non trovata' }, 404)
        if ('error' in t) return json(t, 400)
        return json(t, 200, 300)
      }
      case 'vehicles': {
        const b = bboxParam(q.get('bbox'))
        if (!b) return json({ error: 'bbox non valido o troppo grande' }, 400)
        await rt.refresh(['vehicle_positions', 'trip_updates'])
        return json({ vehicles: vehiclesInBbox(ix, rt, b, now), realtime: rt.status(now) })
      }
      case 'plan': {
        const f = (q.get('from') ?? '').split(',').map(Number), t = (q.get('to') ?? '').split(',').map(Number)
        if (f.length !== 2 || t.length !== 2 || [...f, ...t].some((x) => !Number.isFinite(x))) return json({ error: 'partenza e arrivo obbligatori (lat,lon)' }, 400)
        const time = Number(q.get('time')) || now
        if (Math.abs(time - now) > 7 * 86400) return json({ error: 'si possono cercare viaggi solo nei prossimi 7 giorni' }, 400)
        await rt.refresh(['trip_updates', 'vehicle_positions'])
        return json(plan(ix, rt, { fromLat: f[0], fromLon: f[1], toLat: t[0], toLon: t[1], time }))
      }
      case 'alerts':
        await rt.refresh(['alerts'])
        return json({ alerts: alertsFor(ix, rt, now), realtime: rt.status(now) })
      default:
        return json({ error: 'operazione sconosciuta' }, 400)
    }
  } catch (e) {
    console.error(e)
    return json({ error: 'errore interno' }, 500)
  }
})
