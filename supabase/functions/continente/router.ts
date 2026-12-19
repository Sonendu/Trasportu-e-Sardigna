// Calcolo del viaggio da A a B per le città di «Viaggia in continente».
// RAPTOR (Delling et al.) sull'indice orari in memoria: a ogni giro si prende
// un mezzo in più; tra un giro e l'altro si può camminare fino alle fermate
// vicine. Gli orari usati per il calcolo sono quelli programmati; il tempo
// reale viene aggiunto dopo, sulle tratte trovate (in verde nel sito).

import type { CityIndex, Realtime } from './core.ts'
import { liveForTrip, routeJson, todayIndex, dayAt, tripActive, headsignFor } from './core.ts'

const WALK_SPEED = 1.2 // m/s, con fattore percorso 1.25 sulla distanza in linea d'aria
const WALK_FACTOR = 1.25
const ACCESS_RADIUS = 900 // m dall'origine/destinazione alle fermate
const TRANSFER_RADIUS = 350 // m tra fermate per un cambio a piedi
const MIN_CHANGE_S = 60 // margine minimo per salire dopo essere arrivati alla fermata
const MAX_ROUNDS = 4 // fino a 3 cambi
const INF = 0x7fffffff

type Foot = { off: Uint32Array; to: Uint32Array; secs: Uint16Array }
const footCache = new WeakMap<CityIndex, Foot>()

function dist(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371000, toR = Math.PI / 180
  const dLat = (lat2 - lat1) * toR, dLon = (lon2 - lon1) * toR
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}
const walkSecs = (m: number) => Math.round((m * WALK_FACTOR) / WALK_SPEED)

// Cambi a piedi tra fermate vicine: calcolati una volta per isolato, a griglia
function footpaths(ix: CityIndex): Foot {
  const cached = footCache.get(ix)
  if (cached) return cached
  const n = ix.stopLat.length
  const cell = 0.004
  const grid = new Map<string, number[]>()
  const key = (a: number, b: number) => `${Math.floor(a / cell)}:${Math.floor(b / cell)}`
  for (let s = 0; s < n; s++) {
    const k = key(ix.stopLat[s], ix.stopLon[s])
    const l = grid.get(k)
    if (l) l.push(s)
    else grid.set(k, [s])
  }
  const off = new Uint32Array(n + 1)
  const to: number[] = [], secs: number[] = []
  for (let s = 0; s < n; s++) {
    off[s] = to.length
    if (!ix.stopRoutes.has(s)) continue
    const a = ix.stopLat[s], b = ix.stopLon[s]
    const ca = Math.floor(a / cell), cb = Math.floor(b / cell)
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      for (const t of grid.get(`${ca + i}:${cb + j}`) || []) {
        if (t === s || !ix.stopRoutes.has(t)) continue
        const d = dist(a, b, ix.stopLat[t], ix.stopLon[t])
        if (d <= TRANSFER_RADIUS) { to.push(t); secs.push(Math.max(30, walkSecs(d))) }
      }
    }
  }
  off[n] = to.length
  const f = { off, to: Uint32Array.from(to), secs: Uint16Array.from(secs) }
  footCache.set(ix, f)
  return f
}

function stopsNear(ix: CityIndex, lat: number, lon: number, radius: number) {
  const out: Array<[number, number]> = []
  const dLat = radius / 111320, dLon = radius / (111320 * Math.cos(lat * Math.PI / 180))
  for (let s = 0; s < ix.stopLat.length; s++) {
    const a = ix.stopLat[s], b = ix.stopLon[s]
    if (Math.abs(a - lat) > dLat || Math.abs(b - lon) > dLon || !ix.stopRoutes.has(s)) continue
    const d = dist(lat, lon, a, b)
    if (d <= radius) out.push([s, d])
  }
  return out
}

function lowerBound(arr: Int32Array, from: number, to: number, value: number) {
  let lo = from, hi = to
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (arr[mid] < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

type Day = { idx: number; date: string; midnight: number }

// Ritardo (s) noto dal tempo reale per una corsa a una fermata; 0 se non c'è
type DelayFn = (trip: number, dayIdx: number, p: number, pr: number, pos: number, sched: number) => number
const SLACK = 900 // corse in ritardo fino a 15 min possono ancora essere prese

// Prima corsa del percorso p che parte (tempo reale se noto) da pos non prima di «after»
function earliestTrip(ix: CityIndex, p: number, pos: number, after: number, days: Day[], delayOf: DelayFn) {
  let bestT = -1, bestDay = -1, bestDep = INF, bestDelay = 0
  for (let pr = ix.spPoff[p]; pr < ix.spPoff[p] + ix.spPcount[p]; pr++) {
    const off = ix.prTime[ix.prToff[pr] + pos]
    const t0 = ix.prTripoff[pr], t1 = t0 + ix.prTripcount[pr]
    for (let di = 0; di < days.length; di++) {
      const d = days[di]
      const need = after - d.midnight - off - SLACK
      let t = lowerBound(ix.tripStart, t0, t1, need)
      for (let guard = 0; t < t1 && guard < 400; t++, guard++) {
        const sched = d.midnight + ix.tripStart[t] + off
        if (sched - SLACK >= bestDep) break
        if (!tripActive(ix, t, d.idx)) continue
        const delay = sched + SLACK >= after ? delayOf(t, di, p, pr, pos, sched) : 0
        const eff = sched + delay
        if (eff >= after && eff < bestDep) { bestDep = eff; bestT = t; bestDay = di; bestDelay = delay }
      }
    }
  }
  return bestT < 0 ? null : { trip: bestT, dayIdx: bestDay, dep: bestDep, delay: bestDelay }
}

type Leg = Record<string, unknown>

export type PlanOptions = { fromLat: number; fromLon: number; toLat: number; toLon: number; time: number; arriveBy?: boolean; maxResults?: number }

// Una ricerca RAPTOR: restituisce le soluzioni Pareto (arrivo, numero di mezzi)
function raptor(ix: CityIndex, o: PlanOptions, t0: number, days: Day[], delayOf: DelayFn) {
  const n = ix.stopLat.length
  const foot = footpaths(ix)
  const access = stopsNear(ix, o.fromLat, o.fromLon, ACCESS_RADIUS)
  const egress = stopsNear(ix, o.toLat, o.toLon, ACCESS_RADIUS)
  if (!access.length || !egress.length) return { results: [], access, egress }
  const egressWalk = new Map<number, number>()
  for (const [s, d] of egress) egressWalk.set(s, walkSecs(d))

  const K = MAX_ROUNDS
  const arr: Int32Array[] = []
  // etichette per ricostruire il viaggio: 1 = accesso a piedi, 2 = mezzo, 3 = cambio a piedi
  const kind: Uint8Array[] = [], from: Int32Array[] = [], trip: Int32Array[] = [], tday: Int8Array[] = [], bpos: Int32Array[] = [], apos: Int32Array[] = []
  for (let k = 0; k <= K; k++) {
    arr.push(new Int32Array(n).fill(INF)); kind.push(new Uint8Array(n)); from.push(new Int32Array(n).fill(-1))
    trip.push(new Int32Array(n).fill(-1)); tday.push(new Int8Array(n)); bpos.push(new Int32Array(n)); apos.push(new Int32Array(n))
  }
  const best = new Int32Array(n).fill(INF)
  let marked = new Uint8Array(n)
  for (const [s, d] of access) {
    const t = t0 + walkSecs(d)
    if (t < arr[0][s]) { arr[0][s] = t; best[s] = t; kind[0][s] = 1; marked[s] = 1 }
  }
  let targetBest = INF
  const results: Array<{ k: number; stop: number; arrival: number }> = []

  for (let k = 1; k <= K; k++) {
    arr[k].set(arr[k - 1]) // chi è già arrivato con meno mezzi può salire da qui
    // percorsi da esaminare, dalla prima fermata segnata lungo ciascuno
    const Q = new Map<number, number>()
    for (let s = 0; s < n; s++) {
      if (!marked[s]) continue
      for (let i = ix.stopPatOff[s]; i < ix.stopPatOff[s + 1]; i++) {
        const p = ix.stopPatPairs[i * 2], pos = ix.stopPatPairs[i * 2 + 1]
        if (pos === ix.spScount[p] - 1) continue
        const cur = Q.get(p)
        if (cur === undefined || pos < cur) Q.set(p, pos)
      }
    }
    const newMarked = new Uint8Array(n)
    const prevArr = arr[k - 1]
    for (const [p, startPos] of Q) {
      const soff = ix.spSoff[p], cnt = ix.spScount[p]
      let curTrip = -1, curDay = -1, curBoard = -1, curToff = 0, curMid = 0, curStart = 0, curDelay = 0
      for (let pos = startPos; pos < cnt; pos++) {
        const s = ix.spStop[soff + pos]
        if (curTrip >= 0) {
          const t = curMid + curStart + ix.prTime[curToff + pos] + curDelay
          if (t < best[s] && t < targetBest) {
            arr[k][s] = t; best[s] = t; kind[k][s] = 2; from[k][s] = ix.spStop[soff + curBoard]
            trip[k][s] = curTrip; tday[k][s] = curDay; bpos[k][s] = curBoard; apos[k][s] = pos
            newMarked[s] = 1
          }
        }
        // si può salire su una corsa precedente da questa fermata?
        const ready = prevArr[s]
        if (ready === INF || pos === cnt - 1) continue
        const curDep = curTrip >= 0 ? curMid + curStart + ix.prTime[curToff + pos] + curDelay : INF
        const after = ready + (k > 1 ? MIN_CHANGE_S : 0)
        if (after > curDep) continue
        const e = earliestTrip(ix, p, pos, after, days, delayOf)
        if (e && e.dep < curDep) {
          curTrip = e.trip; curDay = e.dayIdx; curBoard = pos
          curToff = ix.prToff[ix.tripProf[e.trip]]; curMid = days[e.dayIdx].midnight; curStart = ix.tripStart[e.trip]; curDelay = e.delay
        }
      }
    }
    // cambi a piedi dalle fermate migliorate in questo giro
    const reached = newMarked.slice()
    for (let s = 0; s < n; s++) {
      if (!reached[s] || kind[k][s] !== 2) continue
      for (let i = foot.off[s]; i < foot.off[s + 1]; i++) {
        const t2 = foot.to[i], at = arr[k][s] + foot.secs[i]
        if (at < best[t2] && at < targetBest) {
          arr[k][t2] = at; best[t2] = at; kind[k][t2] = 3; from[k][t2] = s; newMarked[t2] = 1
        }
      }
    }
    // miglior arrivo a destinazione con k mezzi
    let bestK = INF, bestStop = -1
    for (const [s, w] of egressWalk) {
      if (arr[k][s] !== INF && kind[k][s] === 2 && arr[k][s] + w < bestK) { bestK = arr[k][s] + w; bestStop = s }
    }
    if (bestStop >= 0 && bestK < targetBest) {
      targetBest = bestK
      results.push({ k, stop: bestStop, arrival: bestK })
    }
    marked = newMarked
    if (!marked.some((x) => x)) break
  }
  return { results, access, egress, arr, kind, from, trip, tday, bpos, apos, egressWalk }
}

function stopRef(ix: CityIndex, s: number) {
  const S = ix.strings
  return { id: S[ix.stopId[s]], code: S[ix.stopCode[s]] || null, name: S[ix.stopName[s]], lat: Math.round(ix.stopLat[s] * 1e6) / 1e6, lon: Math.round(ix.stopLon[s] * 1e6) / 1e6 }
}

export function plan(ix: CityIndex, rt: Realtime | null, o: PlanOptions) {
  const now = Math.floor(Date.now() / 1000)
  const ti = todayIndex(ix, o.time)
  const days = [dayAt(ix, ti - 1), dayAt(ix, ti), dayAt(ix, ti + 1)]
  const rtStatus = rt?.status(now)
  const rtOk = !!rtStatus?.trip_updates.available
  const direct = dist(o.fromLat, o.fromLon, o.toLat, o.toLon)
  const itineraries: Array<Record<string, unknown>> = []
  const seen = new Set<string>()
  let t0 = o.time
  let noStops = false
  // ritardi dal tempo reale, solo per le corse che il gestore sta seguendo
  const delayCache = new Map<string, number>()
  const delayOf: DelayFn = (t, di, p, pr, pos, sched) => {
    if (!rtOk || !rt) return 0
    const tripId = ix.strings[ix.tripIdStr[t]]
    if (!rt.state.tuByTrip.has(tripId)) return 0
    const key = `${t}:${di}:${pos}`
    let d = delayCache.get(key)
    if (d === undefined) {
      const live = liveForTrip(ix, rt, tripId, p, pr, pos, sched, days[di], rtOk)
      d = live.status === 'live' && live.delay != null ? live.delay : live.passed ? 100000 : 0
      delayCache.set(key, d)
    }
    return d
  }
  // più ricerche successive: la prima soluzione, poi quelle che partono dopo
  for (let run = 0; run < 4 && itineraries.length < (o.maxResults ?? 5); run++) {
    const r = raptor(ix, o, t0, days, delayOf)
    if (!r.results.length) { if (!r.access.length || !r.egress.length) noStops = true; break }
    let firstLeave = INF
    for (const res of r.results) {
      const legs = rebuild(ix, rt, r, res, o, days, rtOk, now)
      if (!legs) continue
      firstLeave = Math.min(firstLeave, legs[0].start as number)
      const sig = legs.filter((l) => l.mode === 'transit').map((l) => `${l.trip_id}@${(l.from as { id: string }).id}`).join('|')
      if (seen.has(sig)) continue
      seen.add(sig)
      const dep = legs[0].start as number
      const walkM = legs.filter((l) => l.mode === 'walk').reduce((a, l) => a + (l.distance_m as number), 0)
      itineraries.push({
        departure: dep,
        arrival: legs[legs.length - 1].end,
        duration_s: (legs[legs.length - 1].end as number) - dep,
        transfers: legs.filter((l) => l.mode === 'transit').length - 1,
        walk_m: walkM,
        live: legs.some((l) => l.status === 'live'),
        legs,
      })
    }
    if (firstLeave === INF) break
    // la ricerca successiva parte un minuto dopo l'uscita di casa della migliore
    t0 = Math.max(t0 + 60, firstLeave + 60)
  }
  itineraries.sort((a, b) => (a.arrival as number) - (b.arrival as number) || (a.transfers as number) - (b.transfers as number))
  // scarta le soluzioni dominate (arrivano dopo con più cambi e partono prima)
  const kept = itineraries.filter((it, i) => !itineraries.some((o2, j) => j !== i &&
    (o2.arrival as number) <= (it.arrival as number) && (o2.departure as number) >= (it.departure as number) &&
    (o2.transfers as number) <= (it.transfers as number) && ((o2.arrival as number) < (it.arrival as number) || (o2.departure as number) > (it.departure as number) || (o2.transfers as number) < (it.transfers as number))))
  // via le soluzioni molto peggiori della migliore (es. bus notturni ore dopo)
  if (kept.length) {
    const bestArr = Math.min(...kept.map((x) => x.arrival as number))
    const bestDur = Math.min(...kept.map((x) => x.duration_s as number))
    const limit = bestArr + Math.max(2700, bestDur * 0.5)
    for (let i = kept.length - 1; i >= 0; i--) if ((kept[i].arrival as number) > limit) kept.splice(i, 1)
  }
  const walkOnly = direct <= 2500 ? { distance_m: Math.round(direct * WALK_FACTOR), duration_s: walkSecs(direct) } : null
  return {
    from: { lat: o.fromLat, lon: o.fromLon },
    to: { lat: o.toLat, lon: o.toLon },
    time: o.time,
    realtime: rtStatus ?? null,
    walk_only: walkOnly,
    no_stops_nearby: noStops,
    itineraries: kept.slice(0, o.maxResults ?? 5),
  }
}

// deno-lint-ignore no-explicit-any
function rebuild(ix: CityIndex, rt: Realtime | null, r: any, res: { k: number; stop: number; arrival: number }, o: PlanOptions, days: Day[], rtOk: boolean, now: number): Leg[] | null {
  const legs: Leg[] = []
  let k = res.k, s = res.stop
  // tratta finale a piedi
  const ew = r.egressWalk.get(s) as number
  const endStop = stopRef(ix, s)
  legs.unshift({ mode: 'walk', from: endStop, to: { name: 'Arrivo', lat: o.toLat, lon: o.toLon }, start: res.arrival - ew, end: res.arrival, distance_m: Math.round(dist(endStop.lat, endStop.lon, o.toLat, o.toLon) * WALK_FACTOR) })
  let guard = 0
  while (k > 0 && guard++ < 20) {
    while (k > 0 && r.kind[k][s] === 0) k-- // arrivo ereditato da un giro precedente
    if (k === 0) break
    const kd = r.kind[k][s]
    if (kd === 3) {
      const prev = r.from[k][s]
      const a = stopRef(ix, prev), b = stopRef(ix, s)
      legs.unshift({ mode: 'walk', from: a, to: b, start: r.arr[k][prev], end: r.arr[k][s], distance_m: Math.round(dist(a.lat, a.lon, b.lat, b.lon) * WALK_FACTOR), transfer: true })
      s = prev
      continue
    }
    if (kd !== 2) return null
    const t = r.trip[k][s], day = days[r.tday[k][s]], bp = r.bpos[k][s], ap = r.apos[k][s]
    const pr = ix.tripProf[t], p = ix.prSpat[pr]
    const soff = ix.spSoff[p], toff = ix.prToff[pr]
    const base = day.midnight + ix.tripStart[t]
    const S = ix.strings
    const tripId = S[ix.tripIdStr[t]]
    const stops = []
    for (let q = bp; q <= ap; q++) {
      const st = ix.spStop[soff + q]
      stops.push({ name: S[ix.stopName[st]], lat: Math.round(ix.stopLat[st] * 1e6) / 1e6, lon: Math.round(ix.stopLon[st] * 1e6) / 1e6, time: base + ix.prTime[toff + q] })
    }
    const dep = base + ix.prTime[toff + bp], arrT = base + ix.prTime[toff + ap]
    const liveDep = liveForTrip(ix, rt, tripId, p, pr, bp, dep, day, rtOk)
    const liveArr = liveForTrip(ix, rt, tripId, p, pr, ap, arrT, day, rtOk)
    const veh = rt?.state.vpByTrip.get(tripId)
    legs.unshift({
      mode: 'transit',
      route: routeJson(ix, ix.spRoute[p]),
      headsign: headsignFor(ix, p),
      trip_id: tripId,
      service_date: day.date,
      from: stopRef(ix, ix.spStop[soff + bp]),
      to: stopRef(ix, ix.spStop[soff + ap]),
      departure: dep,
      arrival: arrT,
      departure_live: liveDep.expected,
      arrival_live: liveArr.expected,
      status: liveDep.status === 'live' || liveArr.status === 'live' ? 'live' : liveDep.status,
      delay_s: liveDep.delay ?? liveArr.delay,
      num_stops: ap - bp,
      stops,
      start: liveDep.expected ?? dep,
      end: liveArr.expected ?? (liveDep.delay != null ? arrT + liveDep.delay : arrT),
      occupancy: veh && veh.occupancy != null ? occupancyLevel(veh.occupancy) : null,
    })
    s = r.from[k][s]
    k -= 1
  }
  // accesso a piedi dall'origine
  const first = legs[0]
  const fs = first.from as { lat: number; lon: number; name: string }
  const accD = dist(o.fromLat, o.fromLon, fs.lat, fs.lon)
  legs.unshift({ mode: 'walk', from: { name: 'Partenza', lat: o.fromLat, lon: o.fromLon }, to: fs, start: (first.start as number) - walkSecs(accD) - 60, end: (first.start as number) - 60, distance_m: Math.round(accD * WALK_FACTOR) })
  // tratte a piedi trascurabili (stessa fermata) via
  const out = legs.filter((l) => l.mode !== 'walk' || (l.distance_m as number) >= 40 || l.transfer)
  for (const l of out) if (l.mode === 'walk' && (l.distance_m as number) < 40) l.distance_m = 0
  void now
  return out
}

function occupancyLevel(status: number) {
  const m: Record<number, [number, string]> = { 0: [1, 'Vuoto'], 1: [1, 'Molti posti liberi'], 2: [2, 'Pochi posti a sedere'], 3: [2, 'Solo posti in piedi'], 4: [3, 'Molto affollato'], 5: [3, 'Pieno'], 6: [3, 'Non accetta passeggeri'] }
  const v = m[status]
  return v ? { level: v[0], label: v[1], status } : null
}
