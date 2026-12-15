// Edge Function: nearby-stops
// Espone le fermate vicine come endpoint leggero e protetto (rate-limit base).
// Deploy: supabase functions deploy nearby-stops --project-ref jmnwhdshmcfhhvitktjq
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const RATE_LIMIT_MS = 1000
let lastCall = 0

Deno.serve(async (req) => {
  try {
    const now = Date.now()
    if (now - lastCall < RATE_LIMIT_MS) {
      return new Response(JSON.stringify({ error: 'too many requests' }), { status: 429 })
    }
    lastCall = now

    const url = new URL(req.url)
    const lat = parseFloat(url.searchParams.get('lat') ?? '')
    const lon = parseFloat(url.searchParams.get('lon') ?? '')
    const radius = parseInt(url.searchParams.get('radius') ?? '800', 10)

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return new Response(JSON.stringify({ error: 'parametri lat e lon obbligatori' }), {
        status: 400,
      })
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? ''
    )

    const { data, error } = await supabase.rpc('nearby_stops', {
      p_latitude: lat,
      p_longitude: lon,
      p_radius_m: Math.min(Math.max(radius, 50), 5000),
      p_limit: 50,
    })

    if (error) throw error

    return new Response(JSON.stringify({ stops: data }), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), { status: 500 })
  }
})
