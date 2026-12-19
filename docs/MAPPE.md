# Mappe (controlli stile app di mappe) — `app/src/maptools.js`

Ogni mappa Leaflet del sito passa da `enhanceMap(map, opzioni)`:

- Sardegna: `initMap()` in `main.js` (mappe `journey`, `stops`, `line`, `network`);
- Roma: `makeMap(id, centro, zoom, opzioni)` in `continente.js` (`ctStopsMap`, `ctPlanMap`, `ctLineMap`, `ctMap`); gli strumenti sono in `map.tes`.

## Cosa aggiunge

| Funzione | Come funziona |
|---|---|
| Pulsanti | In basso a destra: «La mia posizione», + e −; in alto a destra: schermo intero. 44 px, `aria-label`, disattivati agli zoom limite. Lo zoom predefinito di Leaflet è tolto. |
| Posizione | Primo tocco → `watchPosition` (alta precisione, `maximumAge` 5 s). Punto blu, cerchio di precisione (max 2 km) e cono di direzione (solo se `speed` > 0,5 m/s). La mappa **segue**; trascinarla o zoomare a mano passa a **libera**; un tocco ricentra e segue; un tocco mentre segue **spegne** la posizione e toglie il punto. |
| Pausa | `IntersectionObserver` sulla mappa + `visibilitychange`: la lettura si ferma quando la mappa non si vede o la scheda è nascosta, e riparte da sola. |
| Lontananza | Opzione `near: { center, km, name }` (Roma: 40 km dal centro). Se la posizione è più lontana la mappa non la segue e compare «Sei lontano da Roma». |
| Rotella | Zoom solo con Ctrl/⌘ o a schermo intero (anche il pizzico del touchpad, che il browser manda come rotella con Ctrl). Altrimenti appare l'avviso «Per lo zoom usa Ctrl + rotella» e la pagina scorre. |
| Schermo intero | Solo CSS (`.mt-full` sulla `.map-card`, funziona anche su iPhone). Esc per uscire, `html.mt-noscroll` blocca lo scorrimento sotto. |
| Avvisi | `tools.busy(true/false)` mostra «Aggiorno…» in alto; `tools.hint(testo)` mostra un suggerimento fisso (es. «Avvicina la mappa per vedere le fermate»). |
| Vista ricordata | Opzione `key`: centro (4 decimali, ~10 m) e zoom in `localStorage` `tes:map:<key>`. Usata da `network` (Sardegna) e `roma-mappa` (Roma). Le altre mappe si adattano al contenuto e non la ricordano. |
| Scala | `L.control.scale` metrica, in basso a sinistra. |

## Aggiornamento mentre ci si muove

Le mappe che mostrano «tutto ciò che è nell'area» ricaricano al `moveend`:

- Sardegna, mappa della rete: `loadNetworkStops()` (debounce 350 ms, fermate dell'area visibile, da zoom 8);
- Roma, mappa live: `loadBigMap()` (debounce 300 ms; mezzi da zoom 13, fermate da zoom 15) e ogni 15 s in silenzio (senza «Aggiorno…»).

Quando la mappa segue la posizione, ogni spostamento del punto sposta la mappa e quindi ricarica l'area: è voluto (come nelle app di mappe). Le richieste contengono i confini del riquadro, mai le coordinate GPS: vedi privacy §2.4.

## Privacy (già riportata nelle pagine legali)

- La posizione non è letta all'apertura: serve sempre un tocco.
- Il punto blu è disegnato solo nel browser: `maptools.js` non invia coordinate.
- Chiavi locali nuove: `tes:map:<mappa>` (vista), più `tes:scope` e `ct-favline-<città>` (vedi `docs/CONTINENTE.md`).
- Privacy §2.4 e §11, Cookie §2 e §4, Accessibilità §1 aggiornate il 19/12/2026 sera.

## Test fatti (19/12/2026)

Chrome senza interfaccia, posizione simulata: controlli presenti; tocco → «segue» con punto al centro (scarto 0 px); trascinamento → «libera»; nuovo tocco → ricentra; terzo tocco → spenta e punto tolto; rotella senza Ctrl → avviso; schermo intero 388×771 su telefono e uscita con Esc; vista salvata; a Roma da Cagliari → «Sei lontano da Roma», poi a Termini → segue e centrata.

## Idee non ancora fatte

- Pressione lunga sulla mappa → «Parti da qui / Arriva qui».
- Bussola e mappa ruotata secondo la direzione (Leaflet non ruota le mappe senza estensioni).
- Mappa a tutta pagina come schermata iniziale (bozza nella tela Design).
