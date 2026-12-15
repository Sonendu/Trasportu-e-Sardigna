// Configurazione frontend: URL e chiave pubblica (anon/publishable) del progetto
// Supabase. La chiave è pubblica per design: i dati sono protetti da RLS.
// I valori arrivano da app/.env (VITE_*), incorporati in build.

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!url || !key) {
  throw new Error(
    'Configurazione mancante: imposta VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY in app/.env'
  )
}

export const SUPABASE_URL = url.replace(/\/$/, '')
export const ANON_KEY = key
export const REST_BASE = `${SUPABASE_URL}/rest/v1`
export const FUNCTIONS_BASE = `${SUPABASE_URL}/functions/v1`
