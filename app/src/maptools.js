// Controlli comuni delle mappe Leaflet, sul modello delle app di mappe:
// – pulsanti grandi (44 px): zoom +/−, «La mia posizione», schermo intero;
// – posizione con punto blu, cerchio di precisione e direzione di marcia,
//   aggiornata di continuo SOLO dopo il tocco su «La mia posizione»;
//   la mappa segue la persona finché non la sposta a mano (poi un tocco la
//   ricentra); la posizione si mette in pausa quando la mappa non è visibile o
//   la scheda è in secondo piano, e si spegne con un altro tocco;
// – rotella del mouse: zoom con Ctrl (⌘ su Mac) o a schermo intero, così la
//   pagina continua a scorrere; il pizzico del touchpad funziona come zoom;
// – scala metrica, avviso «Aggiorno…» durante i caricamenti, vista ricordata
//   (solo centro e zoom, solo in questo browser, chiave `tes:map:<nome>`).
// Niente coordinate escono dal dispositivo per colpa di questo modulo: il punto
// blu è disegnato in locale; chi chiama decide se usare la posizione (es. Roma
// carica le fermate dell'area visibile, come già succede spostando la mappa).

import L from 'leaflet'
import { explainGeoError } from './geo.js'

const VIEW_PREFIX = 'tes:map:'
const reduceMotion = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } }
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '')

const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  locate: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.4" class="mt-fill"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  exitFull: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
}
const svg = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`

function button(cls, icon, label) {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = `mt-btn ${cls}`
  b.innerHTML = svg(icon)
  b.setAttribute('aria-label', label)
  b.title = label
  return b
}

function haversineM(a, b) {
  const R = 6371000, toR = Math.PI / 180
  const dLat = (b[0] - a[0]) * toR, dLon = (b[1] - a[1]) * toR
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * toR) * Math.cos(b[0] * toR) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(x))
}

/** Vista salvata (centro e zoom) per la mappa `key`, oppure null. */
export function savedView(key) {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_PREFIX + key) || 'null')
    if (v && Number.isFinite(v.lat) && Number.isFinite(v.lon) && Number.isFinite(v.z)) return v
  } catch { /* archiviazione non disponibile */ }
  return null
}

/**
 * Aggiunge i controlli alla mappa. Opzioni:
 *  key       nome per ricordare la vista (null = non ricordare)
 *  near      { center:[lat,lon], km, name } se la posizione è più lontana di km,
 *            la mappa non la segue (es. «Sei lontano da Roma»)
 *  announce  funzione per i lettori di schermo
 * Restituisce { locate(), busy(on), hint(text|null), stopLocation() }.
 */
export function enhanceMap(map, opts = {}) {
  const container = map.getContainer()
  const announce = opts.announce || (() => {})
  container.classList.add('mt-map')

  // --- zoom con la rotella: Ctrl/⌘ o schermo intero ---------------------------
  map.scrollWheelZoom.disable()
  const hintBox = document.createElement('div')
  hintBox.className = 'mt-hint'
  hintBox.setAttribute('aria-hidden', 'true')
  container.append(hintBox)
  let hintTimer = 0, wheelAt = 0, wheelAcc = 0
  const flashHint = (text) => {
    hintBox.textContent = text
    hintBox.classList.add('show')
    clearTimeout(hintTimer)
    hintTimer = setTimeout(() => hintBox.classList.remove('show'), 1400)
  }
  container.addEventListener('wheel', (e) => {
    const full = container.closest('.mt-full')
    if (!(e.ctrlKey || e.metaKey || full)) {
      flashHint(`Per lo zoom usa ${isMac() ? '⌘' : 'Ctrl'} + rotella`)
      return
    }
    e.preventDefault()
    wheelAcc += e.deltaY
    const now = Date.now()
    if (now - wheelAt < 90 || Math.abs(wheelAcc) < 4) return
    wheelAt = now
    const step = Math.max(-1, Math.min(1, -wheelAcc / 100)) || (wheelAcc < 0 ? 1 : -1)
    wheelAcc = 0
    map.setZoomAround(map.mouseEventToContainerPoint(e), map.getZoom() + (Math.abs(step) < 0.5 ? Math.sign(step) * 0.5 : step), { animate: !reduceMotion() })
  }, { passive: false })

  // --- controlli -----------------------------------------------------------------
  if (map.zoomControl) map.removeControl(map.zoomControl)
  const zoomIn = button('mt-zoom-in', 'plus', 'Ingrandisci la mappa')
  const zoomOut = button('mt-zoom-out', 'minus', 'Riduci la mappa')
  const locBtn = button('mt-locate', 'locate', 'Mostra la mia posizione')
  locBtn.setAttribute('aria-pressed', 'false')
  const fullBtn = button('mt-fullscreen', 'full', 'Mappa a schermo intero')
  const Bar = L.Control.extend({
    options: { position: 'bottomright' },
    onAdd() {
      const box = L.DomUtil.create('div', 'mt-controls')
      const zoomGroup = L.DomUtil.create('div', 'mt-group', box)
      zoomGroup.append(zoomIn, zoomOut)
      box.prepend(locBtn)
      L.DomEvent.disableClickPropagation(box)
      L.DomEvent.disableScrollPropagation(box)
      return box
    },
  })
  const Top = L.Control.extend({
    options: { position: 'topright' },
    onAdd() {
      const box = L.DomUtil.create('div', 'mt-controls')
      box.append(fullBtn)
      L.DomEvent.disableClickPropagation(box)
      return box
    },
  })
  new Bar().addTo(map)
  new Top().addTo(map)
  L.control.scale({ position: 'bottomleft', imperial: false, maxWidth: 110 }).addTo(map)

  zoomIn.addEventListener('click', () => map.zoomIn(1, { animate: !reduceMotion() }))
  zoomOut.addEventListener('click', () => map.zoomOut(1, { animate: !reduceMotion() }))
  const syncZoom = () => {
    zoomIn.disabled = map.getZoom() >= map.getMaxZoom()
    zoomOut.disabled = map.getZoom() <= map.getMinZoom()
  }
  map.on('zoomend', syncZoom)
  syncZoom()

  // --- avviso «Aggiorno…» e suggerimenti ----------------------------------------
  const chip = document.createElement('div')
  chip.className = 'mt-chip'
  chip.hidden = true
  container.append(chip)
  let busyCount = 0
  const busy = (on, text = 'Aggiorno…') => {
    busyCount = Math.max(0, busyCount + (on ? 1 : -1))
    if (busyCount) { chip.textContent = text; chip.classList.add('busy'); chip.hidden = false }
    else { chip.classList.remove('busy'); if (!chip.dataset.hint) chip.hidden = true; else chip.textContent = chip.dataset.hint }
  }
  const hint = (text) => {
    if (text) chip.dataset.hint = text
    else delete chip.dataset.hint
    if (busyCount) return
    chip.textContent = text || ''
    chip.hidden = !text
  }

  // --- schermo intero (anche su iPhone: niente Fullscreen API, solo CSS) --------
  const host = container.closest('.map-card') || container
  let placeholder = null
  const setFull = (on) => {
    if (on === host.classList.contains('mt-full')) return
    host.classList.toggle('mt-full', on)
    document.documentElement.classList.toggle('mt-noscroll', on)
    fullBtn.innerHTML = svg(on ? 'exitFull' : 'full')
    const label = on ? 'Esci dallo schermo intero' : 'Mappa a schermo intero'
    fullBtn.setAttribute('aria-label', label)
    fullBtn.title = label
    if (on) { placeholder = document.activeElement; host.setAttribute('role', 'dialog'); host.setAttribute('aria-label', 'Mappa a schermo intero') }
    else { host.removeAttribute('role'); host.removeAttribute('aria-label'); placeholder?.focus?.() }
    setTimeout(() => map.invalidateSize(), 60)
    announce(on ? 'Mappa a schermo intero. Premi Esc per uscire.' : 'Mappa nella pagina.')
  }
  fullBtn.addEventListener('click', () => setFull(!host.classList.contains('mt-full')))
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && host.classList.contains('mt-full')) setFull(false) })

  // --- vista ricordata -------------------------------------------------------------
  if (opts.key) {
    let t = 0
    map.on('moveend', () => {
      clearTimeout(t)
      t = setTimeout(() => {
        const c = map.getCenter()
        try { localStorage.setItem(VIEW_PREFIX + opts.key, JSON.stringify({ lat: +c.lat.toFixed(4), lon: +c.lng.toFixed(4), z: map.getZoom() })) } catch { /* pieno o non disponibile */ }
      }, 400)
    })
  }

  // --- posizione: punto blu, precisione, direzione, «segui» ---------------------
  // mode: off | searching | follow | free (posizione visibile, mappa spostata a mano)
  let mode = 'off', watchId = null, last = null, dot = null, ring = null, cone = null, firstFix = true, farNotice = false
  const setMode = (m) => {
    mode = m
    locBtn.dataset.mode = m
    locBtn.setAttribute('aria-pressed', String(m === 'follow'))
    const label = { off: 'Mostra la mia posizione', searching: 'Cerco la tua posizione…', follow: 'La mappa ti segue. Tocca per smettere di usare la posizione', free: 'Centra la mappa su di me' }[m]
    locBtn.setAttribute('aria-label', label)
    locBtn.title = label
  }
  setMode('off')
  const tooFar = (ll) => opts.near && haversineM(ll, opts.near.center) > opts.near.km * 1000
  const draw = (pos) => {
    const ll = [pos.coords.latitude, pos.coords.longitude]
    last = ll
    const acc = Math.min(pos.coords.accuracy || 0, 2000)
    if (!ring) ring = L.circle(ll, { radius: acc, className: 'mt-acc', weight: 1, interactive: false }).addTo(map)
    else ring.setLatLng(ll).setRadius(acc)
    if (!dot) {
      dot = L.marker(ll, { icon: L.divIcon({ className: 'mt-me', html: '<span class="mt-me-cone"></span><span class="mt-me-dot"></span>', iconSize: [44, 44], iconAnchor: [22, 22] }), keyboard: false, interactive: false, zIndexOffset: 2000 }).addTo(map)
    } else dot.setLatLng(ll)
    cone = dot.getElement()?.querySelector('.mt-me-cone')
    const h = pos.coords.heading
    if (cone) {
      if (Number.isFinite(h) && (pos.coords.speed || 0) > 0.5) { cone.style.transform = `rotate(${h}deg)`; cone.hidden = false }
      else cone.hidden = true
    }
    if (tooFar(ll)) {
      if (!farNotice) { farNotice = true; hint(`Sei lontano da ${opts.near.name}: la mappa non ti segue.`); setTimeout(() => hint(null), 5000); announce(`Sei lontano da ${opts.near.name}.`) }
      if (mode === 'searching') setMode('free')
      return
    }
    if (mode === 'searching' || mode === 'follow') {
      if (firstFix) map.setView(ll, Math.max(map.getZoom(), 16), { animate: !reduceMotion() })
      else if (map._animatingZoom) map.once('zoomend', () => { if (mode === 'follow' && last) map.panTo(last, { animate: !reduceMotion() }) })
      else map.panTo(ll, { animate: !reduceMotion(), duration: 0.6 })
      if (mode === 'searching') { setMode('follow'); announce('Mappa centrata sulla tua posizione. Ti seguo mentre ti sposti.') }
    }
    firstFix = false
  }
  const startWatch = () => {
    if (watchId != null || !navigator.geolocation) return
    watchId = navigator.geolocation.watchPosition(draw, async (err) => {
      stopWatch()
      const msg = await explainGeoError(err)
      if (err?.code === 1 || mode === 'searching') { setMode('off'); clearDot() }
      hint(msg.length > 110 ? 'Posizione non disponibile: tocca di nuovo per i dettagli.' : msg)
      setTimeout(() => hint(null), 6000)
      announce(msg)
      locBtn.dataset.error = msg
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 })
  }
  const stopWatch = () => { if (watchId != null) { navigator.geolocation.clearWatch(watchId); watchId = null } }
  const clearDot = () => { for (const l of [dot, ring]) if (l) map.removeLayer(l); dot = ring = cone = null; last = null }
  const locate = () => {
    if (!window.isSecureContext || !navigator.geolocation) { hint('Questo browser non fornisce la posizione.'); setTimeout(() => hint(null), 5000); return }
    if (locBtn.dataset.error && mode === 'off') { const m = locBtn.dataset.error; delete locBtn.dataset.error; hint(m); setTimeout(() => hint(null), 12000); announce(m) }
    if (mode === 'follow') { stopWatch(); clearDot(); setMode('off'); announce('Posizione spenta.'); return }
    if (mode === 'free' && last && !tooFar(last)) {
      setMode('follow'); map.setView(last, Math.max(map.getZoom(), 16), { animate: !reduceMotion() }); startWatch(); return
    }
    // posizione lontana o vecchia: si chiede una lettura nuova
    if (mode === 'free') stopWatch()
    firstFix = true; farNotice = false
    setMode('searching')
    startWatch()
  }
  locBtn.addEventListener('click', locate)
  // spostare la mappa a mano smette di seguire (come nelle app di mappe)
  map.on('dragstart', () => { if (mode === 'follow') setMode('free') })
  map.on('zoomstart', (e) => { if (mode === 'follow' && e?.originalEvent) setMode('free') })

  // pausa quando la mappa non si vede o la scheda è in secondo piano
  let onScreen = true
  const sync = () => {
    const active = mode !== 'off' && onScreen && !document.hidden
    if (active) startWatch(); else stopWatch()
  }
  try {
    new IntersectionObserver((entries) => { onScreen = entries.some((e) => e.isIntersecting); sync() }).observe(container)
  } catch { /* vecchi browser: resta attiva finché non la si spegne */ }
  document.addEventListener('visibilitychange', sync)

  return { locate, busy, hint, stopLocation: () => { stopWatch(); clearDot(); setMode('off') }, setFull }
}
