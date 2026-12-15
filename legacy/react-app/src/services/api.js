import { supabase } from './supabaseClient'

const FUNCTIONS_BASE = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`

// ---------------------------------------------------------------------
// Ricerca fermate: database (operatori importati) + CTM via Edge Function
// ---------------------------------------------------------------------

export async function searchStops(term, limit = 12) {
  const results = await Promise.allSettled([
    supabase.rpc('search_stops', { p_term: term, p_limit: limit }),
    fetch(`${FUNCTIONS_BASE}/ctm-cache?q=${encodeURIComponent(term)}&limit=${limit}`, {
      headers: ctmHeaders(),
    }).then((r) => (r.ok ? r.json() : { stops: [] })),
  ])
  const dbRows = results[0].status === 'fulfilled' ? results[0].value ?? [] : []
  const ctmRows = results[1].status === 'fulfilled' ? results[1].value?.stops ?? [] : []
  return [...dbRows.map(normalizeDbStop), ...ctmRows]
}

function normalizeDbStop(r) {
  return {
    id: r.id,
    gtfs_stop_id: r.gtfs_stop_id,
    name: r.name,
    latitude: r.latitude,
    longitude: r.longitude,
    operator_code: r.operator_code,
    operator_name: r.operator_name,
    external: false,
  }
}

function ctmHeaders() {
  return {
    apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
    Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
  }
}

// ---------------------------------------------------------------------
// Fermate vicine e mappa (database + PostGIS)
// ---------------------------------------------------------------------

export async function nearbyStops(lat, lon, radius = 800, limit = 30) {
  const { data, error } = await supabase.rpc('nearby_stops', {
    p_latitude: lat,
    p_longitude: lon,
    p_radius_m: radius,
    p_limit: limit,
  })
  if (error) throw error
  return data
}

export async function stopsInBBox(minLat, minLon, maxLat, maxLon, limit = 500) {
  const { data, error } = await supabase.rpc('stops_in_bbox', {
    p_min_lat: minLat,
    p_min_lon: minLon,
    p_max_lat: maxLat,
    p_max_lon: maxLon,
    p_limit: limit,
  })
  if (error) throw error
  return data
}

// ---------------------------------------------------------------------
// Partenze (database per gli operatori importati, CTM via edge function)
// ---------------------------------------------------------------------

export async function stopDepartures(stop, serviceDate, fromSeconds = null, limit = 20) {
  if (stop.external) {
    const url = `${FUNCTIONS_BASE}/ctm-cache?stop=${encodeURIComponent(stop.gtfs_stop_id)}&date=${serviceDate}&after=${fromSeconds ?? 0}&limit=${limit}`
    const res = await fetch(url, { headers: ctmHeaders() })
    if (!res.ok) throw new Error('errore nel caricamento delle partenze CTM')
    const data = await res.json()
    return data.departures ?? []
  }
  const { data, error } = await supabase.rpc('stop_departures', {
    p_stop_id: stop.id,
    p_service_date: serviceDate,
    p_from_seconds: fromSeconds,
    p_limit: limit,
  })
  if (error) throw error
  return data
}

// ---------------------------------------------------------------------
// Percorso di una corsa: tutte le fermate in ordine con orari
// ---------------------------------------------------------------------

export async function tripStopTimes(trip) {
  if (trip.external) {
    const url = `${FUNCTIONS_BASE}/ctm-cache?trip=${encodeURIComponent(trip.gtfs_trip_id)}`
    const res = await fetch(url, { headers: ctmHeaders() })
    if (!res.ok) throw new Error('errore nel caricamento del percorso CTM')
    const data = await res.json()
    return data.stops ?? []
  }
  const { data, error } = await supabase.rpc('trip_stop_times', {
    p_trip_id: trip.trip_id,
  })
  if (error) throw error
  return data
}

// ---------------------------------------------------------------------
// Ricerca itinerari (MVP: diretti + un cambio, operatori nel database)
// ---------------------------------------------------------------------

export async function searchItineraries(originId, destinationId, serviceDate, departAfterSeconds) {
  const { data, error } = await supabase.rpc('search_itineraries', {
    p_origin_stop_id: originId,
    p_destination_stop_id: destinationId,
    p_service_date: serviceDate,
    p_depart_after_seconds: departAfterSeconds,
  })
  if (error) throw error
  return data
}

// ---------------------------------------------------------------------
// Panoramica
// ---------------------------------------------------------------------

export async function overviewStats() {
  const { data, error } = await supabase.rpc('overview_stats')
  if (error) throw error
  return data
}

export async function feedStatus() {
  const { data, error } = await supabase
    .from('feeds')
    .select(
      'id, status, valid_from, valid_until, feed_version, last_imported_at, last_error, operator:operators(code, name)'
    )
    .order('last_imported_at', { ascending: false, nullsFirst: false })
  if (error) throw error
  return data
}

export async function serviceAlerts(limit = 20) {
  const { data, error } = await supabase
    .from('service_alerts')
    .select('id, header_text, description_text, severity, active_from, active_until, operator:operators(name)')
    .order('acquired_at', { ascending: false })
    .limit(limit)
  if (error) throw error
  return data
}

// ---------------------------------------------------------------------
// Preferiti (dati personali, protetti da RLS)
// ---------------------------------------------------------------------

export async function listFavorites() {
  const { data, error } = await supabase
    .from('user_favorites')
    .select('id, favorite_type, target_id, label, payload, created_at')
    .order('created_at', { ascending: false })
  if (error) throw error
  return data
}

export async function addStopFavorite(stop) {
  // le fermate CTM (esterne) salvano solo il nome: niente riga nel database
  const { error } = await supabase.from('user_favorites').insert({
    favorite_type: 'stop',
    target_id: null,
    label: stop.name,
    payload: { external: stop.external, gtfs_stop_id: stop.gtfs_stop_id },
  })
  if (error) throw error
}

export async function removeFavorite(favoriteId) {
  const { error } = await supabase.from('user_favorites').delete().eq('id', favoriteId)
  if (error) throw error
}

// ---------------------------------------------------------------------
// Formattazione orari
// ---------------------------------------------------------------------

export function secondsToClock(seconds) {
  if (seconds == null) return '—'
  const s = ((seconds % 86400) + 86400) % 86400
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

export function secondsToDuration(seconds) {
  if (seconds == null) return '—'
  const h = Math.floor(seconds / 3600)
  const m = Math.round((seconds % 3600) / 60)
  return h > 0 ? `${h}h ${m}min` : `${m}min`
}

/** "tra X min" tra l'ora di servizio (secondi) e l'ora corrente. */
export function minutesFromNow(departureSeconds, now = new Date()) {
  const nowSec = now.getHours() * 3600 + now.getMinutes() * 60
  const diff = departureSeconds - nowSec
  if (diff < -3600) return null // corsa già passata (giorno di servizio prima)
  if (diff < 0) return 'in partenza'
  return `tra ${Math.max(1, Math.round(diff / 60))} min`
}

export const ROUTE_TYPE_LABELS = {
  0: 'Tram',
  1: 'Metro',
  2: 'Treno',
  3: 'Autobus',
  4: 'Traghetto',
}
