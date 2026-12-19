// Posizione del dispositivo per tutto il sito (Sardegna e «Viaggia in continente»).
// La richiesta parte SOLO da un gesto dell'utente (tocco su «La mia posizione»,
// «Usa la mia posizione», «Fermate vicine»…): così il browser mostra il suo
// avviso di consenso. Un browser che ha già negato la posizione al sito non
// chiede più nulla: per questo gli errori spiegano DOVE sta il blocco
// (permesso del sito in Chrome oppure permesso di Android all'app) e come
// toglierlo, anche per il sito installato come app (PWA, senza barra indirizzi).

const ua = () => navigator.userAgent || ''
const isIOS = () => /iPad|iPhone|iPod/.test(ua()) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const isAndroid = () => /Android/i.test(ua())
const isInstalled = () => {
  try { return window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: minimal-ui)').matches || navigator.standalone === true } catch { return false }
}
const browserName = () => /SamsungBrowser/i.test(ua()) ? 'Samsung Internet' : /Firefox/i.test(ua()) ? 'Firefox' : /EdgA?\//i.test(ua()) ? 'Edge' : /OPR\//i.test(ua()) ? 'Opera' : 'Chrome'

// Stato del permesso senza chiedere nulla: 'granted' | 'prompt' | 'denied' | 'unknown'
export async function permissionState() {
  try {
    const p = await navigator.permissions?.query({ name: 'geolocation' })
    return p?.state || 'unknown'
  } catch {
    return 'unknown'
  }
}

// Testo per il permesso negato; con lo stato del permesso dice dove sta il blocco
export function blockedHelp(state = 'unknown') {
  const b = browserName()
  if (isIOS()) {
    return 'La posizione è bloccata. Su iPhone: Impostazioni › Privacy e sicurezza › Localizzazione (attiva) › Safari (o il browser che usi) › «Mentre usi l’app». In Safari tocca «aA» accanto all’indirizzo › Impostazioni sito web › Posizione › Consenti. Poi riprova.'
  }
  if (isAndroid()) {
    const site = isInstalled()
      ? `apri ${b} › ⋮ (in alto a destra) › Impostazioni › Impostazioni sito › Posizione: deve essere attiva («Chiedi prima di accedere»); se trasportuesardigna.it è tra i «Bloccati», toccalo › Consenti`
      : 'tocca ⓘ o il lucchetto accanto all’indirizzo › Autorizzazioni › Posizione › Consenti'
    const app = `Impostazioni del telefono › App › ${b}${isInstalled() ? ' e anche «Trasportu e Sardigna»' : ''} › Autorizzazioni › Posizione › Consenti, con la Geolocalizzazione del telefono attiva`
    const reload = isInstalled() ? 'Poi chiudi del tutto l’app (anche dalle app recenti) e riaprila.' : 'Poi ricarica la pagina.'
    if (state === 'denied') return `${b} ha bloccato la posizione per questo sito${isInstalled() ? ' (il permesso dato all’app in Android non basta)' : ''}: ${site}. ${reload}`
    if (state === 'granted' || state === 'prompt') return `Il sito ha il permesso, ma Android non dà la posizione a ${b}: ${app}. ${reload}`
    return `La posizione è bloccata. 1) ${site.charAt(0).toUpperCase() + site.slice(1)}. 2) ${app}. ${reload}`
  }
  return 'La posizione è bloccata per questo sito. Tocca il lucchetto (o ⓘ) accanto all’indirizzo › Autorizzazioni › Posizione › Consenti, e controlla che la localizzazione del dispositivo sia attiva. Poi riprova.'
}

// Messaggio per un errore di navigator.geolocation, con la diagnosi del blocco
export async function explainGeoError(err) {
  if (err?.code === 1) return blockedHelp(await permissionState())
  if (err?.code === 2) return 'Il telefono non riesce a trovare la posizione: attiva la Geolocalizzazione (GPS) e riprova, oppure scrivi un indirizzo.'
  if (err?.code === 3) return 'La posizione sta impiegando troppo: riprova (meglio all’aperto) oppure scrivi un indirizzo o una fermata.'
  return err?.message || 'Non è stato possibile leggere la posizione: scrivi un indirizzo o una fermata.'
}

export function getPosition({ highAccuracy = true, timeout = 15000, maximumAge = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!window.isSecureContext) return reject(new Error('La posizione funziona solo sul sito sicuro (https://trasportuesardigna.it).'))
    if (!navigator.geolocation) return reject(new Error('Questo browser non fornisce la posizione: scrivi un indirizzo o una fermata.'))
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy }),
      async (err) => {
        const e = new Error(await explainGeoError(err))
        e.code = err.code
        reject(e)
      },
      { enableHighAccuracy: highAccuracy, timeout, maximumAge },
    )
  })
}
