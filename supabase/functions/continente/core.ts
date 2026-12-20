// Logica della sezione «Viaggia in continente»: indice orari (vedi
// importer/build_city_index.py) + feed GTFS-Realtime del gestore.
// Nessuna dipendenza da Deno: gira anche in Node per i test.

import { decodeFeed } from './gtfsrt.ts'
import type { Alert, Feed, TripUpdate, Vehicle } from './gtfsrt.ts'

// ---------------------------------------------------------------------------
// Indice
// ---------------------------------------------------------------------------

type Section = { type: string; offset: number; count: number }

export type Header = {
  version: number
  city: string
  name: string
  region: string
  center: [number, number] | null
  operators: string
  built_at: string
  base_date: string
  days: number
  tz: string
  rt: { trip_updates?: string; vehicle_positions?: string; alerts?: string }
  source_name: string
  source_page: string
  license_url: string
  extra_sources?: { id: string; source_name: string; source_page: string; license_url: string; attribution: string }[]
  counts: Record<string, number>
  sections: Record<string, Section>
}

export type CityIndex = {
  h: Header
  strings: string[]
  stopId: Uint32Array; stopCode: Uint32Array; stopName: Uint32Array
  stopLat: Float32Array; stopLon: Float32Array; stopWheel: Uint8Array
  routeId: Uint32Array; routeShort: Uint32Array; routeLong: Uint32Array; routeAgency: Uint32Array
  routeType: Uint16Array; routeColor: Uint32Array; routeText: Uint32Array
  svcMask: Uint32Array
  // percorsi (linea, direzione, destinazione, fermate) e profili orari
  spRoute: Uint32Array; spDir: Uint8Array; spHead: Uint32Array
  spSoff: Uint32Array; spScount: Uint32Array; spPoff: Uint32Array; spPcount: Uint32Array
  spStop: Uint32Array
  prToff: Uint32Array; prTripoff: Uint32Array; prTripcount: Uint32Array; prTime: Int32Array
  tripStart: Int32Array; tripSvc: Uint32Array; tripIdStr: Uint32Array
  // derivati al caricamento
  tripProf: Uint32Array
  prSpat: Uint32Array
  stopIdMap: Map<string, number>
  routeIdMap: Map<string, number>
  tripIdMap: Map<string, number>
  stopPatOff: Uint32Array // n_stops + 1
  stopPatPairs: Uint32Array // coppie (percorso, posizione)
  stopRoutes: Map<number, number[]>
  stopSearch: string[] // nome normalizzato
  baseNoonUtc: number // epoch (s) di base_date alle 12:00 UTC (riferimento calendario)
  loadedAt: number
}

const NO_COLOR = 0xffffffff

export function parseIndex(buf: ArrayBuffer): CityIndex {
  const dv = new DataView(buf)
  const magic = String.fromCharCode(...new Uint8Array(buf, 0, 4))
  if (magic !== 'CIX1') throw new Error('indice città non valido')
  const hlen = dv.getUint32(4, true)
  const h: Header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hlen)))
  const body = 8 + hlen
  const sec = (name: string) => {
    const s = h.sections[name]
    if (!s) throw new Error(`sezione mancante: ${name}`)
    const o = body + s.offset
    switch (s.type) {
      case 'u8': return new Uint8Array(buf, o, s.count)
      case 'u16': return new Uint16Array(buf, o, s.count)
      case 'u32': return new Uint32Array(buf, o, s.count)
      case 'i32': return new Int32Array(buf, o, s.count)
      case 'f32': return new Float32Array(buf, o, s.count)
      case 'json': return JSON.parse(new TextDecoder().decode(new Uint8Array(buf, o, s.count)))
    }
    throw new Error(`tipo sezione sconosciuto: ${s.type}`)
  }
  const ix = {
    h,
    strings: sec('strings') as string[],
    stopId: sec('stop_id'), stopCode: sec('stop_code'), stopName: sec('stop_name'),
    stopLat: sec('stop_lat'), stopLon: sec('stop_lon'), stopWheel: sec('stop_wheel'),
    routeId: sec('route_id'), routeShort: sec('route_short'), routeLong: sec('route_long'),
    routeAgency: sec('route_agency'), routeType: sec('route_type'),
    routeColor: sec('route_color'), routeText: sec('route_text'),
    svcMask: sec('svc_mask'),
    spRoute: sec('sp_route'), spDir: sec('sp_dir'), spHead: sec('sp_head'),
    spSoff: sec('sp_soff'), spScount: sec('sp_scount'), spPoff: sec('sp_poff'), spPcount: sec('sp_pcount'),
    spStop: sec('sp_stop'),
    prToff: sec('pr_toff'), prTripoff: sec('pr_tripoff'), prTripcount: sec('pr_tripcount'), prTime: sec('pr_time'),
    tripStart: sec('trip_start'), tripSvc: sec('trip_svc'), tripIdStr: sec('trip_id'),
  } as unknown as CityIndex

  const S = ix.strings
  const nStops = ix.stopId.length, nPat = ix.spRoute.length, nTrips = ix.tripStart.length
  ix.stopIdMap = new Map()
  for (let i = 0; i < nStops; i++) ix.stopIdMap.set(S[ix.stopId[i]], i)
  ix.routeIdMap = new Map()
  for (let i = 0; i < ix.routeId.length; i++) ix.routeIdMap.set(S[ix.routeId[i]], i)
  ix.tripProf = new Uint32Array(nTrips)
  ix.prSpat = new Uint32Array(ix.prToff.length)
  ix.tripIdMap = new Map()
  for (let p = 0; p < nPat; p++) {
    for (let pr = ix.spPoff[p]; pr < ix.spPoff[p] + ix.spPcount[p]; pr++) ix.prSpat[pr] = p
  }
  for (let pr = 0; pr < ix.prToff.length; pr++) {
    const a = ix.prTripoff[pr], n = ix.prTripcount[pr]
    for (let t = a; t < a + n; t++) ix.tripProf[t] = pr
  }
  for (let t = 0; t < nTrips; t++) ix.tripIdMap.set(S[ix.tripIdStr[t]], t)

  // fermata -> (modello, posizione): conteggio, poi riempimento
  const cnt = new Uint32Array(nStops + 1)
  for (let i = 0; i < ix.spStop.length; i++) cnt[ix.spStop[i] + 1]++
  for (let i = 0; i < nStops; i++) cnt[i + 1] += cnt[i]
  ix.stopPatOff = cnt
  const fill = cnt.slice(0, nStops)
  ix.stopPatPairs = new Uint32Array(ix.spStop.length * 2)
  ix.stopRoutes = new Map()
  for (let p = 0; p < nPat; p++) {
    const a = ix.spSoff[p], n = ix.spScount[p]
    for (let k = 0; k < n; k++) {
      const s = ix.spStop[a + k]
      const at = fill[s]++
      ix.stopPatPairs[at * 2] = p
      ix.stopPatPairs[at * 2 + 1] = k
      if (k < n - 1) {
        const list = ix.stopRoutes.get(s)
        const r = ix.spRoute[p]
        if (!list) ix.stopRoutes.set(s, [r])
        else if (!list.includes(r)) list.push(r)
      }
    }
  }
  ix.stopSearch = new Array(nStops)
  for (let i = 0; i < nStops; i++) ix.stopSearch[i] = norm(S[ix.stopName[i]])
  const b = h.base_date
  ix.baseNoonUtc = Date.UTC(+b.slice(0, 4), +b.slice(4, 6) - 1, +b.slice(6, 8), 12) / 1000
  ix.loadedAt = Date.now()
  return ix
}

export function norm(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim()
}

// ---------------------------------------------------------------------------
// Tempo: giorni di servizio in Europe/Rome
// ---------------------------------------------------------------------------

const romeFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

function romeParts(epochS: number) {
  const o: Record<string, number> = {}
  for (const p of romeFmt.formatToParts(new Date(epochS * 1000))) {
    if (p.type !== 'literal') o[p.type] = Number(p.value)
  }
  return o as { year: number; month: number; day: number; hour: number; minute: number; second: number }
}

// Epoch della «mezzanotte di servizio» GTFS (mezzogiorno meno 12 h) di un giorno
export function serviceMidnight(y: number, m: number, d: number): number {
  const guess = Date.UTC(y, m - 1, d, 12) / 1000
  const p = romeParts(guess)
  const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000 - guess
  return guess - offset - 43200
}

type Day = { idx: number; date: string; midnight: number }

function dayInfo(ix: CityIndex, idx: number): Day {
  const t = ix.baseNoonUtc + idx * 86400
  const d = new Date(t * 1000)
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, dd = d.getUTCDate()
  return {
    idx,
    date: `${y}${String(m).padStart(2, '0')}${String(dd).padStart(2, '0')}`,
    midnight: serviceMidnight(y, m, dd),
  }
}

function todayIdx(ix: CityIndex, now: number): number {
  const p = romeParts(now)
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, 12) / 1000 - ix.baseNoonUtc) / 86400)
}

function active(ix: CityIndex, trip: number, dayIdx: number): boolean {
  if (dayIdx < 0 || dayIdx >= ix.h.days || dayIdx > 31) return false
  return ((ix.svcMask[ix.tripSvc[trip]] >>> dayIdx) & 1) === 1
}

// ---------------------------------------------------------------------------
// Realtime: cache dei feed (TTL breve, una sola richiesta alla volta)
// ---------------------------------------------------------------------------

export type RtState = {
  tu: Feed<TripUpdate> | null
  vp: Feed<Vehicle> | null
  al: Feed<Alert> | null
  tuByTrip: Map<string, TripUpdate>
  rtOnlyByStop: Map<string, Array<[TripUpdate, number]>>
  vpByTrip: Map<string, Vehicle>
  vpByVehicle: Map<string, Vehicle>
  errors: Record<string, string>
  fetchedAt: Record<string, number>
}

type Fetcher = (url: string) => Promise<Uint8Array>

const RT_TTL_MS = 20_000
const RT_STALE_S = 300 // oltre 5 minuti il dato live non è più affidabile

export class Realtime {
  ix: CityIndex
  fetcher: Fetcher
  state: RtState
  private inflight: Record<string, Promise<void> | undefined> = {}
  constructor(ix: CityIndex, fetcher: Fetcher) {
    this.ix = ix
    this.fetcher = fetcher
    this.state = {
      tu: null, vp: null, al: null, tuByTrip: new Map(), rtOnlyByStop: new Map(),
      vpByTrip: new Map(), vpByVehicle: new Map(), errors: {}, fetchedAt: {},
    }
  }

  async refresh(kinds: Array<'trip_updates' | 'vehicle_positions' | 'alerts'>): Promise<void> {
    await Promise.all(kinds.map((k) => this.refreshOne(k)))
  }

  private refreshOne(kind: 'trip_updates' | 'vehicle_positions' | 'alerts'): Promise<void> {
    const url = this.ix.h.rt?.[kind]
    if (!url) return Promise.resolve()
    const last = this.state.fetchedAt[kind] || 0
    if (Date.now() - last < RT_TTL_MS) return Promise.resolve()
    if (this.inflight[kind]) return this.inflight[kind]!
    const p = (async () => {
      try {
        const buf = await this.fetcher(url)
        if (kind === 'trip_updates') this.setTripUpdates(decodeFeed(buf, 'trip_updates'))
        else if (kind === 'vehicle_positions') this.setVehicles(decodeFeed(buf, 'vehicle_positions'))
        else this.state.al = decodeFeed(buf, 'alerts')
        delete this.state.errors[kind]
      } catch (e) {
        this.state.errors[kind] = String((e as Error)?.message || e).slice(0, 200)
      } finally {
        // anche in errore: niente raffiche di richieste verso il gestore
        this.state.fetchedAt[kind] = Date.now()
        this.inflight[kind] = undefined
      }
    })()
    this.inflight[kind] = p
    return p
  }

  setTripUpdates(feed: Feed<TripUpdate>): void {
    const byTrip = new Map<string, TripUpdate>()
    const rtOnly = new Map<string, Array<[TripUpdate, number]>>()
    for (const u of feed.items) {
      if (!u.tripId) continue
      byTrip.set(u.tripId, u)
      if (!this.ix.tripIdMap.has(u.tripId)) {
        u.stus.forEach((s, i) => {
          if (!s.stopId) return
          const list = rtOnly.get(s.stopId)
          if (list) list.push([u, i])
          else rtOnly.set(s.stopId, [[u, i]])
        })
      }
    }
    this.state.tu = feed
    this.state.tuByTrip = byTrip
    this.state.rtOnlyByStop = rtOnly
  }

  setVehicles(feed: Feed<Vehicle>): void {
    const byTrip = new Map<string, Vehicle>(), byVeh = new Map<string, Vehicle>()
    for (const v of feed.items) {
      if (!Number.isFinite(v.lat) || !Number.isFinite(v.lon)) continue
      if (v.tripId) byTrip.set(v.tripId, v)
      if (v.id) byVeh.set(v.id, v)
    }
    this.state.vp = feed
    this.state.vpByTrip = byTrip
    this.state.vpByVehicle = byVeh
  }

  status(now: number) {
    const f = (feed: Feed<unknown> | null, kind: string) => {
      const ts = feed?.timestamp || 0
      const age = ts ? Math.max(0, now - ts) : null
      return {
        available: !!feed && !!ts && (age as number) <= RT_STALE_S,
        feed_timestamp: ts || null,
        age_s: age,
        error: this.state.errors[kind] || null,
      }
    }
    return {
      trip_updates: f(this.state.tu, 'trip_updates'),
      vehicle_positions: f(this.state.vp, 'vehicle_positions'),
      alerts: f(this.state.al, 'alerts'),
    }
  }
}

// ---------------------------------------------------------------------------
// Serializzazione
// ---------------------------------------------------------------------------

const hex = (c: number) => (c === NO_COLOR ? null : '#' + c.toString(16).padStart(6, '0').toUpperCase())

const MODE: Record<number, string> = { 0: 'tram', 1: 'metro', 2: 'treno', 3: 'bus', 4: 'traghetto', 5: 'tram', 6: 'funivia', 7: 'funicolare', 11: 'filobus', 12: 'monorotaia' }

export function routeJson(ix: CityIndex, r: number) {
  const S = ix.strings, t = ix.routeType[r]
  const mode = MODE[t] ?? (t >= 100 && t < 200 ? 'treno' : t >= 400 && t < 500 ? 'metro' : t >= 900 && t < 1000 ? 'tram' : t === 800 ? 'filobus' : t >= 1000 && t < 1300 ? 'traghetto' : t === 1400 ? 'funicolare' : 'bus')
  return {
    id: S[ix.routeId[r]],
    short: S[ix.routeShort[r]] || S[ix.routeLong[r]],
    long: S[ix.routeLong[r]],
    type: t,
    mode,
    color: hex(ix.routeColor[r]),
    text_color: hex(ix.routeText[r]),
    agency: S[ix.routeAgency[r]],
  }
}

function routeShortList(ix: CityIndex, s: number) {
  const rs = ix.stopRoutes.get(s) || []
  return rs.map((r) => ({ short: ix.strings[ix.routeShort[r]] || ix.strings[ix.routeLong[r]], mode: routeJson(ix, r).mode, color: hex(ix.routeColor[r]), text_color: hex(ix.routeText[r]) }))
    .sort((a, b) => a.short.localeCompare(b.short, 'it', { numeric: true }))
}

export function stopJson(ix: CityIndex, s: number, withLines = true) {
  const S = ix.strings
  const o: Record<string, unknown> = {
    id: S[ix.stopId[s]],
    code: S[ix.stopCode[s]] || null,
    name: S[ix.stopName[s]],
    lat: Math.round(ix.stopLat[s] * 1e6) / 1e6,
    lon: Math.round(ix.stopLon[s] * 1e6) / 1e6,
    wheelchair: ix.stopWheel[s] === 1 ? true : ix.stopWheel[s] === 2 ? false : null,
  }
  if (withLines) o.lines = routeShortList(ix, s)
  return o
}

export function occupancyJson(status: number | null | undefined, pct?: number | null) {
  if (status == null && pct == null) return null
  const labels: Record<number, [number, string]> = {
    0: [1, 'Vuoto'],
    1: [1, 'Molti posti liberi'],
    2: [2, 'Pochi posti a sedere'],
    3: [2, 'Solo posti in piedi'],
    4: [3, 'Molto affollato'],
    5: [3, 'Pieno'],
    6: [3, 'Non accetta passeggeri'],
  }
  if (status != null && labels[status]) {
    const [level, label] = labels[status]
    return { level, label, status, pct: pct ?? null }
  }
  if (pct != null && pct >= 0) {
    const level = pct < 40 ? 1 : pct < 80 ? 2 : 3
    return { level, label: `${pct}% di occupazione`, status: status ?? null, pct }
  }
  return null // 7 NO_DATA, 8 NOT_BOARDABLE o valori sconosciuti
}

function vehicleJson(v: Vehicle | undefined, now: number) {
  if (!v) return null
  return {
    id: v.id || null,
    label: v.label || v.id || null,
    lat: Math.round(v.lat * 1e6) / 1e6,
    lon: Math.round(v.lon * 1e6) / 1e6,
    bearing: v.bearing,
    status: v.status === 1 ? 'alla fermata' : v.status === 0 ? 'in arrivo alla fermata' : v.status === 2 ? 'in viaggio' : null,
    stop_id: v.stopId || null,
    updated_at: v.timestamp || null,
    age_s: v.timestamp ? Math.max(0, now - v.timestamp) : null,
    occupancy: occupancyJson(v.occupancy, v.occupancyPct),
  }
}

// ---------------------------------------------------------------------------
// Ricerca fermate e linee
// ---------------------------------------------------------------------------

export function searchStops(ix: CityIndex, q: string, limit = 15) {
  const nq = norm(q)
  if (!nq) return []
  const words = nq.split(' ')
  const S = ix.strings
  const scored: Array<[number, number]> = []
  for (let s = 0; s < ix.stopName.length; s++) {
    const code = S[ix.stopCode[s]], id = S[ix.stopId[s]]
    if (nq === code || nq === norm(id)) {
      scored.push([0, s])
      continue
    }
    const name = ix.stopSearch[s]
    if (!words.every((w) => name.includes(w))) continue
    const score = name === nq ? 1 : name.startsWith(nq) ? 2 : (' ' + name).includes(' ' + words[0]) ? 3 : 4
    scored.push([score, s])
  }
  // pochi risultati: si cercano anche nomi scritti con errori («termni», «san pitro»)
  if (scored.length < Math.min(limit, 5) && nq.length >= 3) {
    const have = new Set(scored.map(([, s]) => s))
    const last = words.length - 1
    for (let s = 0; s < ix.stopName.length; s++) {
      if (have.has(s)) continue
      const toks = ix.stopSearch[s].split(' ')
      let total = 0
      const ok = words.every((w, i) => {
        const max = w.length >= 8 ? 2 : w.length >= 4 ? 1 : 0
        let best = 9
        for (const t of toks) {
          if (i === last && t.startsWith(w)) { best = 0; break }
          if (!max) continue
          const full = editDistance(w, t, max)
          const pre = i === last && w.length >= 4 && t.length > w.length ? editDistance(w, t.slice(0, w.length), 1) : 9
          const d = Math.min(full <= max ? full : 9, pre <= 1 ? pre : 9)
          if (d < best) best = d
        }
        total += best
        return best < 9
      })
      if (ok && total > 0) scored.push([5 + total, s])
    }
    scored.sort((a, b) => a[0] - b[0] || ix.stopSearch[a[1]].localeCompare(ix.stopSearch[b[1]]))
  }
  return scored.slice(0, limit).map(([, s]) => stopJson(ix, s))
}

// distanza di Damerau-Levenshtein con uscita anticipata oltre «max»
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev2: number[] | null = null
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1)
      cur[j] = v
      if (v < rowMin) rowMin = v
    }
    if (rowMin > max) return max + 1
    prev2 = prev
    prev = cur
  }
  return prev[b.length]
}

function haversine(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371000, toR = Math.PI / 180
  const dLat = (lat2 - lat1) * toR, dLon = (lon2 - lon1) * toR
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}

export function nearbyStops(ix: CityIndex, lat: number, lon: number, radius = 600, limit = 25) {
  const out: Array<[number, number]> = []
  const dLat = radius / 111320, dLon = radius / (111320 * Math.cos(lat * Math.PI / 180))
  for (let s = 0; s < ix.stopLat.length; s++) {
    const a = ix.stopLat[s], b = ix.stopLon[s]
    if (Math.abs(a - lat) > dLat || Math.abs(b - lon) > dLon) continue
    const d = haversine(lat, lon, a, b)
    if (d <= radius && ix.stopRoutes.has(s)) out.push([d, s])
  }
  out.sort((x, y) => x[0] - y[0])
  return out.slice(0, limit).map(([d, s]) => ({ ...stopJson(ix, s), distance_m: Math.round(d) }))
}

export function stopsInBbox(ix: CityIndex, bbox: number[], limit = 400) {
  const [minLon, minLat, maxLon, maxLat] = bbox
  const out = []
  for (let s = 0; s < ix.stopLat.length && out.length < limit; s++) {
    const a = ix.stopLat[s], b = ix.stopLon[s]
    if (a >= minLat && a <= maxLat && b >= minLon && b <= maxLon && ix.stopRoutes.has(s)) out.push(stopJson(ix, s, false))
  }
  return out
}

export function searchLines(ix: CityIndex, q: string, limit = 60) {
  const nq = norm(q)
  const S = ix.strings
  const out: Array<[number, number]> = []
  for (let r = 0; r < ix.routeId.length; r++) {
    const short = norm(S[ix.routeShort[r]]), long = norm(S[ix.routeLong[r]])
    if (!nq) out.push([1, r])
    else if (short === nq) out.push([0, r])
    else if (short.startsWith(nq)) out.push([1, r])
    else if (long.includes(nq)) out.push([2, r])
  }
  out.sort((a, b) => a[0] - b[0] || S[ix.routeShort[a[1]]].localeCompare(S[ix.routeShort[b[1]]], 'it', { numeric: true }))
  return out.slice(0, limit).map(([, r]) => routeJson(ix, r))
}

// ---------------------------------------------------------------------------
// Tabellone: orario programmato + previsioni live
// ---------------------------------------------------------------------------

function lowerBound(arr: Int32Array, from: number, to: number, value: number) {
  let lo = from, hi = to
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (arr[mid] < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

function headsignOf(ix: CityIndex, p: number) {
  const h = ix.strings[ix.spHead[p]]
  if (h) return h
  const last = ix.spStop[ix.spSoff[p] + ix.spScount[p] - 1]
  return ix.strings[ix.stopName[last]]
}

type Live = { status: string; expected: number | null; delay: number | null; occupancy: number | null; passed: boolean }

// Previsione live per la fermata in posizione «pos» del percorso p (profilo pr)
function liveFor(ix: CityIndex, tu: TripUpdate | undefined, p: number, pr: number, pos: number, scheduled: number, day: Day, rtOk: boolean): Live {
  const none: Live = { status: 'scheduled', expected: null, delay: null, occupancy: null, passed: false }
  if (!tu) return none
  if (tu.startDate && tu.startDate !== day.date) return none
  if (tu.cancelled) return { ...none, status: 'cancelled' }
  if (!rtOk) return { ...none, status: 'stale' }
  const soff = ix.spSoff[p], n = ix.spScount[p], toff = ix.prToff[pr]
  const stopIdAt = (k: number) => ix.strings[ix.stopId[ix.spStop[soff + k]]]
  // posizione nel modello di ogni aggiornamento (per stop_id, con l'ordine)
  let best: { s: TripUpdate['stus'][number]; k: number } | null = null
  let minK = Infinity
  let cursor = 0
  for (const s of tu.stus) {
    let k = -1
    for (let j = cursor; j < n; j++) if (stopIdAt(j) === s.stopId) { k = j; break }
    if (k < 0) continue
    cursor = k
    if (k < minK) minK = k
    if (k === pos) { best = { s, k }; break }
    if (k < pos) best = { s, k } // ultimo aggiornamento prima della mia fermata
    else break
  }
  if (best && best.k === pos) {
    const s = best.s
    if (s.skipped) return { ...none, status: 'skipped' }
    if (s.noData) return none
    const t = s.dep ?? s.arr
    const d = s.depDelay ?? s.arrDelay
    const expected = t ?? (d != null ? scheduled + d : null)
    if (expected == null) return none
    return { status: 'live', expected, delay: expected - scheduled, occupancy: s.occupancy, passed: false }
  }
  if (tu.stus.length && minK !== Infinity && minK > pos) {
    // il gestore aggiorna solo fermate successive: il mezzo è già passato
    return { ...none, passed: true }
  }
  let d: number | null = null
  if (best) {
    const s = best.s
    d = s.depDelay ?? s.arrDelay
    if (d == null && (s.dep ?? s.arr) != null) {
      const k = best.k
      const tripSched = scheduled - ix.prTime[toff + pos] + ix.prTime[toff + k]
      d = (s.dep ?? s.arr)! - tripSched
    }
  } else if (tu.delay != null) d = tu.delay
  if (d == null) return none
  return { status: 'live', expected: scheduled + d, delay: d, occupancy: null, passed: false }
}

export function stopBoard(ix: CityIndex, rt: Realtime | null, stopKey: string, now: number, opts: { minutes?: number; limit?: number } = {}) {
  const s = ix.stopIdMap.get(stopKey)
  if (s == null) return null
  const minutes = Math.min(opts.minutes ?? 120, 360)
  const limit = Math.min(opts.limit ?? 80, 200)
  const rtStatus = rt?.status(now)
  const rtOk = !!rtStatus?.trip_updates.available
  const S = ix.strings
  const ti = todayIdx(ix, now)
  const days = [dayInfo(ix, ti - 1), dayInfo(ix, ti)]
  const from = now - 120, to = now + minutes * 60
  type Row = { trip: number; p: number; pr: number; pos: number; day: Day; sched: number }
  const rows: Row[] = []
  for (let i = ix.stopPatOff[s]; i < ix.stopPatOff[s + 1]; i++) {
    const p = ix.stopPatPairs[i * 2], pos = ix.stopPatPairs[i * 2 + 1]
    if (pos === ix.spScount[p] - 1) continue // capolinea d'arrivo: nessuna partenza
    for (let pr = ix.spPoff[p]; pr < ix.spPoff[p] + ix.spPcount[p]; pr++) {
      const off = ix.prTime[ix.prToff[pr] + pos]
      const t0 = ix.prTripoff[pr], t1 = t0 + ix.prTripcount[pr]
      for (const day of days) {
        // anticipo di 30 min sul limite inferiore: i ritardi live possono rientrare nella finestra
        const lo = from - 1800 - day.midnight - off, hi = to - day.midnight - off
        for (let t = lowerBound(ix.tripStart, t0, t1, lo); t < t1 && ix.tripStart[t] <= hi; t++) {
          if (!active(ix, t, day.idx)) continue
          rows.push({ trip: t, p, pr, pos, day, sched: day.midnight + ix.tripStart[t] + off })
        }
      }
    }
  }
  const out = []
  for (const r of rows) {
    const tripId = S[ix.tripIdStr[r.trip]]
    const tu = rt?.state.tuByTrip.get(tripId)
    const live = liveFor(ix, tu, r.p, r.pr, r.pos, r.sched, r.day, rtOk)
    if (live.passed) continue
    const when = live.expected ?? r.sched
    if (when < from || when > to) continue
    const veh = rt?.state.vpByTrip.get(tripId) ?? (tu?.vehicleId ? rt?.state.vpByVehicle.get(tu.vehicleId) : undefined)
    const v = vehicleJson(veh, now)
    if (v && !v.occupancy && live.occupancy != null) v.occupancy = occupancyJson(live.occupancy)
    out.push({
      trip_id: tripId,
      service_date: r.day.date,
      route: routeJson(ix, ix.spRoute[r.p]),
      direction: ix.spDir[r.p],
      headsign: headsignOf(ix, r.p),
      scheduled: r.sched,
      expected: live.expected,
      delay_s: live.delay,
      status: live.status,
      first_stop: r.pos === 0,
      vehicle: v,
      occupancy: v?.occupancy ?? occupancyJson(live.occupancy),
    })
  }
  // corse presenti solo nel live (aggiunte o non ancora nell'orario pubblicato)
  if (rtOk) {
    for (const [tu, i] of rt!.state.rtOnlyByStop.get(stopKey) || []) {
      const st = tu.stus[i]
      const t = st.dep ?? st.arr
      if (t == null || t < from || t > to || tu.cancelled || st.skipped) continue
      const r = ix.routeIdMap.get(tu.routeId)
      const lastStop = tu.stus[tu.stus.length - 1]?.stopId
      const ls = lastStop != null ? ix.stopIdMap.get(lastStop) : undefined
      const veh = rt!.state.vpByTrip.get(tu.tripId)
      const v = vehicleJson(veh, now)
      out.push({
        trip_id: tu.tripId,
        service_date: tu.startDate || null,
        route: r != null ? routeJson(ix, r) : { id: tu.routeId, short: tu.routeId, long: '', type: 3, mode: 'bus', color: null, text_color: null, agency: '' },
        direction: null,
        headsign: ls != null ? S[ix.stopName[ls]] : 'Corsa aggiuntiva',
        scheduled: null,
        expected: t,
        delay_s: null,
        status: 'live',
        first_stop: i === 0,
        rt_only: true,
        vehicle: v,
        occupancy: v?.occupancy ?? occupancyJson(st.occupancy),
      })
    }
  }
  out.sort((a, b) => ((a.expected ?? a.scheduled)! - (b.expected ?? b.scheduled)!))
  const routesHere = new Set((ix.stopRoutes.get(s) || []).map((r) => S[ix.routeId[r]]))
  return {
    stop: stopJson(ix, s),
    now,
    realtime: rtStatus ?? null,
    departures: out.slice(0, limit),
    alerts: rt ? alertsFor(ix, rt, now, { stops: new Set([stopKey]), routes: routesHere }) : [],
  }
}

// ---------------------------------------------------------------------------
// Corsa: fermate con orari (programmati + live) e posizione del mezzo
// ---------------------------------------------------------------------------

export function tripDetail(ix: CityIndex, rt: Realtime | null, tripId: string, date: string | null, now: number) {
  const t = ix.tripIdMap.get(tripId)
  if (t == null) return null
  const pr = ix.tripProf[t], p = ix.prSpat[pr]
  const soff = ix.spSoff[p], n = ix.spScount[p], toff = ix.prToff[pr]
  const ti = todayIdx(ix, now)
  let day: Day | null = null
  if (date) {
    for (let k = -1; k <= 1; k++) if (dayInfo(ix, ti + k).date === date) day = dayInfo(ix, ti + k)
  }
  if (!day) {
    // il giorno di servizio in cui la corsa è attiva più vicino ad adesso
    let bestD = Infinity
    for (const k of [ti - 1, ti, ti + 1]) {
      if (!active(ix, t, k)) continue
      const d = dayInfo(ix, k)
      const end = d.midnight + ix.tripStart[t] + ix.prTime[toff + n - 1]
      const start = d.midnight + ix.tripStart[t]
      const dist = now < start ? start - now : now > end ? now - end : 0
      if (dist < bestD) { bestD = dist; day = d }
    }
  }
  if (!day) day = dayInfo(ix, ti)
  const rtStatus = rt?.status(now)
  const rtOk = !!rtStatus?.trip_updates.available
  const tu = rt?.state.tuByTrip.get(tripId)
  const veh = rt?.state.vpByTrip.get(tripId) ?? (tu?.vehicleId ? rt?.state.vpByVehicle.get(tu.vehicleId) : undefined)
  const stops = []
  for (let k = 0; k < n; k++) {
    const s = ix.spStop[soff + k]
    const sched = day.midnight + ix.tripStart[t] + ix.prTime[toff + k]
    const live = liveFor(ix, tu, p, pr, k, sched, day, rtOk)
    stops.push({
      ...stopJson(ix, s, false),
      sequence: k + 1,
      scheduled: sched,
      expected: live.expected,
      delay_s: live.delay,
      status: live.status,
      passed: live.passed || (live.expected ?? sched) < now - 60,
    })
  }
  const v = vehicleJson(veh, now)
  return {
    trip_id: tripId,
    service_date: day.date,
    route: routeJson(ix, ix.spRoute[p]),
    direction: ix.spDir[p],
    headsign: headsignOf(ix, p),
    cancelled: !!tu?.cancelled && (!tu.startDate || tu.startDate === day.date),
    realtime: rtStatus ?? null,
    vehicle: v,
    occupancy: v?.occupancy ?? null,
    stops,
  }
}

// ---------------------------------------------------------------------------
// Linea: percorso per direzione + mezzi in servizio
// ---------------------------------------------------------------------------

export function lineDetail(ix: CityIndex, rt: Realtime | null, routeKey: string, now: number) {
  const r = ix.routeIdMap.get(routeKey)
  if (r == null) return null
  const S = ix.strings
  const ti = todayIdx(ix, now)
  // modello rappresentativo per direzione: quello con più corse oggi
  const best = new Map<number, [number, number]>()
  for (let p = 0; p < ix.spRoute.length; p++) {
    if (ix.spRoute[p] !== r) continue
    let today = 0, total = 0
    for (let pr = ix.spPoff[p]; pr < ix.spPoff[p] + ix.spPcount[p]; pr++) {
      const a = ix.prTripoff[pr], n = ix.prTripcount[pr]
      total += n
      for (let t = a; t < a + n; t++) if (active(ix, t, ti)) today++
    }
    const score = today * 1000 + total / 1000 + ix.spScount[p] / 1e6
    const cur = best.get(ix.spDir[p])
    if (!cur || score > cur[1]) best.set(ix.spDir[p], [p, score])
  }
  const directions = [...best.entries()].sort((a, b) => a[0] - b[0]).map(([dir, [p]]) => {
    const stops = []
    for (let k = 0; k < ix.spScount[p]; k++) stops.push(stopJson(ix, ix.spStop[ix.spSoff[p] + k], false))
    return { direction: dir, headsign: headsignOf(ix, p), stops }
  })
  const vehicles = []
  const rtStatus = rt?.status(now)
  if (rt?.state.vp) {
    for (const v of rt.state.vp.items) {
      let match = v.routeId === routeKey
      let dir = v.directionId
      if (!match && v.tripId) {
        const t = ix.tripIdMap.get(v.tripId)
        if (t != null && ix.spRoute[ix.prSpat[ix.tripProf[t]]] === r) match = true
      }
      if (!match) continue
      if (dir == null && v.tripId) {
        const t = ix.tripIdMap.get(v.tripId)
        if (t != null) dir = ix.spDir[ix.prSpat[ix.tripProf[t]]]
      }
      const tu = v.tripId ? rt.state.tuByTrip.get(v.tripId) : undefined
      vehicles.push({ trip_id: v.tripId || null, direction: dir, delay_s: tu?.delay ?? null, ...vehicleJson(v, now) })
    }
  }
  return {
    route: routeJson(ix, r),
    directions,
    vehicles,
    realtime: rtStatus ?? null,
    alerts: rt ? alertsFor(ix, rt, now, { routes: new Set([routeKey]) }) : [],
  }
}

// Orario programmato di una linea: partenze di una direzione da una fermata in
// un giorno (date 'YYYYMMDD', entro la validità dell'indice). secs = secondi
// dalla mezzanotte del giorno di servizio (oltre 24 h per le corse notturne).
export function lineTimetable(ix: CityIndex, routeKey: string, dir: number, stopKey: string | null, date: string | null, now: number) {
  const r = ix.routeIdMap.get(routeKey)
  if (r == null) return null
  const s = stopKey ? ix.stopIdMap.get(stopKey) : undefined
  if (stopKey && s == null) return null
  let day = dayInfo(ix, todayIdx(ix, now))
  if (date) {
    let found = false
    for (let k = 0; k < Math.min(ix.h.days, 32); k++) {
      const d = dayInfo(ix, k)
      if (d.date === date) { day = d; found = true; break }
    }
    if (!found) return { error: 'giorno fuori dall’orario disponibile' }
  }
  const S = ix.strings
  const out: Array<{ secs: number; headsign: string; trip_id: string }> = []
  const seen = new Set<number>()
  for (let p = 0; p < ix.spRoute.length; p++) {
    if (ix.spRoute[p] !== r || ix.spDir[p] !== dir) continue
    const soff = ix.spSoff[p], n = ix.spScount[p]
    let pos = -1
    if (s == null) pos = 0
    else for (let k = 0; k < n - 1; k++) if (ix.spStop[soff + k] === s) { pos = k; break }
    if (pos < 0) continue
    const head = headsignOf(ix, p)
    for (let pr = ix.spPoff[p]; pr < ix.spPoff[p] + ix.spPcount[p]; pr++) {
      const off = ix.prTime[ix.prToff[pr] + pos]
      for (let t = ix.prTripoff[pr]; t < ix.prTripoff[pr] + ix.prTripcount[pr]; t++) {
        if (seen.has(t) || !active(ix, t, day.idx)) continue
        seen.add(t)
        out.push({ secs: ix.tripStart[t] + off, headsign: head, trip_id: S[ix.tripIdStr[t]] })
      }
    }
  }
  out.sort((a, b) => a.secs - b.secs)
  const first = dayInfo(ix, 0), last = dayInfo(ix, Math.min(ix.h.days, 32) - 1)
  return {
    route: routeJson(ix, r),
    direction: dir,
    stop: s != null ? stopJson(ix, s, false) : null,
    date: day.date,
    valid_from: first.date,
    valid_until: last.date,
    departures: out,
  }
}

export function vehiclesInBbox(ix: CityIndex, rt: Realtime, bbox: number[], now: number, limit = 600) {
  const [minLon, minLat, maxLon, maxLat] = bbox
  const out = []
  for (const v of rt.state.vp?.items || []) {
    if (v.lat < minLat || v.lat > maxLat || v.lon < minLon || v.lon > maxLon) continue
    if (v.timestamp && now - v.timestamp > 600) continue
    let r = v.routeId ? ix.routeIdMap.get(v.routeId) : undefined
    let headsign: string | null = null
    if (v.tripId) {
      const t = ix.tripIdMap.get(v.tripId)
      if (t != null) {
        const p = ix.prSpat[ix.tripProf[t]]
        if (r == null) r = ix.spRoute[p]
        headsign = headsignOf(ix, p)
      }
    }
    out.push({ trip_id: v.tripId || null, route: r != null ? routeJson(ix, r) : null, headsign, ...vehicleJson(v, now) })
    if (out.length >= limit) break
  }
  return out
}

// ---------------------------------------------------------------------------
// Avvisi del gestore
// ---------------------------------------------------------------------------

const EFFECT: Record<number, string> = {
  1: 'Servizio sospeso', 2: 'Servizio ridotto', 3: 'Ritardi significativi', 4: 'Deviazione',
  5: 'Servizio aggiuntivo', 6: 'Servizio modificato', 7: 'Altro', 8: 'Avviso', 9: 'Fermata spostata',
  10: 'Nessun effetto', 11: 'Accessibilità',
}

export function alertsFor(ix: CityIndex, rt: Realtime, now: number, filter?: { stops?: Set<string>; routes?: Set<string> }) {
  const S = ix.strings
  const out = []
  for (const a of rt.state.al?.items || []) {
    if (a.periods.length && !a.periods.some(([s, e]) => (!s || s <= now) && (!e || e >= now))) continue
    if (filter) {
      const hitStop = filter.stops && a.stops.some((x) => filter.stops!.has(x))
      const hitRoute = filter.routes && a.routes.some((x) => filter.routes!.has(x))
      const global = !a.stops.length && !a.routes.length && !a.trips.length
      if (!hitStop && !hitRoute && !global) continue
    }
    const routes = [...new Set(a.routes)].map((id) => {
      const r = ix.routeIdMap.get(id)
      return r != null ? { id, short: S[ix.routeShort[r]] || id, color: hex(ix.routeColor[r]), text_color: hex(ix.routeText[r]) } : { id, short: id, color: null, text_color: null }
    })
    const stops = [...new Set(a.stops)].slice(0, 30).map((id) => {
      const s = ix.stopIdMap.get(id)
      return { id, name: s != null ? S[ix.stopName[s]] : id }
    })
    out.push({
      id: a.id,
      title: a.header || EFFECT[a.effect ?? 8] || 'Avviso',
      description: a.description,
      effect: a.effect != null ? EFFECT[a.effect] ?? null : null,
      url: a.url || null,
      start: a.start,
      end: a.end,
      routes,
      stops,
    })
  }
  return out
}

export function meta(ix: CityIndex, rt: Realtime | null, now: number) {
  const h = ix.h
  const end = dayInfo(ix, h.days - 1)
  return {
    city: h.city,
    name: h.name,
    region: h.region,
    center: h.center,
    operators: h.operators,
    built_at: h.built_at,
    valid_until: end.date,
    counts: h.counts,
    source: { name: h.source_name, page: h.source_page, license: h.license_url },
    extra_sources: (h.extra_sources ?? []).map((e) => ({ id: e.id, name: e.source_name, page: e.source_page, license: e.license_url, attribution: e.attribution })),
    realtime: rt?.status(now) ?? null,
  }
}

// ---------------------------------------------------------------------------
// Funzioni condivise con router.ts (calcolo del viaggio)
// ---------------------------------------------------------------------------

export const todayIndex = (ix: CityIndex, epoch: number) => todayIdx(ix, epoch)
export const dayAt = (ix: CityIndex, idx: number) => dayInfo(ix, idx)
export const tripActive = (ix: CityIndex, trip: number, dayIdx: number) => active(ix, trip, dayIdx)
export const headsignFor = (ix: CityIndex, p: number) => headsignOf(ix, p)
export function liveForTrip(ix: CityIndex, rt: Realtime | null, tripId: string, p: number, pr: number, pos: number, scheduled: number, day: Day, rtOk: boolean) {
  return liveFor(ix, rt?.state.tuByTrip.get(tripId), p, pr, pos, scheduled, day, rtOk)
}
