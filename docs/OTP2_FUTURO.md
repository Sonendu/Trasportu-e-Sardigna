# OTP2 — rimandato (decisione 15/12/2026)

Motore di routing multimodale (fase 5 della guida): NON installato ora.
Serve un server dedicato (≥2 GB RAM) sempre acceso. Opzioni:

1. VPS (Hetzner/Contabo, ~5 €/mese) — OTP2 + estratto OSM Sardegna + feed GTFS.
2. Mac/mini di casa sempre acceso — zero costi, ma dipende dalla tua rete.
3. Fly.io/Railway container — a consumo, più costoso di un VPS.

Quando si parte serve: JDK 21, OTP2 v2.x bloccato nel repo (config in routing/),
estratto OSM Sardegna (Geofabrik), feed GTFS validati (già in pipeline Actions),
client GraphQL OTP2 lato backend (la REST API è stata rimossa nel 2025),
test di parità con search_itineraries su tratte campione prima del cutover.
Il cammino pedonale reale (prima/ultima miglio) dipende da questo lavoro.
