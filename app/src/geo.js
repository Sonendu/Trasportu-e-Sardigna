// Posizione del dispositivo per tutto il sito (Sardegna e «Viaggia in continente").
// La richiesta parte SOLO da un gesto dell'utente (tocco su «La mia posizione»,
// «Usa la mia posizione», «Fermate vicine»…): così il browser mostra il suo
// avviso di consenso. Gli errori hanno messaggi visibili e spiegano come
// sbloccare il permesso, perché un browser che ha già negato la posizione al
// sito non chiede più nulla.

const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

export function blockedHelp() {
  if (isIOS()) {
    return 'La posizione è bloccata. Su iPhone: Impostazioni › Privacy e sicurezza › Localizzazione (attiva), poi Safari (o il browser che usi) › «Mentre usi l’app»; in Safari tocca «aA» accanto all’indirizzo › Impostazioni sito web › Posizione › Consenti. Poi riprova.'
  }
  if (/Android/i.test(navigator.userAgent)) {
    return 'Il telefono non dà la posizione a questo sito. 1) Tocca ⓘ o il lucchetto accanto all’indirizzo › Autorizzazioni › Posizione › Consenti. 2) Se è già consentita: Impostazioni del telefono › App › Chrome (o il browser che usi) › Autorizzazioni › Posizione › Consenti, e attiva la Geolocalizzazione. Poi ricarica la pagina e riprova.'
  }
  return 'La posizione è bloccata per questo sito. Tocca il lucchetto (o ⓘ) accanto all’indirizzo › Autorizzazioni › Posizione › Consenti, e controlla che la localizzazione del dispositivo sia attiva. Poi riprova.'
}

// Stato del permesso senza chiedere nulla: 'granted' | 'prompt' | 'denied' | 'unknown'
export async function permissionState() {
  try {
    const p = await navigator.permissions?.query({ name: 'geolocation' })
    return p?.state || 'unknown'
  } catch {
    return 'unknown'
  }
}

export function getPosition({ highAccuracy = true, timeout = 15000, maximumAge = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!window.isSecureContext) return reject(new Error('La posizione funziona solo sul sito sicuro (https://trasportuesardigna.it).'))
    if (!navigator.geolocation) return reject(new Error('Questo browser non fornisce la posizione: scrivi un indirizzo o una fermata.'))
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy }),
      (err) => {
        const e = new Error(
          err.code === 1 ? blockedHelp()
            : err.code === 2 ? 'Il telefono non riesce a trovare la posizione: attiva la localizzazione (GPS) e riprova, oppure scrivi un indirizzo.'
              : 'La posizione sta impiegando troppo: riprova (meglio all’aperto) oppure scrivi un indirizzo o una fermata.')
        e.code = err.code
        reject(e)
      },
      { enableHighAccuracy: highAccuracy, timeout, maximumAge },
    )
  })
}
