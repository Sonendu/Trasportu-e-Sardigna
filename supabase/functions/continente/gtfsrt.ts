// Decodificatore GTFS-Realtime minimo (protobuf scritto a mano, senza
// dipendenze): legge solo i campi che servono al tabellone. È volutamente
// stretto sul tempo di CPU, perché i feed di Roma pesano diversi MB.

export type StopTimeUpdate = {
  seq: number | null
  stopId: string
  arr: number | null // epoch s
  dep: number | null
  arrDelay: number | null
  depDelay: number | null
  skipped: boolean
  noData: boolean
  occupancy: number | null
}

export type TripUpdate = {
  tripId: string
  routeId: string
  startDate: string
  cancelled: boolean
  added: boolean
  vehicleId: string
  vehicleLabel: string
  timestamp: number
  delay: number | null
  stus: StopTimeUpdate[]
}

export type Vehicle = {
  tripId: string
  routeId: string
  startDate: string
  directionId: number | null
  id: string
  label: string
  lat: number
  lon: number
  bearing: number | null
  speed: number | null
  stopSeq: number | null
  stopId: string
  status: number | null // 0 in arrivo, 1 fermo, 2 in viaggio
  timestamp: number
  occupancy: number | null
  occupancyPct: number | null
}

export type Alert = {
  id: string
  start: number | null
  end: number | null
  periods: Array<[number | null, number | null]>
  routes: string[]
  stops: string[]
  trips: string[]
  agencies: string[]
  cause: number | null
  effect: number | null
  url: string
  header: string
  description: string
}

export type Feed<T> = { timestamp: number; items: T[] }

const td = new TextDecoder()

class Reader {
  buf: Uint8Array
  pos: number
  end: number
  lo = 0
  hi = 0
  constructor(buf: Uint8Array, pos = 0, end = buf.length) {
    this.buf = buf
    this.pos = pos
    this.end = end
  }
  // varint in due metà da 32 bit (gli int32 negativi occupano 10 byte)
  varint(): void {
    let lo = 0, hi = 0, shift = 0, b = 0
    const buf = this.buf
    do {
      b = buf[this.pos++]
      if (shift < 28) lo |= (b & 0x7f) << shift
      else if (shift === 28) {
        lo |= (b & 0x0f) << 28
        hi |= (b & 0x7f) >>> 4
      } else hi |= (b & 0x7f) << (shift - 32)
      shift += 7
    } while (b & 0x80 && this.pos < this.end)
    this.lo = lo >>> 0
    this.hi = hi >>> 0
  }
  uint(): number {
    this.varint()
    return this.hi * 4294967296 + this.lo
  }
  int32(): number {
    this.varint()
    return this.lo | 0
  }
  int64(): number {
    this.varint()
    return this.hi & 0x80000000
      ? -((~this.hi >>> 0) * 4294967296 + (~this.lo >>> 0) + 1)
      : this.hi * 4294967296 + this.lo
  }
  len(): number {
    return this.uint()
  }
  str(): string {
    const n = this.len()
    const s = td.decode(this.buf.subarray(this.pos, this.pos + n))
    this.pos += n
    return s
  }
  sub(): Reader {
    const n = this.len()
    const r = new Reader(this.buf, this.pos, this.pos + n)
    this.pos += n
    return r
  }
  float(): number {
    const b = this.buf, p = this.pos
    this.pos += 4
    return new DataView(b.buffer, b.byteOffset + p, 4).getFloat32(0, true)
  }
  skip(wire: number): void {
    if (wire === 0) this.varint()
    else if (wire === 1) this.pos += 8
    else if (wire === 2) {
      const n = this.len() // prima la lunghezza: «pos += len()» leggerebbe pos vecchio
      this.pos += n
    }
    else if (wire === 5) this.pos += 4
    else throw new Error(`wire type ${wire} non gestito`)
  }
  more(): boolean {
    return this.pos < this.end
  }
  tag(): [number, number] {
    const t = this.uint()
    return [Math.floor(t / 8), t & 7]
  }
}

type TripDesc = { tripId: string; routeId: string; startDate: string; rel: number; dir: number | null }

function tripDescriptor(r: Reader): TripDesc {
  const t: TripDesc = { tripId: '', routeId: '', startDate: '', rel: 0, dir: null }
  while (r.more()) {
    const [f, w] = r.tag()
    if (f === 1 && w === 2) t.tripId = r.str()
    else if (f === 3 && w === 2) t.startDate = r.str()
    else if (f === 4 && w === 0) t.rel = r.uint()
    else if (f === 5 && w === 2) t.routeId = r.str()
    else if (f === 6 && w === 0) t.dir = r.uint()
    else r.skip(w)
  }
  return t
}

function vehicleDescriptor(r: Reader): [string, string] {
  let id = '', label = ''
  while (r.more()) {
    const [f, w] = r.tag()
    if (f === 1 && w === 2) id = r.str()
    else if (f === 2 && w === 2) label = r.str()
    else r.skip(w)
  }
  return [id, label]
}

function stopTimeEvent(r: Reader): [number | null, number | null] {
  let delay: number | null = null, time: number | null = null
  while (r.more()) {
    const [f, w] = r.tag()
    if (f === 1 && w === 0) delay = r.int32()
    else if (f === 2 && w === 0) time = r.int64()
    else r.skip(w)
  }
  return [delay, time && time > 0 ? time : null]
}

function stopTimeUpdate(r: Reader): StopTimeUpdate {
  const s: StopTimeUpdate = {
    seq: null, stopId: '', arr: null, dep: null, arrDelay: null, depDelay: null,
    skipped: false, noData: false, occupancy: null,
  }
  while (r.more()) {
    const [f, w] = r.tag()
    if (f === 1 && w === 0) s.seq = r.uint()
    else if (f === 2 && w === 2) [s.arrDelay, s.arr] = stopTimeEvent(r.sub())
    else if (f === 3 && w === 2) [s.depDelay, s.dep] = stopTimeEvent(r.sub())
    else if (f === 4 && w === 2) s.stopId = r.str()
    else if (f === 5 && w === 0) {
      const v = r.uint()
      s.skipped = v === 1
      s.noData = v === 2
    } else if (f === 7 && w === 0) s.occupancy = r.uint()
    else r.skip(w)
  }
  return s
}

function tripUpdate(r: Reader): TripUpdate {
  const u: TripUpdate = {
    tripId: '', routeId: '', startDate: '', cancelled: false, added: false,
    vehicleId: '', vehicleLabel: '', timestamp: 0, delay: null, stus: [],
  }
  while (r.more()) {
    const [f, w] = r.tag()
    if (f === 1 && w === 2) {
      const t = tripDescriptor(r.sub())
      u.tripId = t.tripId
      u.routeId = t.routeId
      u.startDate = t.startDate
      u.cancelled = t.rel === 3 || t.rel === 6 // CANCELED, DELETED
      u.added = t.rel === 1 || t.rel === 2 || t.rel === 5
    } else if (f === 2 && w === 2) u.stus.push(stopTimeUpdate(r.sub()))
    else if (f === 3 && w === 2) [u.vehicleId, u.vehicleLabel] = vehicleDescriptor(r.sub())
    else if (f === 4 && w === 0) u.timestamp = r.uint()
    else if (f === 5 && w === 0) u.delay = r.int32()
    else r.skip(w)
  }
  return u
}

function position(r: Reader, v: Vehicle): void {
  while (r.more()) {
    const [f, w] = r.tag()
    if (f === 1 && w === 5) v.lat = r.float()
    else if (f === 2 && w === 5) v.lon = r.float()
    else if (f === 3 && w === 5) v.bearing = r.float()
    else if (f === 5 && w === 5) v.speed = r.float()
    else r.skip(w)
  }
}

function vehiclePosition(r: Reader): Vehicle {
  const v: Vehicle = {
    tripId: '', routeId: '', startDate: '', directionId: null, id: '', label: '',
    lat: NaN, lon: NaN, bearing: null, speed: null, stopSeq: null, stopId: '', status: null,
    timestamp: 0, occupancy: null, occupancyPct: null,
  }
  while (r.more()) {
    const [f, w] = r.tag()
    if (f === 1 && w === 2) {
      const t = tripDescriptor(r.sub())
      v.tripId = t.tripId
      v.routeId = t.routeId
      v.startDate = t.startDate
      v.directionId = t.dir
    } else if (f === 2 && w === 2) position(r.sub(), v)
    else if (f === 3 && w === 0) v.stopSeq = r.uint()
    else if (f === 4 && w === 0) v.status = r.uint()
    else if (f === 5 && w === 0) v.timestamp = r.uint()
    else if (f === 7 && w === 2) v.stopId = r.str()
    else if (f === 8 && w === 2) [v.id, v.label] = vehicleDescriptor(r.sub())
    else if (f === 9 && w === 0) v.occupancy = r.uint()
    else if (f === 10 && w === 0) v.occupancyPct = r.uint()
    else r.skip(w)
  }
  return v
}

function translated(r: Reader): string {
  let first = '', it = ''
  while (r.more()) {
    const [f, w] = r.tag()
    if (f === 1 && w === 2) {
      const t = r.sub()
      let text = '', lang = ''
      while (t.more()) {
        const [g, x] = t.tag()
        if (g === 1 && x === 2) text = t.str()
        else if (g === 2 && x === 2) lang = t.str()
        else t.skip(x)
      }
      if (!first) first = text
      if (!it && lang.toLowerCase().startsWith('it')) it = text
    } else r.skip(w)
  }
  return it || first
}

function alert(r: Reader, id: string): Alert {
  const a: Alert = {
    id, start: null, end: null, periods: [], routes: [], stops: [], trips: [], agencies: [],
    cause: null, effect: null, url: '', header: '', description: '',
  }
  while (r.more()) {
    const [f, w] = r.tag()
    if (f === 1 && w === 2) {
      const p = r.sub()
      let s: number | null = null, e: number | null = null
      while (p.more()) {
        const [g, x] = p.tag()
        if (g === 1 && x === 0) s = p.uint()
        else if (g === 2 && x === 0) e = p.uint()
        else p.skip(x)
      }
      a.periods.push([s || null, e || null])
    } else if (f === 5 && w === 2) {
      const e = r.sub()
      while (e.more()) {
        const [g, x] = e.tag()
        if (g === 1 && x === 2) a.agencies.push(e.str())
        else if (g === 2 && x === 2) a.routes.push(e.str())
        else if (g === 4 && x === 2) {
          const t = tripDescriptor(e.sub())
          if (t.tripId) a.trips.push(t.tripId)
          if (t.routeId) a.routes.push(t.routeId)
        } else if (g === 5 && x === 2) a.stops.push(e.str())
        else e.skip(x)
      }
    } else if (f === 6 && w === 0) a.cause = r.uint()
    else if (f === 7 && w === 0) a.effect = r.uint()
    else if (f === 8 && w === 2) a.url = translated(r.sub())
    else if (f === 10 && w === 2) a.header = translated(r.sub())
    else if (f === 11 && w === 2) a.description = translated(r.sub())
    else r.skip(w)
  }
  if (a.periods.length) {
    a.start = a.periods[0][0]
    a.end = a.periods[a.periods.length - 1][1]
  }
  return a
}

type Kind = 'trip_updates' | 'vehicle_positions' | 'alerts'

export function decodeFeed(buf: Uint8Array, kind: 'trip_updates'): Feed<TripUpdate>
export function decodeFeed(buf: Uint8Array, kind: 'vehicle_positions'): Feed<Vehicle>
export function decodeFeed(buf: Uint8Array, kind: 'alerts'): Feed<Alert>
export function decodeFeed(buf: Uint8Array, kind: Kind): Feed<unknown> {
  const r = new Reader(buf)
  const out: Feed<unknown> = { timestamp: 0, items: [] }
  while (r.more()) {
    const [f, w] = r.tag()
    if (f === 1 && w === 2) {
      const h = r.sub()
      while (h.more()) {
        const [g, x] = h.tag()
        if (g === 3 && x === 0) out.timestamp = h.uint()
        else h.skip(x)
      }
    } else if (f === 2 && w === 2) {
      const e = r.sub()
      const before = out.items.length
      let id = '', deleted = false
      while (e.more()) {
        const [g, x] = e.tag()
        if (g === 1 && x === 2) id = e.str()
        else if (g === 2 && x === 0) deleted = e.uint() === 1
        else if (g === 3 && x === 2 && kind === 'trip_updates') out.items.push(tripUpdate(e.sub()))
        else if (g === 4 && x === 2 && kind === 'vehicle_positions') out.items.push(vehiclePosition(e.sub()))
        else if (g === 5 && x === 2 && kind === 'alerts') out.items.push(alert(e.sub(), id))
        else e.skip(x)
      }
      if (deleted) out.items.length = before
    } else r.skip(w)
  }
  return out
}
