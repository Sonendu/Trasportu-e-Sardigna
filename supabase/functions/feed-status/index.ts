// Edge Function: feed-status
// Restituisce lo stato dei feed e l'ultima importazione riuscita.
// Deploy: supabase functions deploy feed-status --project-ref jmnwhdshmcfhhvitktjq
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

Deno.serve(async () => {
  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? ''
    )

    const { data, error } = await supabase
      .from('feeds')
      .select(
        'status, valid_from, valid_until, feed_version, last_imported_at, last_error, operator:operators(code, name)'
      )
      .order('last_imported_at', { ascending: false, nullsFirst: false })

    if (error) throw error

    return new Response(JSON.stringify({ feeds: data }), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), { status: 500 })
  }
})
