# Sicurezza

## Com'è protetto il sito
- **Intestazioni** (`app/public/_headers`): la Content-Security-Policy accetta script solo
  dal sito, dati solo da Supabase e Nominatim, immagini esterne solo da OpenStreetMap.
  Niente `<script>` scritti in `index.html`: vanno in un file (`app/public/boot.js`).
  Un nuovo servizio esterno va aggiunto a `connect-src` o `img-src`, altrimenti il browser lo blocca.
  `Referrer-Policy` non va messa a `no-referrer`: le mappe OSM richiedono il referer.
- **Testi dei gestori** (nomi di fermate e linee): sono dati di terzi. Usare `textContent`, oppure
  `esc()` con `innerHTML`, `bindPopup`, `bindTooltip` e `divIcon`: Leaflet interpreta l'HTML.
- **Database**: visitatori e utenti possono solo leggere gli orari; ognuno gestisce solo i propri
  preferiti (max 200, 100 kB l'uno). Le tabelle nuove nascono senza permessi: ogni migrazione
  deve avere RLS, policy e `grant select ... to anon, authenticated` se il sito le legge.
- **GitHub Actions**: azioni fissate a un commit; il token Cloudflare e la password del database
  arrivano solo allo step che li usa. Aggiornamenti mensili proposti da Dependabot.
- **Password**: minimo 8 caratteri nel sito. Il limite vero è quello di Supabase (vedi sotto).

## Da attivare a mano
1. Supabase → Authentication → impostazioni del provider Email: lunghezza minima 8.
2. Supabase → stessa area: «Leaked password protection» (può richiedere il piano a pagamento).
3. GitHub → Settings → sicurezza del codice: Dependabot alerts, Secret scanning, Push protection.
4. GitHub → Settings → regole dei rami: su `main` vietare force push ed eliminazione. NON imporre le pull
   request: il workflow `places-index` scrive direttamente su `main`.
5. Verifica in due passaggi su GitHub, Supabase, Cloudflare e sulla Gmail collegata.
