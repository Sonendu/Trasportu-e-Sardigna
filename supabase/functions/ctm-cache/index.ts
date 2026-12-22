// Edge Function: ctm-cache
// Serve i dati CTM Cagliari (3M di orari, troppo grandi per il database)
// da un indice binario statico pubblicato su Cloudflare Pages.
// L'indice resta in memoria dell'isolato: nessun dato nel database.
//
// Endpoint (GET, query params):
//   ?q=<termine>&limit=10                      ricerca fermate CTM
//   ?stop=<gtfs_stop_id>&date=YYYY-MM-DD
//      &after=<secondi>&limit=20              prossime partenze
//   ?trip=<gtfs_trip_id>                       percorso della corsa
//
// Deploy:
//   npx supabase functions deploy ctm-cache --remote=jmnwhdshmcfhhvitktjq --yes

const INDEX_URL =
  Deno.env.get('CTM_INDEX_URL') ??
  'https://trasportu-e-sardigna.pages.dev/ctm-index.bin.gz'
const OPERATOR = { code: 'ctm_cagliari', name: 'CTM Cagliari' }

type Index = {
  dv: DataView
  nStops: number
  nRoutes: number
  nServices: number
  nTrips: number
  strings: string[]
  stopsOff: number
  routesOff: number
  servicesOff: number
  exceptionsOff: number
  tripsOff: number
  stopIdxOff: number
  stopEntriesOff: number
  tripIdxOff: number
  tripEntriesOff: number
  stopIdMap: Map<string, number>
  tripIdMap: Map<string, number>
  exceptionMap: Map<number, number> // svcIdx * 1e9 + yyyymmdd -> exType
  loadedAt: number
}

let IDX: Index | null = null
let loading: Promise<Index> | null = null

async function loadIndex(): Promise<Index> {
  if (IDX) return IDX
  if (!loading) {
    loading = (async () => {
      const res = await fetch(INDEX_URL)
      if (!res.ok) throw new Error(`impossibile scaricare l'indice CTM: ${res.status}`)
      const gz = new Uint8Array(await res.arrayBuffer())
      const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))
      const buf = await new Response(stream).arrayBuffer()
      const dv = new DataView(buf)

      if (dv.getUint32(0, true) !== 0x31494354) throw new Error('indice CTM non valido') // 'TCI1'
      const nStops = dv.getUint32(16, true)
      const nRoutes = dv.getUint32(20, true)
      const nServices = dv.getUint32(24, true)
      const nTrips = dv.getUint32(28, true)
      const nStopEntries = dv.getUint32(32, true)
      const nTripEntries = dv.getUint32(36, true)
      const nExceptions = dv.getUint32(40, true)

      // stringhe
      const nStrings = dv.getUint32(44, true)
      const strings: string[] = new Array(nStrings)
      let p = 48
      const dec = new TextDecoder()
      for (let i = 0; i < nStrings; i++) {
        const len = dv.getUint16(p, true)
        strings[i] = dec.decode(new Uint8Array(buf, p + 2, len))
        p += 2 + len
      }

      const stopsOff = p
      const routesOff = stopsOff + nStops * 16
      const servicesOff = routesOff + nRoutes * 16
      const exceptionsOff = servicesOff + nServices * 16
      const tripsOff = exceptionsOff + nExceptions * 12
      const stopIdxOff = tripsOff + nTrips * 16
      const stopEntriesOff = stopIdxOff + nStops * 8
      const tripIdxOff = stopEntriesOff + nStopEntries * 8
      const tripEntriesOff = tripIdxOff + nTrips * 8

      const stopIdMap = new Map<string, number>()
      for (let i = 0; i < nStops; i++) {
        const gtfsId = strings[dv.getUint32(stopsOff + i * 16 + 4, true)]
        stopIdMap.set(gtfsId, i)
      }
      const tripIdMap = new Map<string, number>()
      for (let i = 0; i < nTrips; i++) {
        const tid = strings[dv.getUint32(tripsOff + i * 16 + 12, true)]
        tripIdMap.set(tid, i)
      }
      const exceptionMap = new Map<number, number>()
      for (let i = 0; i < nExceptions; i++) {
        const e = exceptionsOff + i * 12
        const svc = dv.getUint32(e, true)
        const date = dv.getUint32(e + 4, true)
        const ex = dv.getUint8(e + 8)
        exceptionMap.set(svc * 1e9 + date, ex)
      }

      IDX = {
        dv, nStops, nRoutes, nServices, nTrips, strings,
        stopsOff, routesOff, servicesOff, exceptionsOff, tripsOff,
        stopIdxOff, stopEntriesOff, tripIdxOff, tripEntriesOff,
        stopIdMap, tripIdMap, exceptionMap,
        loadedAt: Date.now(),
      }
      return IDX
    })().finally(() => { loading = null }) // dopo un errore si riprova, non resta bloccata
  }
  return loading
}

// servizio attivo nella data? (calendar + eccezioni GTFS)
function serviceActive(idx: Index, svcIdx: number, yyyymmdd: number, isodow: number): boolean {
  const s = idx.servicesOff + svcIdx * 16
  const mask = idx.dv.getUint8(s + 4)
  const start = idx.dv.getUint32(s + 8, true)
  const end = idx.dv.getUint32(s + 12, true)
  const ex = idx.exceptionMap.get(svcIdx * 1e9 + yyyymmdd)
  if (ex === 2) return false
  if (ex === 1) return true
  if (yyyymmdd < start || yyyymmdd > end) return false
  return (mask & (1 << (isodow - 1))) !== 0
}

function stopInfo(idx: Index, i: number) {
  const o = idx.stopsOff + i * 16
  return {
    name: idx.strings[idx.dv.getUint32(o, true)],
    gtfsId: idx.strings[idx.dv.getUint32(o + 4, true)],
    lat: idx.dv.getFloat32(o + 8, true),
    lon: idx.dv.getFloat32(o + 12, true),
  }
}

// CORS completo: il frontend chiama la funzione dal browser con gli header
// apikey/authorization, quindi il browser invia prima una richiesta OPTIONS
// (preflight). Senza Allow-Headers/Allow-Methods il browser blocca la
// chiamata («Failed to fetch») anche se la funzione risponde 200 a curl.
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, accept',
  'Access-Control-Max-Age': '86400',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=60',
    },
  })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS })
  }
  if (req.method !== 'GET') return json({ error: 'metodo non consentito' }, 405)
  const url = new URL(req.url)
  try {
    const idx = await loadIndex()
    const dv = idx.dv

    // ---- ricerca fermate -----------------------------------------------
    const q = url.searchParams.get('q')
    if (q) {
      const limit = Math.min(parseInt(url.searchParams.get('limit') ?? '10', 10) || 10, 30)
      const term = q.trim().toLowerCase()
      const matches: Array<{ pos: number; len: number; i: number }> = []
      for (let i = 0; i < idx.nStops; i++) {
        const name = dv.getUint32(idx.stopsOff + i * 16, true)
        const lower = idx.strings[name].toLowerCase()
        const pos = lower.indexOf(term)
        if (pos >= 0) matches.push({ pos, len: lower.length, i })
      }
      matches.sort((a, b) => a.pos - b.pos || a.len - b.len)
      const stops = matches.slice(0, limit).map(({ i }) => {
        const info = stopInfo(idx, i)
        return {
          id: `ctm:${info.gtfsId}`,
          gtfs_stop_id: info.gtfsId,
          name: info.name,
          latitude: info.lat,
          longitude: info.lon,
          operator_code: OPERATOR.code,
          operator_name: OPERATOR.name,
          external: true,
        }
      })
      return json({ stops })
    }

    // ---- prossime partenze ---------------------------------------------
    const stopId = url.searchParams.get('stop')
    if (stopId) {
      const si = idx.stopIdMap.get(stopId)
      if (si === undefined) return json({ error: 'fermata CTM non trovata' }, 404)
      const dateStr = url.searchParams.get('date') ?? new Date().toISOString().slice(0, 10)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return json({ error: 'data non valida (AAAA-MM-GG)' }, 400)
      const [y, m, d] = dateStr.split('-').map(Number)
      const yyyymmdd = y * 10000 + m * 100 + d
      const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
      const isodow = dow === 0 ? 7 : dow
      const after = parseInt(url.searchParams.get('after') ?? '0', 10) || 0
      const limit = Math.min(parseInt(url.searchParams.get('limit') ?? '20', 10) || 20, 100)

      const idxOff = idx.stopIdxOff + si * 8
      const offset = dv.getUint32(idxOff, true)
      const count = dv.getUint32(idxOff + 4, true)

      const departures = []
      for (let e = 0; e < count && departures.length < limit; e++) {
        const entry = idx.stopEntriesOff + (offset + e) * 8
        const dep = dv.getUint32(entry, true)
        const tripIdx = dv.getUint32(entry + 4, true)
        if (dep < after) continue
        const t = idx.tripsOff + tripIdx * 16
        const routeIdx = dv.getUint32(t, true)
        const svcIdx = dv.getUint32(t + 4, true)
        if (!serviceActive(idx, svcIdx, yyyymmdd, isodow)) continue
        const r = idx.routesOff + routeIdx * 16
        const headsign = idx.strings[dv.getUint32(t + 8, true)] || null
        departures.push({
          gtfs_trip_id: idx.strings[dv.getUint32(t + 12, true)],
          headsign,
          route_short_name: idx.strings[dv.getUint32(r, true)] || null,
          route_long_name: idx.strings[dv.getUint32(r + 4, true)] || null,
          route_type: dv.getUint8(r + 12),
          route_color: idx.strings[dv.getUint32(r + 8, true)] || null,
          operator_code: OPERATOR.code,
          operator_name: OPERATOR.name,
          departure_seconds: dep,
          is_after_midnight: dep >= 86400,
          external: true,
        })
      }
      return json({ departures })
    }

    // ---- percorso della corsa -------------------------------------------
    const tripId = url.searchParams.get('trip')
    if (tripId) {
      const ti = idx.tripIdMap.get(tripId)
      if (ti === undefined) return json({ error: 'corsa CTM non trovata' }, 404)
      const idxOff = idx.tripIdxOff + ti * 8
      const offset = dv.getUint32(idxOff, true)
      const count = dv.getUint32(idxOff + 4, true)
      const stops = []
      for (let e = 0; e < count; e++) {
        const entry = idx.tripEntriesOff + (offset + e) * 12
        const stopIdx = dv.getUint32(entry, true)
        const info = stopInfo(idx, stopIdx)
        stops.push({
          stop_sequence: dv.getUint16(entry + 8, true),
          stop_name: info.name,
          gtfs_stop_id: info.gtfsId,
          latitude: info.lat,
          longitude: info.lon,
          departure_seconds: dv.getUint32(entry + 4, true),
          arrival_seconds: dv.getUint32(entry + 4, true),
        })
      }
      return json({ stops })
    }

    return json({ error: 'parametro richiesto: q | stop | trip' }, 400)
  } catch (err) {
    console.error(err)
    return json({ error: 'errore interno' }, 500)
  }
})
