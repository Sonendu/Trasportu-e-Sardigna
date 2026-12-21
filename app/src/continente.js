// «Viaggia in continente»: fermate, attese in tempo reale, linee, mappa dei
// mezzi e avvisi per le città fuori dalla Sardegna (Roma, Torino, Milano).
// Colori degli orari come Probus: verde = tempo reale, grigio = da orario.

import L from 'leaflet'
import { enhanceMap, savedView } from './maptools.js'
import { CITIES, continenteApi as api } from './continente-api.js'
import { getPosition, explainGeoError } from './geo.js'
import { mountTimetable, romeToday } from './timetable.js'
import { askLineView, mountModeSwitch, addDirectionArrows } from './linemenu.js'
import { sortFavs, sortControl, points, distLabel, onFavSort } from './favsort.js'

const $id = (id) => document.getElementById(id)
const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || false

function el(tag, cls, text) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text != null) e.textContent = text
  return e
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v) } catch { return fallback }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* archiviazione non disponibile */ }
  },
}

const clockFmt = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' })
const clock = (epoch) => (epoch ? clockFmt.format(new Date(epoch * 1000)) : '—')
const nowS = () => Math.floor(Date.now() / 1000)

function ago(epoch) {
  if (!epoch) return ''
  const s = Math.max(0, nowS() - epoch)
  if (s < 60) return `${s} s fa`
  return `${Math.round(s / 60)} min fa`
}

// --- orari stile Probus ------------------------------------------------------

function timeInfo(dep) {
  const when = dep.expected ?? dep.scheduled
  if (dep.status === 'cancelled') return { text: 'Soppressa', cls: 'is-cancelled', label: `corsa soppressa, era prevista alle ${clock(dep.scheduled)}` }
  if (dep.status === 'skipped') return { text: 'Non ferma', cls: 'is-skipped', label: 'la corsa non effettua questa fermata' }
  if (dep.status === 'live' && dep.expected) {
    const mins = Math.round((dep.expected - nowS()) / 60)
    const text = mins <= 0 ? 'In arrivo' : mins < 60 ? `${mins} min` : clock(dep.expected)
    return { text, cls: 'is-live', live: true, label: `in tempo reale: ${mins <= 0 ? 'in arrivo' : mins < 60 ? `tra ${mins} minuti` : `alle ${clock(dep.expected)}`}` }
  }
  if (dep.status === 'stale') return { text: clock(when), cls: 'is-stale', label: `da orario alle ${clock(when)} (dato live non aggiornato)` }
  return { text: clock(when), cls: 'is-scheduled', label: `da orario alle ${clock(when)}` }
}

// «4 min» → numero grande e unità piccola (stile Transit/Probus)
function appendTime(node, info) {
  const m = /^(\d+) min$/.exec(info.text)
  if (m) node.append(el('span', 'ct-num', m[1]), el('span', 'ct-unit', 'min'))
  else node.append(document.createTextNode(info.text))
}

function occupancyEl(occ) {
  if (!occ?.level) return null
  const o = el('span', 'ct-occ')
  o.dataset.level = String(occ.level)
  o.setAttribute('role', 'img')
  o.setAttribute('aria-label', `Affollamento: ${occ.label}`)
  o.title = `Affollamento: ${occ.label}`
  o.append(el('i'), el('i'), el('i'))
  return o
}

function lineBadge(route, big = false) {
  const b = el('span', `ct-line${big ? ' big' : ''}`, route?.short || '?')
  b.dataset.mode = route?.mode || 'bus'
  if (route?.color) {
    b.style.background = route.color
    b.style.color = route.text_color || '#fff'
  }
  b.setAttribute('aria-label', `${modeName(route?.mode)} ${route?.short || ''}`)
  return b
}

function modeName(mode) {
  return { bus: 'Bus', tram: 'Tram', metro: 'Metro', treno: 'Treno', filobus: 'Filobus', funicolare: 'Funicolare', traghetto: 'Battello' }[mode] || 'Linea'
}

function liveIcon() {
  const i = el('span', 'ct-live-icon')
  i.setAttribute('aria-hidden', 'true')
  return i
}

// --- mappe -------------------------------------------------------------------

function makeMap(id, center, zoom, tools = {}) {
  const node = $id(id)
  if (!node) return null
  try {
    const map = L.map(node, { zoomControl: true, scrollWheelZoom: false, preferCanvas: true }).setView(center, zoom)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    }).addTo(map)
    try {
      const sv = tools.key ? savedView(tools.key) : null
      if (sv) map.setView([sv.lat, sv.lon], sv.z)
      map.tes = enhanceMap(map, tools)
    } catch (e) { console.warn('Controlli mappa non disponibili', e) }
    if ('ResizeObserver' in window) {
      let raf = 0
      new ResizeObserver(() => {
        cancelAnimationFrame(raf)
        raf = requestAnimationFrame(() => { if (node.offsetWidth && node.offsetHeight) map.invalidateSize() })
      }).observe(node)
    }
    return map
  } catch {
    return null
  }
}

function vehicleIcon(v) {
  const color = v.route?.color || ({ tram: '#d96d0e', metro: '#b11c2e' }[v.route?.mode] || '#1c4f9c')
  const text = v.route?.text_color || '#fff'
  const rot = Number.isFinite(v.bearing) ? `<span class="arrow" style="transform:rotate(${Math.round(v.bearing)}deg)"></span>` : ''
  return L.divIcon({
    className: '',
    html: `<span class="ct-vmark" style="background:${esc(color)};color:${esc(text)}">${rot}${esc((v.route?.short || '').slice(0, 4))}</span>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
  })
}

function stopIcon(color) {
  return L.divIcon({ className: '', html: `<span class="ct-smark" style="border-color:${esc(color || '#1c4f9c')}"></span>`, iconSize: [12, 12], iconAnchor: [6, 6] })
}

function vehiclePopup(v) {
  const parts = [`<strong>${esc(modeName(v.route?.mode))} ${esc(v.route?.short || '')}</strong>`]
  if (v.headsign) parts.push(`→ ${esc(v.headsign)}`)
  if (v.label) parts.push(`Vettura ${esc(v.label)}`)
  if (v.occupancy) parts.push(`Affollamento: ${esc(v.occupancy.label)}`)
  if (v.updated_at) parts.push(`<small>Posizione di ${esc(ago(v.updated_at))}</small>`)
  return parts.join('<br>')
}

// ---------------------------------------------------------------------------

export function initContinente({ announce, onTab } = {}) {
  const root = $id('screen-continente')
  if (!root) return { show() {}, hide() {} }
  const say = (msg) => { const live = $id('ctLive'); if (live) live.textContent = msg; announce?.(msg) }

  const st = {
    visible: false,
    city: store.get('ct-city', CITIES[0].id),
    meta: null,
    // dopo un cambio di città la pagina si ricarica sulla stessa scheda
    tab: (() => { try { const t = sessionStorage.getItem('ct-tab-reload'); sessionStorage.removeItem('ct-tab-reload'); return t || 'trip' } catch { return 'trip' } })(),
    stop: null,
    board: null,
    sort: store.get('ct-sort', 'line'),
    stopsList: [],
    lines: null,
    lineMode: 'route',
    line: null,
    lineDir: 0,
    trip: null,
    maps: {},
    layers: { stops: [], line: [], bigStops: [], bigVeh: [] },
    timers: {},
    searchCtl: null,
  }
  if (!CITIES.some((c) => c.id === st.city)) st.city = CITIES[0].id
  const cityCfg = () => CITIES.find((c) => c.id === st.city) || CITIES[0]
  const favKey = () => `ct-fav-${st.city}`
  const favLineKey = () => `ct-favline-${st.city}`
  const favChanged = () => { try { window.dispatchEvent(new CustomEvent('tes:favorites')) } catch { /* vecchi browser */ } }

  // --- città -----------------------------------------------------------------
  function renderCities() {
    const box = $id('ctCities')
    box.replaceChildren()
    // città raggruppate per stato (ordine di CITIES)
    const groups = []
    for (const c of CITIES) {
      const id = c.country?.id || 'it'
      let g = groups.find((x) => x.id === id)
      if (!g) groups.push((g = { id, country: c.country || { name: 'Italia', flag: '🇮🇹' }, cities: [] }))
      g.cities.push(c)
    }
    for (const g of groups) {
      const row = el('div', 'ct-country')
      row.setAttribute('role', 'group')
      const name = el('span', 'ct-country-name')
      name.id = `ctCountry-${g.id}`
      name.append(el('span', 'ct-flag', g.country.flag || ''), document.createTextNode(g.country.name))
      name.firstChild.setAttribute('aria-hidden', 'true')
      row.setAttribute('aria-labelledby', name.id)
      const pills = el('div', 'ct-country-cities')
      row.append(name, pills)
      box.append(row)
      g.box = pills
    }
    for (const c of CITIES) {
      const target = groups.find((x) => x.cities.includes(c)).box
      const b = el('button', 'ct-city')
      b.type = 'button'
      b.setAttribute('role', 'radio')
      b.setAttribute('aria-checked', String(c.id === st.city))
      const mark = el('span', 'ct-city-mark', c.name.slice(0, 2).toUpperCase())
      mark.setAttribute('aria-hidden', 'true')
      // colori dello stemma del Comune
      if (c.colors) { b.style.setProperty('--city-bg', c.colors.bg); b.style.setProperty('--city-fg', c.colors.fg) }
      const t = el('span')
      t.append(el('strong', '', c.name), el('span', 'ct-city-sub', `${c.region} · ${c.operators}`))
      b.append(mark, t)
      b.addEventListener('click', () => selectCity(c.id))
      target.append(b)
    }
    const soon = el('button', 'ct-city')
    soon.type = 'button'
    soon.disabled = true
    soon.setAttribute('role', 'radio')
    soon.setAttribute('aria-checked', 'false')
    const t = el('span')
    t.append(el('strong', '', 'Altre città'), el('span', 'ct-city-sub', 'In arrivo'))
    const mark = el('span', 'ct-city-mark', '+')
    mark.style.background = 'var(--sand-200)'
    mark.style.color = 'var(--muted)'
    soon.append(mark, t)
    groups[groups.length - 1].box.append(soon)
  }

  function selectCity(id) {
    if (id === st.city) return
    st.city = id
    store.set('ct-city', id)
    // tabellone, mappe, linee e percorso dipendono dalla città: si riparte puliti
    // ricaricando la pagina sulla stessa scheda (cambiare città è raro)
    say(`Carico ${cityCfg().name}…`)
    try { sessionStorage.setItem('ct-tab-reload', st.tab) } catch {}
    history.replaceState(null, '', '#continente')
    location.reload()
  }

  function rtStatusText(rt) {
    const box = $id('ctRtStatus')
    box.replaceChildren()
    const dot = el('span', 'dot')
    dot.setAttribute('aria-hidden', 'true')
    const tu = rt?.trip_updates
    box.classList.toggle('is-live', !!tu?.available)
    let msg
    if (cityCfg().realtime === false) msg = `A ${cityCfg().name} il gestore non pubblica dati aperti in tempo reale: mostriamo gli orari programmati`
    else if (tu?.available) msg = `Tempo reale attivo · dati del gestore aggiornati ${ago(tu.feed_timestamp)}`
    else if (tu?.feed_timestamp) msg = `Tempo reale non aggiornato (ultimo dato ${ago(tu.feed_timestamp)}): mostriamo gli orari programmati`
    else msg = 'Tempo reale non disponibile in questo momento: mostriamo gli orari programmati'
    box.append(dot, document.createTextNode(msg))
  }

  async function loadMeta() {
    const c = cityCfg()
    $id('ctSource').innerHTML = `Dati: <a href="${esc(c.source.url)}" target="_blank" rel="noopener">${esc(c.source.name)}</a> (open data). ${c.realtime === false ? 'Per questa città sono disponibili solo gli orari programmati.' : "Il tempo reale è quello inviato dal gestore; senza previsione mostriamo l'orario programmato."}`
    try {
      st.meta = await api.meta(st.city)
      rtStatusText(st.meta.realtime)
      const built = st.meta.built_at ? new Date(st.meta.built_at).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Rome' }) : ''
      const extras = st.meta.extra_sources?.length ? st.meta.extra_sources : (cityCfg().extraSources || [])
      for (const x of extras) {
        // attribuzione richiesta dalla licenza (es. CC BY 4.0 per i treni Trenitalia)
        const a = document.createElement('a')
        a.href = x.page; a.target = '_blank'; a.rel = 'noopener'; a.textContent = x.attribution || x.name
        $id('ctSource').append(' Treni: ', a, '. Per i treni non c\'è tempo reale: orari programmati.')
      }
      $id('ctSource').insertAdjacentText('beforeend', ` Orario aggiornato il ${built}.`)
      loadAlertsCount()
    } catch (e) {
      const box = $id('ctRtStatus')
      box.classList.remove('is-live')
      box.textContent = `Orari di ${c.name} non disponibili al momento: ${e.message}`
    }
  }

  // --- schede ----------------------------------------------------------------
  const tabs = [...root.querySelectorAll('[data-ct-tab]')]
  function selectTab(name, focus = false) {
    st.tab = name
    for (const t of tabs) {
      const on = t.dataset.ctTab === name
      t.setAttribute('aria-selected', String(on))
      t.tabIndex = on ? 0 : -1
      $id(`ctPanel-${t.dataset.ctTab}`).hidden = !on
      if (on && focus) t.focus()
    }
    if (name === 'trip' && plan.map) setTimeout(() => plan.map.invalidateSize(), 60)
    if (name === 'stops') ensureStopsMap()
    if (name === 'lines') loadLines()
    if (name === 'map') ensureBigMap()
    if (name === 'alerts') loadAlerts()
    for (const m of Object.values(st.maps)) if (m) setTimeout(() => m.invalidateSize(), 60)
    schedule()
    onTab?.(name)
  }
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => selectTab(t.dataset.ctTab))
    t.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
      if (!d) return
      e.preventDefault()
      selectTab(tabs[(i + d + tabs.length) % tabs.length].dataset.ctTab, true)
    })
  })

  // --- ricerca fermate (autocompletamento) ------------------------------------
  const input = $id('ctStopInput'), options = $id('ctStopOptions')
  let suggestTimer = 0, activeIdx = -1, suggestions = []

  function closeSuggest() {
    options.hidden = true
    input.setAttribute('aria-expanded', 'false')
    input.removeAttribute('aria-activedescendant')
    activeIdx = -1
  }

  function renderSuggest(list) {
    suggestions = list
    options.replaceChildren()
    if (!list.length) {
      options.append(el('div', 'suggestion-pending', 'Nessuna fermata trovata.'))
    }
    list.forEach((s, i) => {
      const b = el('button', 'suggestion')
      b.type = 'button'
      b.id = `ctOpt${i}`
      b.setAttribute('role', 'option')
      b.append(el('strong', '', s.name), el('span', '', `${s.code ? `Palina ${s.code} · ` : ''}${(s.lines || []).map((l) => l.short).slice(0, 10).join(' · ') || 'Fermata'}`))
      b.addEventListener('mousedown', (e) => e.preventDefault())
      b.addEventListener('click', () => { closeSuggest(); selectStop(s) })
      options.append(b)
    })
    options.hidden = false
    input.setAttribute('aria-expanded', 'true')
  }

  input.addEventListener('input', () => {
    clearTimeout(suggestTimer)
    const q = input.value.trim()
    if (q.length < 2) { closeSuggest(); return }
    suggestTimer = setTimeout(async () => {
      st.searchCtl?.abort()
      st.searchCtl = new AbortController()
      try {
        renderSuggest(await api.search(st.city, q, { signal: st.searchCtl.signal }))
      } catch (e) {
        if (e?.name !== 'AbortError') { options.replaceChildren(el('div', 'suggestion-pending', e.message)); options.hidden = false }
      }
    }, 220)
  })
  input.addEventListener('keydown', (e) => {
    if (options.hidden) return
    const items = [...options.querySelectorAll('.suggestion')]
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      activeIdx = (activeIdx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
      items.forEach((it, i) => it.setAttribute('aria-selected', String(i === activeIdx)))
      if (items[activeIdx]) input.setAttribute('aria-activedescendant', items[activeIdx].id)
    } else if (e.key === 'Enter' && activeIdx >= 0 && suggestions[activeIdx]) {
      e.preventDefault()
      const s = suggestions[activeIdx]
      closeSuggest()
      selectStop(s)
    } else if (e.key === 'Escape') closeSuggest()
  })
  input.addEventListener('blur', () => setTimeout(closeSuggest, 150))

  $id('ctStopForm').addEventListener('submit', async (e) => {
    e.preventDefault()
    const q = input.value.trim()
    if (!q) return
    closeSuggest()
    try {
      const list = await api.search(st.city, q)
      renderStopList(list, `${list.length} risultati per «${q}»`)
      if (list.length === 1) selectStop(list[0])
    } catch (err) {
      $id('ctStopList').replaceChildren(el('div', 'error-box', err.message))
    }
  })

  $id('ctNearby').addEventListener('click', () => findNearby())

  function findNearby() {
    const btn = $id('ctNearby')
    if (!navigator.geolocation) { $id('ctListMeta').textContent = 'Posizione non disponibile su questo dispositivo.'; return }
    btn.disabled = true
    btn.textContent = 'Cerco…'
    navigator.geolocation.getCurrentPosition(async (pos) => {
      let { latitude: lat, longitude: lon } = pos.coords
      const c = cityCfg()
      let note = ''
      if (haversine(lat, lon, c.center[0], c.center[1]) > 40000) {
        note = `Sei lontano da ${c.name}: ti mostriamo le fermate del centro.`
        ;[lat, lon] = c.center
      }
      try {
        const list = await api.nearby(st.city, lat, lon, 700)
        renderStopList(list, note || `${list.length} fermate entro 700 m`, [lat, lon])
        say(note || `${list.length} fermate vicine trovate.`)
      } catch (e) {
        $id('ctStopList').replaceChildren(el('div', 'error-box', e.message))
      } finally {
        btn.disabled = false
        btn.textContent = 'Vicino a me'
      }
    }, async (err) => {
      btn.disabled = false
      btn.textContent = 'Vicino a me'
      $id('ctListMeta').textContent = await explainGeoError(err)
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 })
  }

  function stopCard(s) {
    const b = el('button', 'ct-stop')
    b.type = 'button'
    if (st.stop?.id === s.id) b.setAttribute('aria-current', 'true')
    const t = el('div')
    t.append(el('h3', '', s.name), el('p', '', s.code ? `Palina ${s.code}` : 'Fermata'))
    const badges = el('div', 'ct-badges')
    ;(s.lines || []).slice(0, 14).forEach((l) => badges.append(lineBadge(l)))
    t.append(badges)
    b.append(t)
    if (s.distance_m != null) b.append(el('span', 'ct-stop-dist', `${s.distance_m} m`))
    b.addEventListener('click', () => selectStop(s))
    return b
  }

  function renderStopList(list, meta, here) {
    st.stopsList = list
    $id('ctListMeta').textContent = meta || ''
    const box = $id('ctStopList')
    box.replaceChildren()
    if (!list.length) box.append(el('div', 'empty-state', 'Nessuna fermata trovata. Prova con un altro nome o con il numero della palina.'))
    list.forEach((s) => box.append(stopCard(s)))
    const map = ensureStopsMap()
    if (!map) return
    clearLayers(map, 'stops')
    const pts = []
    for (const s of list) {
      const m = L.marker([s.lat, s.lon], { icon: stopIcon('#173d32'), title: s.name }).addTo(map)
      m.bindPopup(`<strong>${esc(s.name)}</strong>${s.code ? `<br>Palina ${esc(s.code)}` : ''}`)
      m.on('click', () => selectStop(s))
      st.layers.stops.push(m)
      pts.push([s.lat, s.lon])
    }
    if (here) {
      st.layers.stops.push(L.circleMarker(here, { radius: 7, color: '#fff', weight: 3, fillColor: '#1769aa', fillOpacity: 1 }).addTo(map).bindPopup('La tua posizione'))
      pts.push(here)
    }
    if (pts.length) map.fitBounds(pts, { padding: [30, 30], maxZoom: 17 })
    $id('ctStopsMapMeta').textContent = `${list.length} fermate`
  }

  function clearLayers(map, key) {
    for (const l of st.layers[key]) map.removeLayer(l)
    st.layers[key] = []
  }

  function ensureStopsMap() {
    if (!st.maps.stops) st.maps.stops = makeMap('ctStopsMap', cityCfg().center, 13, { near: { center: cityCfg().center, km: 40, name: cityCfg().name }, announce: say })
    return st.maps.stops
  }

  // --- preferiti locali --------------------------------------------------------
  function favorites() { return store.get(favKey(), []) }
  // punti dei preferiti per l'ordine «Più vicini» (caricati una volta se mancano)
  function favPts(kind, f) {
    if (kind === 'stop') return points(`ct:${st.city}:stop:${f.id}`, f.lat != null ? [[f.lat, f.lon]] : null, () => api.board(st.city, f.id, 1).then((d) => [[d.stop.lat, d.stop.lon]]))
    return points(`ct:${st.city}:line:${f.id}`, null, () => api.line(st.city, f.id).then((d) => d.directions.flatMap((x) => x.stops.map((s) => [s.lat, s.lon]))))
  }
  const favRank = (list) => (f, i) => f.t ?? (list.length - i)
  function sortRow(container, id) {
    container.querySelector(':scope > .fav-sort-row')?.remove()
    container.querySelector(':scope > h2, :scope > h3, :scope > .service-chips-label')?.after(sortControl(id))
  }
  function renderFavorites() {
    const list = favorites()
    $id('ctSaved').hidden = !list.length
    const box = $id('ctSavedList')
    box.replaceChildren()
    if (list.length > 1) sortRow($id('ctSaved'), 'ctSavedSort')
    for (const { item: f, dist } of sortFavs(list, { name: (x) => x.name, added: favRank(list), pts: (x) => favPts('stop', x) })) {
      const b = el('button', 'ct-chip', f.name)
      b.type = 'button'
      if (dist != null) b.append(el('small', 'fav-dist', distLabel(dist)))
      if (f.code) b.title = `Palina ${f.code}`
      b.addEventListener('click', () => selectStop(f))
      box.append(b)
    }
    const fav = $id('ctFavorite')
    fav.textContent = st.stop && list.some((f) => f.id === st.stop.id) ? 'Salvata' : 'Salva'
  }
  $id('ctFavorite').addEventListener('click', () => {
    if (!st.stop) return
    let list = favorites()
    const has = list.some((f) => f.id === st.stop.id)
    list = has ? list.filter((f) => f.id !== st.stop.id) : [{ id: st.stop.id, name: st.stop.name, code: st.stop.code, lat: st.stop.lat, lon: st.stop.lon, t: Date.now() }, ...list].slice(0, 12)
    store.set(favKey(), list)
    renderFavorites()
    favChanged()
    say(has ? 'Fermata rimossa dalle tue fermate.' : 'Fermata salvata nelle tue fermate.')
  })

  onFavSort(() => { try { renderFavorites(); renderLineFavorites() } catch { /* sezione non pronta */ } })

  // --- tabellone --------------------------------------------------------------
  async function selectStop(s, opts = {}) {
    st.stop = { id: s.id, name: s.name, code: s.code, lat: s.lat, lon: s.lon }
    store.set(`ct-last-${st.city}`, st.stop)
    if (!opts.quiet && st.tab !== 'stops') selectTab('stops')
    input.value = s.name
    root.querySelectorAll('.ct-stop').forEach((c) => c.removeAttribute('aria-current'))
    $id('ctBoardTitle').textContent = s.name
    $id('ctBoardSub').textContent = s.code ? `Palina ${s.code} · carico le attese…` : 'Carico le attese…'
    renderFavorites()
    if (!st.stopsList.some((x) => x.id === s.id) && s.lat != null) renderStopList([s], 'Fermata selezionata')
    else root.querySelectorAll('.ct-stop').forEach((c, i) => { if (st.stopsList[i]?.id === s.id) c.setAttribute('aria-current', 'true') })
    const map = ensureStopsMap()
    if (map && s.lat != null) map.setView([s.lat, s.lon], Math.max(map.getZoom(), 16), { animate: !reduceMotion })
    await loadBoard()
    if (!opts.quiet && window.innerWidth < 880) $id('ctBoard').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' })
  }

  async function loadBoard(silent = false) {
    if (!st.stop) return
    const btn = $id('ctRefresh')
    btn.disabled = true
    if (!silent) btn.textContent = 'Aggiorno…'
    try {
      const data = await api.board(st.city, st.stop.id, 120)
      if (data.stop?.id !== st.stop.id) return
      st.board = data
      Object.assign(st.stop, { lat: data.stop.lat, lon: data.stop.lon, code: data.stop.code, name: data.stop.name })
      renderBoard()
      rtStatusText(data.realtime)
    } catch (e) {
      if (!silent) $id('ctDepartures').replaceChildren(el('div', 'error-box', e.message))
    } finally {
      btn.disabled = false
      btn.textContent = 'Aggiorna'
      $id('ctFavorite').disabled = false
    }
  }
  $id('ctRefresh').addEventListener('click', () => loadBoard())

  root.querySelectorAll('[data-ct-sort]').forEach((b) => b.addEventListener('click', () => {
    st.sort = b.dataset.ctSort
    store.set('ct-sort', st.sort)
    renderBoard()
  }))

  function alertBox(a) {
    const box = el('div', 'ct-alert')
    box.setAttribute('role', 'note')
    box.append(el('strong', '', a.title))
    if (a.description && a.description !== a.title) box.append(el('p', '', a.description))
    if (a.routes?.length) {
      const b = el('div', 'ct-badges')
      a.routes.slice(0, 20).forEach((r) => b.append(lineBadge({ short: r.short, color: r.color, text_color: r.text_color })))
      box.append(b)
    }
    const when = [a.start ? `dal ${new Date(a.start * 1000).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Rome' })}` : '', a.end ? `al ${new Date(a.end * 1000).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Rome' })}` : ''].filter(Boolean).join(' ')
    if (when || a.url) {
      const sm = el('small', '', when)
      if (a.url) {
        const link = el('a', '', ' Dettagli')
        link.href = a.url
        link.target = '_blank'
        link.rel = 'noopener'
        sm.append(link)
      }
      box.append(sm)
    }
    return box
  }

  function timeButton(dep, first) {
    const info = timeInfo(dep)
    const b = el('button', `ct-time ${info.cls}${first ? ' first' : ''}`)
    b.type = 'button'
    if (info.live) b.append(liveIcon())
    appendTime(b, info)
    const occ = info.live ? occupancyEl(dep.occupancy) : null
    if (occ) b.append(occ)
    b.setAttribute('aria-label', `${info.label}${dep.occupancy ? `, ${dep.occupancy.label}` : ''}. Apri le fermate della corsa`)
    b.title = dep.status === 'live' && dep.scheduled ? `Previsto ${clock(dep.expected)} (da orario ${clock(dep.scheduled)})` : info.label
    b.addEventListener('click', () => openTrip(dep))
    return b
  }

  function renderBoard() {
    const data = st.board
    if (!data) return
    const box = $id('ctDepartures')
    box.replaceChildren()
    const deps = data.departures || []
    const liveCount = deps.filter((d) => d.status === 'live').length
    $id('ctBoardTitle').textContent = data.stop.name
    $id('ctBoardSub').textContent = `${data.stop.code ? `Palina ${data.stop.code} · ` : ''}${deps.length} passaggi nelle prossime 2 ore · ${liveCount} in tempo reale`
    $id('ctBoardTools').hidden = false
    const here = $id('ctLinesHere')
    here.replaceChildren()
    const badges = el('div', 'ct-badges')
    ;(data.stop.lines || []).forEach((l) => badges.append(lineChip(l, data.stop)))
    here.append(badges)
    root.querySelectorAll('[data-ct-sort]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.ctSort === st.sort)))
    const ab = $id('ctBoardAlerts')
    ab.replaceChildren()
    const alerts = data.alerts || []
    if (alerts.length) {
      // avvisi compattati in una riga: le attese restano in cima anche sul telefono
      const det = el('details', 'ct-alerts-fold')
      const sum = el('summary')
      const lines = [...new Set(alerts.flatMap((a) => (a.routes || []).map((r) => r.short)))].slice(0, 8)
      sum.append(el('span', 'ct-alerts-icon', '!'), el('span', '', `${alerts.length} ${alerts.length === 1 ? 'avviso' : 'avvisi'} del gestore${lines.length ? ` · linee ${lines.join(', ')}` : ''}`))
      det.append(sum)
      alerts.forEach((a) => det.append(alertBox(a)))
      ab.append(det)
    }

    if (!deps.length) {
      box.append(el('div', 'empty-state', 'Nessun passaggio previsto nelle prossime 2 ore per questa fermata.'))
    } else if (st.sort === 'line') {
      const groups = new Map()
      for (const d of deps) {
        const k = `${d.route.id}|${d.headsign}`
        if (!groups.has(k)) groups.set(k, [])
        groups.get(k).push(d)
      }
      for (const list of groups.values()) {
        const first = list[0]
        const row = el('article', 'ct-row')
        const head = el('div', 'ct-row-head')
        head.append(el('strong', '', first.headsign))
        const sub = [modeName(first.route.mode), first.route.agency].filter(Boolean)
        const veh = list.find((d) => d.status === 'live' && d.vehicle?.label)
        if (veh) sub.push(`vettura ${veh.vehicle.label}`)
        head.append(el('span', '', sub.join(' · ')))
        const times = el('div', 'ct-times')
        list.slice(0, 3).forEach((d, i) => times.append(timeButton(d, i === 0)))
        row.append(lineChip(first.route, st.stop, true), head, times)
        box.append(row)
      }
    } else {
      for (const d of deps.slice(0, 40)) {
        const info = timeInfo(d)
        const row = el('button', 'ct-time-row')
        row.type = 'button'
        const head = el('div', 'ct-row-head')
        head.append(el('strong', '', d.headsign))
        const meta = [modeName(d.route.mode)]
        if (d.status === 'live' && d.scheduled && Math.abs(d.delay_s || 0) >= 60) meta.push(`${d.delay_s > 0 ? 'ritardo' : 'anticipo'} ${Math.round(Math.abs(d.delay_s) / 60)} min`)
        if (d.vehicle?.label) meta.push(`vettura ${d.vehicle.label}`)
        if (d.first_stop) meta.push('parte da qui')
        head.append(el('span', '', meta.join(' · ')))
        const when = el('div', 'ct-when')
        const t = el('span', `ct-time first ${info.cls}`)
        if (info.live) t.append(liveIcon())
        appendTime(t, info)
        const occ = info.live ? occupancyEl(d.occupancy) : null
        if (occ) t.append(occ)
        when.append(t, el('small', '', d.status === 'live' ? 'TEMPO REALE' : d.status === 'cancelled' ? 'SOPPRESSA' : d.status === 'skipped' ? 'NON FERMA' : `DA ORARIO`))
        row.append(lineBadge(d.route, true), head, when)
        row.setAttribute('aria-label', `${modeName(d.route.mode)} ${d.route.short} verso ${d.headsign}, ${info.label}. Apri le fermate della corsa`)
        row.addEventListener('click', () => openTrip(d))
        box.append(row)
      }
    }
    const rt = data.realtime?.trip_updates
    $id('ctBoardNote').textContent = rt?.available
      ? `In verde le attese in tempo reale del gestore (aggiornate ${ago(rt.feed_timestamp)}), in grigio gli orari programmati. Tocca un orario per vedere la corsa.`
      : 'Il gestore non sta inviando previsioni in tempo reale: tutti gli orari sono quelli programmati (in grigio).'
    say(`${data.stop.name}: ${deps.length} passaggi, ${liveCount} in tempo reale.`)
  }

  // --- corsa ------------------------------------------------------------------
  const tripDialog = $id('ctTripDialog')
  $id('ctTripClose').addEventListener('click', () => tripDialog.close())
  tripDialog.addEventListener('close', () => { st.trip = null })
  tripDialog.addEventListener('click', (e) => { if (e.target === tripDialog) tripDialog.close() })

  async function openTrip(dep) {
    if (dep.rt_only) {
      st.trip = { dep, data: null }
      renderTripFallback(dep)
      if (!tripDialog.open) tripDialog.showModal()
      return
    }
    st.trip = { dep, data: null }
    $id('ctTripTitle').textContent = `${modeName(dep.route.mode)} ${dep.route.short} → ${dep.headsign}`
    $id('ctTripSub').textContent = 'Carico le fermate…'
    $id('ctTripStops').replaceChildren()
    $id('ctTripVehicle').replaceChildren()
    if (!tripDialog.open) tripDialog.showModal()
    await loadTrip()
  }

  function renderTripFallback(dep) {
    $id('ctTripTitle').textContent = `${modeName(dep.route.mode)} ${dep.route.short} → ${dep.headsign}`
    $id('ctTripSub').textContent = 'Corsa comunicata solo in tempo reale: l\'elenco completo delle fermate non è nell\'orario pubblicato.'
    $id('ctTripStops').replaceChildren()
    $id('ctTripVehicle').replaceChildren()
  }

  async function loadTrip() {
    const t = st.trip
    if (!t || t.dep.rt_only) return
    try {
      const data = await api.trip(st.city, t.dep.trip_id, t.dep.service_date)
      if (st.trip !== t) return
      t.data = data
      renderTrip()
    } catch (e) {
      $id('ctTripSub').textContent = e.message
    }
  }

  function renderTrip() {
    const data = st.trip?.data
    if (!data) return
    $id('ctTripTitle').textContent = `${modeName(data.route.mode)} ${data.route.short} → ${data.headsign}`
    const live = data.stops.some((s) => s.status === 'live')
    $id('ctTripSub').textContent = data.cancelled ? 'Corsa soppressa dal gestore.' : live ? 'Orari in tempo reale dove disponibili (in verde).' : 'Orari programmati (nessuna previsione live per questa corsa).'
    const vbox = $id('ctTripVehicle')
    vbox.replaceChildren(lineBadge(data.route, true))
    if (data.vehicle) {
      vbox.append(el('span', '', `Vettura ${data.vehicle.label || ''}${data.vehicle.status ? ` · ${data.vehicle.status}` : ''}${data.vehicle.updated_at ? ` · posizione di ${ago(data.vehicle.updated_at)}` : ''}`))
      const occ = occupancyEl(data.vehicle.occupancy)
      if (occ) {
        const o = el('span')
        o.append(occ, document.createTextNode(` ${data.vehicle.occupancy.label}`))
        vbox.append(o)
      }
    } else vbox.append(el('span', '', data.route.agency || ''))
    const list = $id('ctTripStops')
    list.replaceChildren()
    const vehStop = data.vehicle?.stop_id
    for (const s of data.stops) {
      const li = el('li')
      if (s.passed) li.classList.add('passed')
      if (st.stop && s.id === st.stop.id) li.classList.add('is-here')
      if (vehStop && s.id === vehStop) li.classList.add('vehicle-here')
      const node = el('span', 'ct-node')
      node.setAttribute('aria-hidden', 'true')
      const name = el('span', 'ct-stopname', s.name)
      const tt = el('span', 'ct-tt')
      const info = timeInfo({ ...s, scheduled: s.scheduled, expected: s.expected, status: s.status })
      if (s.status === 'live' && s.expected) {
        if (Math.abs(s.expected - s.scheduled) >= 60) tt.append(el('s', '', clock(s.scheduled)))
        const t = el('span', 'ct-time is-live')
        t.append(liveIcon(), document.createTextNode(clock(s.expected)))
        tt.append(t)
      } else {
        tt.append(el('span', `ct-time ${info.cls}`, s.status === 'skipped' ? 'Non ferma' : clock(s.scheduled)))
      }
      if (vehStop && s.id === vehStop) name.append(el('span', 'ct-veh-here', ' · il mezzo è qui'))
      li.append(node, name, tt)
      list.append(li)
    }
    const here = list.querySelector('.vehicle-here') || list.querySelector('.is-here')
    if (here) here.scrollIntoView({ block: 'center' })
  }

  // --- viaggio da A a B --------------------------------------------------------
  const plan = { from: null, to: null, when: 'now', result: null, selected: 0, map: null, layers: [], ctl: null }
  const fromIn = $id('ctFrom'), toIn = $id('ctTo'), whenIn = $id('ctWhen')
  const MY_POS = { label: 'La mia posizione', kind: 'mypos' }

  function placeInput(input, box, side) {
    let timerStops = 0, timerGeo = 0, idx = -1, items = []
    const close = () => { box.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); idx = -1 }
    const choose = (p) => {
      close()
      if (p.kind !== 'mypos') { plan[side] = p; input.value = p.label; return }
      // la richiesta parte subito dal tocco: così il browser mostra l'avviso di consenso
      const err = $id('ctPlanError')
      err.textContent = ''
      input.value = 'Cerco la tua posizione…'
      locate().then((pos) => {
        plan[side] = { ...MY_POS, ...pos, at: Date.now() }
        input.value = MY_POS.label
        const c = cityCfg()
        if (haversine(pos.lat, pos.lon, c.center[0], c.center[1]) > 40000) err.textContent = `Sei lontano da ${c.name}: per il viaggio scegli un punto in città.`
      }).catch((e) => { plan[side] = null; input.value = ''; err.textContent = e.message })
    }
    function render(stops, places, pendingGeo) {
      items = [MY_POS, ...stops.map((s) => ({ label: s.name, sub: `Fermata${s.code ? ` · palina ${s.code}` : ''}${s.lines?.length ? ` · ${s.lines.slice(0, 6).map((l) => l.short).join(' ')}` : ''}`, lat: s.lat, lon: s.lon, kind: 'stop' })), ...places.map((p) => ({ label: p.label, sub: p.subtitle || 'Indirizzo', lat: p.lat, lon: p.lon, kind: 'place' }))]
      box.replaceChildren()
      items.forEach((it, i) => {
        const b = el('button', 'suggestion')
        b.type = 'button'
        b.id = `${box.id}-${i}`
        b.setAttribute('role', 'option')
        b.append(el('strong', '', it.kind === 'mypos' ? '📍 La mia posizione' : it.label), el('span', '', it.kind === 'mypos' ? 'Usa la posizione del telefono' : it.sub))
        b.addEventListener('mousedown', (e) => e.preventDefault())
        b.addEventListener('click', () => choose(it))
        box.append(b)
      })
      if (pendingGeo) box.append(el('div', 'suggestion-pending', 'Cerco anche indirizzi e luoghi…'))
      box.hidden = false
      input.setAttribute('aria-expanded', 'true')
    }
    input.addEventListener('focus', () => { if (!input.value.trim()) render([], [], false) })
    input.addEventListener('input', () => {
      plan[side] = null
      clearTimeout(timerStops); clearTimeout(timerGeo)
      const q = input.value.trim()
      if (q.length < 2) { render([], [], false); return }
      let stops = []
      timerStops = setTimeout(async () => {
        try { stops = (await api.search(st.city, q)).slice(0, 6) } catch { stops = [] }
        if (input.value.trim() === q) render(stops, [], q.length >= 4)
      }, 200)
      if (q.length >= 4) {
        timerGeo = setTimeout(async () => {
          const places = await api.geocode(st.city, q).catch(() => [])
          if (input.value.trim() === q) render(stops, places, false)
        }, 750)
      }
    })
    input.addEventListener('keydown', (e) => {
      if (box.hidden) return
      const els = [...box.querySelectorAll('.suggestion')]
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        idx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + els.length) % els.length
        els.forEach((x, i) => x.setAttribute('aria-selected', String(i === idx)))
        if (els[idx]) input.setAttribute('aria-activedescendant', els[idx].id)
      } else if (e.key === 'Enter' && idx >= 0 && items[idx]) { e.preventDefault(); choose(items[idx]) }
      else if (e.key === 'Escape') close()
    })
    input.addEventListener('blur', () => setTimeout(close, 150))
  }
  placeInput(fromIn, $id('ctFromOptions'), 'from')
  placeInput(toIn, $id('ctToOptions'), 'to')
  $id('ctSwap').addEventListener('click', () => {
    ;[plan.from, plan.to] = [plan.to, plan.from]
    ;[fromIn.value, toIn.value] = [toIn.value, fromIn.value]
  })
  root.querySelectorAll('[data-ct-when]').forEach((b) => b.addEventListener('click', () => {
    plan.when = b.dataset.ctWhen
    root.querySelectorAll('[data-ct-when]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)))
    whenIn.hidden = plan.when !== 'at'
    if (plan.when === 'at' && !whenIn.value) {
      const d = new Date(Date.now() + 15 * 60000)
      const pad = (n) => String(n).padStart(2, '0')
      whenIn.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
    }
  }))

  // posizione del telefono (messaggi chiari se è bloccata: vedi geo.js)
  const locate = () => getPosition({ timeout: 15000 })

  async function resolvePoint(side, input) {
    let p = plan[side]
    if (!p && input.value.trim()) {
      // testo scritto senza scegliere: prima fermata o indirizzo che corrisponde
      const q = input.value.trim()
      const stops = await api.search(st.city, q).catch(() => [])
      if (stops[0]) p = { label: stops[0].name, lat: stops[0].lat, lon: stops[0].lon, kind: 'stop' }
      else {
        const places = await api.geocode(st.city, q).catch(() => [])
        if (places[0]) p = { label: places[0].label, lat: places[0].lat, lon: places[0].lon, kind: 'place' }
      }
      if (p) { plan[side] = p; input.value = p.label }
    }
    if (!p) throw new Error(side === 'from' ? 'Scegli da dove parti.' : 'Scegli dove vuoi arrivare.')
    if (p.kind === 'mypos') {
      // posizione già letta al tocco: si rilegge solo se ha più di 2 minuti
      const pos = p.lat != null && Date.now() - (p.at || 0) < 120000 ? { lat: p.lat, lon: p.lon } : await locate()
      if (p.lat == null || Date.now() - (p.at || 0) >= 120000) plan[side] = { ...MY_POS, ...pos, at: Date.now() }
      const c = cityCfg()
      if (haversine(pos.lat, pos.lon, c.center[0], c.center[1]) > 40000) throw new Error(`Sei lontano da ${c.name}: scegli un punto di partenza in città.`)
      return { ...p, ...pos }
    }
    return p
  }

  async function runPlan(silent = false) {
    const err = $id('ctPlanError'), go = $id('ctPlanGo')
    err.textContent = ''
    let from, to
    try {
      from = await resolvePoint('from', fromIn)
      to = await resolvePoint('to', toIn)
    } catch (e) { if (!silent) err.textContent = e.message; return }
    let time = nowS()
    if (plan.when === 'at' && whenIn.value) time = Math.floor(new Date(whenIn.value).getTime() / 1000)
    if (!silent) {
      go.disabled = true
      go.textContent = 'Cerco…'
      $id('ctPlanResults').replaceChildren(el('p', 'ct-meta', 'Calcolo i percorsi…'))
    }
    try {
      const res = await api.plan(st.city, from, to, time)
      plan.result = { ...res, fromLabel: from.label, toLabel: to.label }
      plan.points = { from, to }
      if (!silent) { plan.selected = 0; plan.extra = [] }
      else plan.extra = (plan.extra || []).filter((x) => x.departure >= nowS() - 60)
      renderPlan()
      rtStatusText(res.realtime)
      if (!silent) say(`${res.itineraries.length} soluzioni trovate.`)
    } catch (e) {
      if (!silent) $id('ctPlanResults').replaceChildren(el('div', 'error-box', e.message))
    } finally {
      go.disabled = false
      go.textContent = 'Cerca percorso'
    }
  }
  $id('ctPlanForm').addEventListener('submit', (e) => { e.preventDefault(); runPlan() })

  const walkIcon = () => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '2'); s.setAttribute('stroke-linecap', 'round')
    s.innerHTML = '<circle cx="13" cy="4" r="2"/><path d="m9 20 3-6 3 3v5M7 12l3-4 4 1 3 4M10 8l-2 6"/>'
    return s
  }
  const mins = (s) => `${Math.max(1, Math.round(s / 60))} min`
  const legTime = (leg, which) => {
    const sched = which === 'dep' ? leg.departure : leg.arrival
    const live = which === 'dep' ? leg.departure_live : leg.arrival_live
    return { sched, live, when: live ?? sched }
  }

  // soluzioni della ricerca + quelle aggiunte con «Soluzioni successive», senza doppioni
  function planList() {
    const seen = new Set(), out = []
    for (const x of [...(plan.result?.itineraries || []), ...(plan.extra || [])]) {
      const k = x.key || `${x.departure}|${x.arrival}|${x.lines}`
      if (seen.has(k)) continue
      seen.add(k); out.push(x)
    }
    return out.sort((a, b) => a.arrival - b.arrival || a.departure - b.departure)
  }

  async function loadMorePlans(btn) {
    const its = planList()
    if (!its.length || !plan.points) return
    const time = Math.max(...its.map((x) => x.departure)) + 60
    btn.disabled = true
    btn.textContent = 'Cerco…'
    try {
      const res = await api.plan(st.city, plan.points.from, plan.points.to, time)
      const keys = new Set(its.map((x) => x.key))
      const add = (res.itineraries || []).filter((x) => !keys.has(x.key))
      plan.extra = [...(plan.extra || []), ...add]
      renderPlan()
      say(add.length ? `${add.length} soluzioni in più, con partenze successive.` : 'Nessun\u2019altra soluzione nelle prossime ore.')
      if (!add.length) { btn.disabled = true; btn.textContent = 'Nessun\u2019altra soluzione' }
    } catch (e) {
      btn.disabled = false
      btn.textContent = 'Riprova: soluzioni successive'
      say(e.message)
    }
  }

  function renderPlan() {
    const r = plan.result
    const box = $id('ctPlanResults')
    box.replaceChildren()
    const its = planList()
    $id('ctPlanMeta').textContent = `${r.fromLabel} → ${r.toLabel}`
    if (r.walk_only && r.walk_only.distance_m <= 1200) {
      const w = el('div', 'ct-meta')
      w.textContent = `A piedi: ${r.walk_only.distance_m} m, circa ${mins(r.walk_only.duration_s)}.`
      box.append(w)
    }
    if (!its.length) {
      box.append(el('div', 'empty-state', r.no_stops_nearby
        ? 'Non ci sono fermate di bus, tram o metro entro 900 m dalla partenza o dall\u2019arrivo.'
        : 'Nessun percorso trovato a quest\u2019ora con bus, tram e metro (fino a 3 cambi). Prova un altro orario.'))
      $id('ctPlanDetail').hidden = true
      return
    }
    its.forEach((it, i) => {
      const card = el('button', 'ct-itin')
      card.type = 'button'
      card.setAttribute('aria-current', String(i === plan.selected))
      const top = el('div', 'ct-itin-top')
      top.append(el('strong', '', `${clock(it.departure)} → ${clock(it.arrival)}`), el('span', 'dur', mins(it.duration_s)))
      const chain = el('div', 'ct-itin-chain')
      const transit = it.legs.filter((l) => l.mode === 'transit')
      it.legs.forEach((l, j) => {
        if (l.mode === 'walk') {
          if (!l.distance_m) return
          const w = el('span', 'ct-walk'); w.append(walkIcon(), document.createTextNode(String(Math.round(l.distance_m)) + ' m')); chain.append(w)
        } else chain.append(lineBadge(l.route))
        if (j < it.legs.length - 1 && (l.mode === 'transit' || l.distance_m)) chain.append(el('span', 'sep', '›'))
      })
      if (chain.lastChild?.classList?.contains('sep')) chain.lastChild.remove()
      const foot = el('div', 'ct-itin-foot')
      const first = transit[0]
      const t = timeInfo({ status: first.status === 'live' && first.departure_live ? 'live' : 'scheduled', expected: first.departure_live, scheduled: first.departure })
      const tt = el('span', `ct-time ${t.cls}`)
      if (t.live) tt.append(liveIcon())
      tt.append(document.createTextNode(t.live ? t.text : clock(first.departure)))
      foot.append(document.createTextNode(`${modeName(first.route.mode)} ${first.route.short} da ${first.from.name}`), tt)
      const occ = occupancyEl(first.occupancy)
      if (occ) foot.append(occ)
      foot.append(document.createTextNode(` · ${it.transfers === 0 ? 'diretto' : `${it.transfers} ${it.transfers === 1 ? 'cambio' : 'cambi'}`} · a piedi ${Math.round(it.walk_m)} m`))
      card.append(top, chain, foot)
      card.setAttribute('aria-label', `Partenza ${clock(it.departure)}, arrivo ${clock(it.arrival)}, ${mins(it.duration_s)}, ${transit.map((l) => `${modeName(l.route.mode)} ${l.route.short}`).join(', ')}. Apri il dettaglio`)
      card.addEventListener('click', () => { plan.selected = i; renderPlan(); if (window.innerWidth < 880) $id('ctPlanDetail').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' }) })
      box.append(card)
    })
    const more = el('button', 'ct-plan-more', 'Soluzioni successive')
    more.type = 'button'
    more.addEventListener('click', () => loadMorePlans(more))
    box.append(more)
    renderItinerary(its[Math.min(plan.selected, its.length - 1)])
  }

  function renderItinerary(it) {
    const det = $id('ctPlanDetail')
    det.hidden = false
    $id('ctPlanDetailTitle').textContent = `${clock(it.departure)} → ${clock(it.arrival)} · ${mins(it.duration_s)}`
    $id('ctPlanDetailSub').textContent = `${it.transfers === 0 ? 'Senza cambi' : `${it.transfers} ${it.transfers === 1 ? 'cambio' : 'cambi'}`} · a piedi ${Math.round(it.walk_m)} m${it.live ? ' · in verde gli orari in tempo reale' : ''}`
    const ol = $id('ctPlanLegs')
    // l'aggiornamento automatico ridisegna le tappe: si tengono aperte le «Mostra le fermate» già aperte
    const itKey = (it.legs || []).map((l) => `${l.mode}:${l.trip_id || ''}:${l.route?.id || ''}`).join('|')
    const wasOpen = ol.dataset.key === itKey ? [...ol.querySelectorAll('details')].map((d) => d.open) : []
    ol.dataset.key = itKey
    ol.replaceChildren()
    for (const l of it.legs) {
      const li = el('li', l.mode === 'walk' ? 'walk' : 'transit')
      const color = l.mode === 'transit' ? (l.route.color || ({ tram: '#d96d0e', metro: '#b11c2e' }[l.route.mode] || '#1c4f9c')) : null
      if (color) li.style.setProperty('--leg-color', color)
      li.append(el('span', 'node'))
      const head = el('div', 'leg-head')
      if (l.mode === 'walk') {
        if (!l.distance_m && !l.transfer) continue
        head.append(el('span', 'leg-time', clock(l.start)), el('span', 'leg-place', l.from.name))
        const info = el('div', 'leg-info')
        info.append(walkIcon(), document.createTextNode(l.distance_m ? `A piedi ${Math.round(l.distance_m)} m, circa ${mins(l.end - l.start)}${l.to.name !== 'Arrivo' ? ` fino a ${l.to.name}` : ''}` : `Cambio a ${l.to.name}`))
        li.append(head, info)
      } else {
        const d = legTime(l, 'dep'), a = legTime(l, 'arr')
        const ti = el('span', `leg-time ct-time ${l.departure_live ? 'is-live' : 'is-scheduled'}`)
        if (l.departure_live) ti.append(liveIcon())
        ti.append(document.createTextNode(clock(d.when)))
        head.append(ti, el('span', 'leg-place', `${l.from.name}${l.from.code ? ` (${l.from.code})` : ''}`))
        const info = el('div', 'leg-info')
        info.append(lineChip(l.route, l.from?.id ? { id: l.from.id, name: l.from.name } : null), document.createTextNode(`→ ${l.headsign}`))
        const occ = occupancyEl(l.occupancy)
        if (occ) info.append(occ)
        const info2 = el('div', 'leg-info')
        const at = el('span', `ct-time ${l.arrival_live ? 'is-live' : 'is-scheduled'}`, clock(a.when))
        info2.append(document.createTextNode(`${l.num_stops} ${l.num_stops === 1 ? 'fermata' : 'fermate'} · scendi a ${l.to.name} alle`), at)
        if (l.departure_live && Math.abs(l.delay_s || 0) >= 60) info2.append(document.createTextNode(`(${l.delay_s > 0 ? 'ritardo' : 'anticipo'} ${Math.round(Math.abs(l.delay_s) / 60)} min)`))
        const lb = el('button', 'ct-leg-line', `Linea ${l.route.short}: percorso, fermate e orari`)
        lb.type = 'button'
        lb.addEventListener('click', () => chooseLine(l.route.id, l.route, l.from?.id ? { stopId: l.from.id, stopName: l.from.name } : null))
        const dd = el('details')
        dd.append(el('summary', '', 'Mostra le fermate'))
        const sl = el('ol')
        l.stops.forEach((s) => {
          const it2 = el('li')
          if (s.id) {
            const b = el('button', 'ct-leg-stop', `${clock(s.time)} · ${s.name}`)
            b.type = 'button'
            b.setAttribute('aria-label', `${s.name}: vedi le attese`)
            b.addEventListener('click', () => selectStop({ id: s.id, name: s.name, code: s.code, lat: s.lat, lon: s.lon }))
            it2.append(b)
          } else it2.textContent = `${clock(s.time)} · ${s.name}`
          sl.append(it2)
        })
        dd.append(sl)
        if (wasOpen[ol.querySelectorAll('details').length]) dd.open = true
        li.append(head, info, info2, lb, dd)
      }
      ol.append(li)
    }
    const end = el('li', 'walk')
    end.append(el('span', 'node'))
    const h = el('div', 'leg-head')
    h.append(el('span', 'leg-time', clock(it.arrival)), el('span', 'leg-place', `Arrivo · ${plan.result.toLabel}`))
    end.append(h)
    ol.append(end)
    // mappa
    if (!plan.map) plan.map = makeMap('ctPlanMap', cityCfg().center, 13, { near: { center: cityCfg().center, km: 40, name: cityCfg().name }, announce: say })
    const map = plan.map
    if (!map) return
    for (const x of plan.layers) map.removeLayer(x)
    plan.layers = []
    const pts = []
    for (const l of it.legs) {
      if (l.mode === 'walk') {
        if (!l.distance_m) continue
        const line = [[l.from.lat, l.from.lon], [l.to.lat, l.to.lon]]
        plan.layers.push(L.polyline(line, { color: '#6b7480', weight: 4, dashArray: '4 8' }).addTo(map))
        pts.push(...line)
      } else {
        const color = l.route.color || ({ tram: '#d96d0e', metro: '#b11c2e' }[l.route.mode] || '#1c4f9c')
        const line = l.stops.map((s) => [s.lat, s.lon])
        plan.layers.push(L.polyline(line, { color, weight: 6, opacity: .85 }).addTo(map))
        plan.layers.push(L.marker(line[0], { icon: stopIcon(color), title: l.from.name }).addTo(map).bindPopup(`<strong>${esc(l.from.name)}</strong><br>${esc(modeName(l.route.mode))} ${esc(l.route.short)} alle ${esc(clock(l.departure_live ?? l.departure))}`))
        plan.layers.push(L.marker(line[line.length - 1], { icon: stopIcon(color), title: l.to.name }).addTo(map))
        pts.push(...line)
      }
    }
    const r = plan.result
    plan.layers.push(L.circleMarker([r.from.lat, r.from.lon], { radius: 8, color: '#fff', weight: 3, fillColor: '#173d32', fillOpacity: 1 }).addTo(map).bindPopup('Partenza'))
    plan.layers.push(L.circleMarker([r.to.lat, r.to.lon], { radius: 8, color: '#fff', weight: 3, fillColor: '#b42318', fillOpacity: 1 }).addTo(map).bindPopup('Arrivo'))
    pts.push([r.from.lat, r.from.lon], [r.to.lat, r.to.lon])
    setTimeout(() => { map.invalidateSize(); map.fitBounds(pts, { padding: [20, 20] }) }, 50)
  }

  // --- linee -------------------------------------------------------------------
  const lineInput = $id('ctLineInput')
  // linee preferite: come le fermate, salvate solo su questo dispositivo
  function lineFavorites() { return store.get(favLineKey(), []) }
  function renderLineFavorites() {
    const list = lineFavorites()
    $id('ctLineFavs').hidden = !list.length
    const box = $id('ctLineFavsList')
    box.replaceChildren()
    if (list.length > 1) sortRow($id('ctLineFavs'), 'ctLineFavSort')
    for (const { item: f, dist } of sortFavs(list, { name: (x) => `${x.short} ${x.long || ''}`, added: favRank(list), pts: (x) => favPts('line', x) })) {
      const b = el('button', 'fav-line-chip')
      b.type = 'button'
      b.append(lineBadge(f), el('span', '', f.long || modeName(f.mode)))
      if (dist != null) b.append(el('small', 'fav-dist', distLabel(dist)))
      b.addEventListener('click', () => chooseLine(f.id, f))
      box.append(b)
    }
    const btn = $id('ctLineFav')
    const on = !!st.line && list.some((f) => f.id === st.line.route.id)
    btn.textContent = on ? 'Salvata' : 'Salva linea'
    btn.setAttribute('aria-pressed', String(on))
  }
  $id('ctLineFav').addEventListener('click', () => {
    if (!st.line) return
    const r = st.line.route
    let list = lineFavorites()
    const has = list.some((f) => f.id === r.id)
    list = has ? list.filter((f) => f.id !== r.id) : [{ id: r.id, short: r.short, long: r.long || '', mode: r.mode, color: r.color || null, text_color: r.text_color || null, t: Date.now() }, ...list].slice(0, 20)
    store.set(favLineKey(), list)
    renderLineFavorites()
    favChanged()
    say(has ? `Linea ${r.short} tolta dalle tue linee.` : `Linea ${r.short} salvata nelle tue linee.`)
  })
  async function loadLines() {
    renderLineFavorites()
    if (st.lines) { renderLineGrid(); return }
    const grid = $id('ctLineGrid')
    grid.replaceChildren(el('p', 'ct-meta', 'Carico le linee…'))
    try {
      st.lines = await api.lines(st.city)
      renderLineGrid()
    } catch (e) {
      grid.replaceChildren(el('div', 'error-box', e.message))
    }
  }
  function renderLineGrid() {
    const q = lineInput.value.trim().toLowerCase()
    const modes = new Set([...root.querySelectorAll('input[name="ctMode"]:checked')].map((i) => i.value))
    const grid = $id('ctLineGrid')
    grid.replaceChildren()
    const list = (st.lines || []).filter((l) => {
      const m = ['bus', 'tram', 'metro', 'treno'].includes(l.mode) ? l.mode : 'altro'
      if (!modes.has(m)) return false
      if (!q) return true
      return l.short.toLowerCase().startsWith(q) || l.long.toLowerCase().includes(q) || (q.startsWith('metro') && l.mode === 'metro')
    })
    if (!list.length) grid.append(el('p', 'ct-meta', 'Nessuna linea trovata.'))
    // elenco a tendina: chiuso finché non lo si apre; se si scrive una linea si apre da solo coi risultati
    const all = $id('ctLineAll')
    $id('ctLineAllLabel').textContent = q ? `Linee trovate: ${list.length}` : `Tutte le linee (${list.length})`
    if (q && !all.open) { all.open = true; all.dataset.auto = '1' } else if (!q && all.dataset.auto) { all.open = false; delete all.dataset.auto }
    for (const l of list) {
      const b = el('button')
      b.type = 'button'
      b.title = `${modeName(l.mode)} ${l.short}${l.long ? ` · ${l.long}` : ''}`
      b.setAttribute('aria-pressed', String(st.line?.route?.id === l.id))
      b.append(lineBadge(l))
      // treni: tante relazioni con la stessa sigla (R, RV) → riga con la relazione scritta
      if (l.mode === 'treno') { b.classList.add('ct-train'); b.append(el('span', '', l.long || '')) }
      b.addEventListener('click', () => chooseLine(l.id, l))
      grid.append(b)
    }
  }
  lineInput.addEventListener('input', renderLineGrid)
  root.querySelectorAll('input[name="ctMode"]').forEach((i) => i.addEventListener('change', renderLineGrid))

  // tocco su una linea → menu «Mostra percorso» / «Orari di partenza»
  // ctx = { stopId, stopName } quando la linea si apre dal tabellone di una fermata
  async function chooseLine(id, info, ctx = null) {
    const l = info || (st.lines || []).find((x) => x.id === id) || lineFavorites().find((x) => x.id === id) || { id, short: '' }
    const mode = await askLineView({ title: `${modeName(l.mode)} ${l.short || ''}`.trim(), sub: ctx?.stopName ? `Dalla fermata ${ctx.stopName}` : (l.long || 'Cosa vuoi vedere?'), badge: l.short ? lineBadge(l) : null })
    if (!mode) return
    st.lineMode = mode
    st.lineCtx = ctx
    if (st.tab !== 'lines') selectTab('lines')
    openLine(id)
  }
  // badge di linea cliccabile (tabellone della fermata) → stesso menu della linea
  function lineChip(route, stop, big = false) {
    const b = el('button', 'ct-line-chip')
    b.type = 'button'
    b.append(lineBadge(route, big))
    b.title = `${modeName(route.mode)} ${route.short}: percorso, fermate e orari`
    b.setAttribute('aria-label', `${modeName(route.mode)} ${route.short}: percorso, fermate e orari`)
    b.addEventListener('click', (e) => { e.stopPropagation(); chooseLine(route.id, route, stop ? { stopId: stop.id, stopName: stop.name } : null) })
    return b
  }
  function setLineMode(mode) {
    st.lineMode = mode
    $id('ctLineDetail').dataset.mode = mode
    mountModeSwitch($id('ctLineMode'), mode, (k) => { setLineMode(k); if (st.line) renderLine(true) })
  }

  async function openLine(id, silent = false) {
    const detail = $id('ctLineDetail')
    detail.hidden = false
    setLineMode(st.lineMode)
    if (!silent) {
      $id('ctLineTitle').textContent = 'Carico la linea…'
      if (st.line?.route?.id !== id) st.lineDir = 0
    }
    try {
      const data = await api.line(st.city, id)
      const changed = st.line?.route?.id !== id
      st.line = data
      const here = st.lineCtx?.stopId
      if (!silent && here) {
        // dalla fermata: direzione che la serve (non come capolinea d'arrivo)
        const d = data.directions.find((x) => { const i = x.stops.findIndex((y) => y.id === here); return i >= 0 && i < x.stops.length - 1 })
          || data.directions.find((x) => x.stops.some((y) => y.id === here))
        if (d) st.lineDir = d.direction
      } else if (!silent && changed) st.lineCtx = null
      if (!data.directions.some((d) => d.direction === st.lineDir)) st.lineDir = data.directions[0]?.direction ?? 0
      renderLine(!silent)
      if (!silent) {
        renderLineGrid()
        detail.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' })
      }
    } catch (e) {
      if (!silent) $id('ctLineTitle').textContent = e.message
    }
  }
  $id('ctLineRefresh').addEventListener('click', () => st.line && openLine(st.line.route.id, true))

  function renderLine(fit) {
    const data = st.line
    const r = data.route
    renderLineFavorites()
    $id('ctLineTitle').replaceChildren(lineBadge(r, true), document.createTextNode(` ${modeName(r.mode)} ${r.short}`))
    const nVeh = data.vehicles.length
    $id('ctLineSub').textContent = [r.long, r.agency, data.realtime?.vehicle_positions?.available ? `${nVeh} ${nVeh === 1 ? 'mezzo' : 'mezzi'} in servizio ora` : 'posizioni dei mezzi non disponibili'].filter(Boolean).join(' · ')
    const dirs = $id('ctLineDirs')
    dirs.replaceChildren()
    for (const d of data.directions) {
      const b = el('button', '', `→ ${d.headsign}`)
      b.type = 'button'
      b.setAttribute('aria-pressed', String(d.direction === st.lineDir))
      b.addEventListener('click', () => { st.lineDir = d.direction; renderLine(true) })
      dirs.append(b)
    }
    const la = $id('ctLineAlerts')
    la.replaceChildren()
    ;(data.alerts || []).slice(0, 3).forEach((a) => la.append(alertBox(a)))
    const dir = data.directions.find((d) => d.direction === st.lineDir) || data.directions[0]
    // orario della linea: si rimonta solo cambiando linea o direzione (non all'aggiornamento live)
    const ttStops = (dir?.stops || []).slice(0, -1)
    const ttStart = ttStops.some((x) => x.id === st.lineCtx?.stopId) ? st.lineCtx.stopId : undefined
    const ttKey = `${r.id}:${dir?.direction}:${ttStart || ''}`
    const ttBox = $id('ctLineTimetable')
    const times = st.lineMode === 'times'
    if (!times) { st.ttKey = null; ttBox.hidden = true }
    if (times && dir && st.ttKey !== ttKey) {
      st.ttKey = ttKey
      ttBox.hidden = false
      const now = romeToday()
      mountTimetable(ttBox, {
        stops: ttStops.map((x) => ({ id: x.id, name: x.name, code: x.code })),
        stopId: ttStart,
        todayStr: now.date,
        nowSecs: now.secs,
        maxDays: 28,
        load: async (stopId, date) => (await api.timetable(st.city, r.id, dir.direction, stopId, date)).departures,
      })
    }
    if (times) return
    const color = r.color || ({ tram: '#d96d0e', metro: '#b11c2e' }[r.mode] || '#1c4f9c')
    const first = dir?.stops?.[0], last = dir?.stops?.[dir.stops.length - 1]
    $id('ctLineDirNote').textContent = dir ? `Verso ${dir.headsign}${first ? ` · parte da ${first.name}` : ''} · ${dir.stops.length} fermate. Le frecce sulla mappa indicano il senso di marcia.` : ''
    const list = $id('ctLineStops')
    list.style.setProperty('--line-color', color)
    list.replaceChildren()
    const vehs = data.vehicles.filter((v) => v.direction == null || v.direction === dir?.direction)
    const vehByStop = new Map()
    for (const v of vehs) if (v.stop_id) vehByStop.set(v.stop_id, (vehByStop.get(v.stop_id) || 0) + 1)
    for (const s of dir?.stops || []) {
      const li = el('li')
      const b = el('button')
      b.type = 'button'
      const t = el('span')
      t.append(el('span', 'ct-stopname', s.name), el('span', 'ct-stopcode', s.code ? ` · ${s.code}` : ''))
      b.append(t)
      const n = vehByStop.get(s.id)
      if (n) {
        const v = el('span', 'ct-veh-here')
        v.append(liveIcon(), document.createTextNode(n > 1 ? `${n} mezzi` : 'mezzo qui'))
        b.append(v)
      }
      b.addEventListener('click', () => selectStop(s))
      b.setAttribute('aria-label', `${s.name}${n ? `, ${n} mezzi alla fermata` : ''}: vedi le attese`)
      li.append(b)
      if (s !== dir.stops[dir.stops.length - 1]) {
        const tt = el('button', 'ct-stop-tt', 'Orari')
        tt.type = 'button'
        tt.setAttribute('aria-label', `Orari della linea ${r.short} da ${s.name}`)
        tt.addEventListener('click', () => { st.lineCtx = { stopId: s.id, stopName: s.name }; setLineMode('times'); renderLine(false); $id('ctLineDetail').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' }) })
        li.append(tt)
      }
      if (s.id === st.lineCtx?.stopId) { li.classList.add('is-here'); b.setAttribute('aria-current', 'location') }
      list.append(li)
    }
    if (st.lineMode === 'stops') {
      if (fit) list.querySelector('.is-here')?.scrollIntoView({ block: 'nearest' })
      return
    }
    const map = st.maps.line || (st.maps.line = makeMap('ctLineMap', cityCfg().center, 13, { near: { center: cityCfg().center, km: 40, name: cityCfg().name }, announce: say }))
    if (!map) return
    clearLayers(map, 'line')
    const pts = (dir?.stops || []).map((s) => [s.lat, s.lon])
    if (pts.length) {
      map.invalidateSize()
      st.layers.line.push(L.polyline(pts, { color, weight: 5, opacity: .75 }).addTo(map))
      st.layers.line.push(...addDirectionArrows(map, pts, color))
      for (const s of dir.stops) {
        const m = L.marker([s.lat, s.lon], { icon: stopIcon(color), title: s.name }).addTo(map)
        if (s === first || s === last) m.bindTooltip(s === first ? 'Partenza' : 'Capolinea', { permanent: true, direction: 'top', offset: [0, -6], className: 'dir-end-tip' })
        m.bindPopup(() => stopPopup(s, r))
        if (s.id === st.lineCtx?.stopId && s !== first && s !== last) m.bindTooltip('La tua fermata', { permanent: true, direction: 'top', offset: [0, -6], className: 'dir-end-tip' })
        st.layers.line.push(m)
      }
      if (fit) map.fitBounds(pts, { padding: [25, 25] })
    }
    for (const v of vehs) {
      const m = L.marker([v.lat, v.lon], { icon: vehicleIcon({ ...v, route: r }), zIndexOffset: 1000, title: `Vettura ${v.label || ''}` }).addTo(map)
      m.bindPopup(vehiclePopup({ ...v, route: r, headsign: dir?.headsign }))
      st.layers.line.push(m)
    }
  }

  // popup di una fermata sulla mappa della linea: attese oppure orari della linea da lì
  function stopPopup(s, r) {
    const box = el('div', 'ct-popup')
    box.append(el('strong', '', s.name))
    if (s.code) box.append(el('div', '', `Palina ${s.code}`))
    const row = el('div', 'ct-popup-actions')
    const a = el('button', 'refresh-button', 'Attese alla fermata')
    a.type = 'button'
    a.addEventListener('click', () => selectStop(s))
    const t = el('button', 'refresh-button', `Orari ${r.short}`)
    t.type = 'button'
    t.addEventListener('click', () => { st.lineCtx = { stopId: s.id, stopName: s.name }; setLineMode('times'); renderLine(false) })
    row.append(a, t)
    box.append(row)
    return box
  }

  // --- mappa live ---------------------------------------------------------------
  function ensureBigMap() {
    if (st.maps.big) return st.maps.big
    const map = makeMap('ctMap', cityCfg().center, 14, { key: `${st.city}-mappa`, near: { center: cityCfg().center, km: 40, name: cityCfg().name }, announce: say })
    st.maps.big = map
    if (!map) return null
    let t = 0
    map.on('moveend', () => { clearTimeout(t); t = setTimeout(loadBigMap, 300) })
    loadBigMap()
    return map
  }
  $id('ctMapLocate').addEventListener('click', () => {
    const map = ensureBigMap()
    if (map?.tes) { map.tes.locate(); return }
    if (!map || !navigator.geolocation) return
    navigator.geolocation.getCurrentPosition((p) => {
      const c = cityCfg()
      const far = haversine(p.coords.latitude, p.coords.longitude, c.center[0], c.center[1]) > 40000
      map.setView(far ? c.center : [p.coords.latitude, p.coords.longitude], 16)
      if (far) $id('ctMapMeta').textContent = `Sei lontano da ${c.name}: la mappa resta sul centro.`
    }, async (err) => { $id('ctMapMeta').textContent = await explainGeoError(err) }, { timeout: 15000 })
  })

  async function loadBigMap(silent = false) {
    const map = st.maps.big
    if (!map || st.tab !== 'map' || !st.visible) return
    const z = map.getZoom(), b = map.getBounds()
    const meta = $id('ctMapMeta')
    if (z < 13) {
      clearLayers(map, 'bigStops'); clearLayers(map, 'bigVeh')
      meta.textContent = 'Avvicina la mappa per vedere fermate e mezzi.'
      map.tes?.hint('Avvicina la mappa per vedere fermate e mezzi')
      return
    }
    map.tes?.hint(z < 15 ? 'Avvicina ancora per vedere le fermate' : null)
    if (!silent) map.tes?.busy(true)
    try {
      const [stops, veh] = await Promise.all([
        z >= 15 ? api.stopsInBounds(st.city, b) : Promise.resolve([]),
        api.vehiclesInBounds(st.city, b),
      ])
      clearLayers(map, 'bigStops'); clearLayers(map, 'bigVeh')
      for (const s of stops) {
        const m = L.marker([s.lat, s.lon], { icon: stopIcon('#173d32'), title: s.name }).addTo(map)
        const box = document.createElement('div')
        box.innerHTML = `<strong>${esc(s.name)}</strong>${s.code ? `<br>Palina ${esc(s.code)}` : ''}<br>`
        const btn = el('button', 'refresh-button', 'Vedi le attese')
        btn.type = 'button'
        btn.style.marginTop = '6px'
        btn.addEventListener('click', () => selectStop(s))
        box.append(btn)
        m.bindPopup(box)
        st.layers.bigStops.push(m)
      }
      for (const v of veh.vehicles || []) {
        const m = L.marker([v.lat, v.lon], { icon: vehicleIcon(v), zIndexOffset: 1000, title: `${v.route?.short || ''}` }).addTo(map)
        m.bindPopup(vehiclePopup(v))
        st.layers.bigVeh.push(m)
      }
      const vp = veh.realtime?.vehicle_positions
      meta.textContent = vp?.available
        ? `${veh.vehicles.length} mezzi in tempo reale${z >= 15 ? ` · ${stops.length} fermate` : ' · avvicina per le fermate'} · aggiornato ${clock(vp.feed_timestamp)}`
        : `Posizioni dei mezzi non disponibili al momento${z >= 15 ? ` · ${stops.length} fermate` : ''}`
    } catch (e) {
      meta.textContent = e.message
    } finally {
      if (!silent) map.tes?.busy(false)
    }
  }

  // --- avvisi ------------------------------------------------------------------
  async function loadAlerts() {
    const box = $id('ctAlertsList')
    box.replaceChildren(el('p', 'ct-meta', 'Carico gli avvisi…'))
    try {
      const data = await api.alerts(st.city)
      box.replaceChildren()
      setAlertsCount(data.alerts.length)
      if (!data.alerts.length) box.append(el('div', 'empty-state', data.realtime?.alerts?.feed_timestamp ? 'Nessun avviso attivo in questo momento.' : 'Il gestore non sta pubblicando avvisi in questo momento.'))
      data.alerts.forEach((a) => box.append(alertBox(a)))
    } catch (e) {
      box.replaceChildren(el('div', 'error-box', e.message))
    }
  }
  $id('ctAlertsRefresh').addEventListener('click', loadAlerts)
  async function loadAlertsCount() {
    try { setAlertsCount((await api.alerts(st.city)).alerts.length) } catch { /* facoltativo */ }
  }
  function setAlertsCount(n) {
    const b = $id('ctAlertsCount')
    b.hidden = !n
    b.textContent = String(n)
  }

  // --- aggiornamenti automatici --------------------------------------------------
  function schedule() {
    for (const t of Object.values(st.timers)) clearInterval(t)
    st.timers = {}
    if (!st.visible) return
    const visible = () => st.visible && !document.hidden
    // attese: ogni 20 s; il testo «N min» si ricalcola ogni 15 s senza rete
    st.timers.board = setInterval(() => { if (visible() && st.stop) loadBoard(true) }, 20000)
    st.timers.tick = setInterval(() => { if (visible()) { if (st.tab === 'stops') renderBoard(); if (st.tab === 'trip' && plan.result) renderPlan(); if (st.trip?.data) renderTrip() } }, 15000)
    st.timers.trip = setInterval(() => { if (visible() && tripDialog.open) loadTrip() }, 20000)
    if (st.tab === 'trip') st.timers.plan = setInterval(() => { if (visible() && plan.result && plan.when === 'now') runPlan(true) }, 30000)
    if (st.tab === 'map') st.timers.map = setInterval(() => { if (visible()) loadBigMap(true) }, 15000)
    if (st.tab === 'lines') st.timers.line = setInterval(() => { if (visible() && st.line) openLine(st.line.route.id, true) }, 20000)
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && st.visible && st.stop) loadBoard(true)
  })

  // --- avvio -------------------------------------------------------------------
  let started = false
  function start() {
    started = true
    const ex = cityCfg().examples || {}
    for (const [id, k] of [['ctFrom', 'from'], ['ctTo', 'to'], ['ctStopInput', 'stop'], ['ctLineInput', 'line']]) {
      const input = $id(id)
      if (input && ex[k]) input.placeholder = ex[k]
    }
    renderCities()
    renderFavorites()
    loadMeta()
    const last = store.get(`ct-last-${st.city}`, null)
    if (last?.id) selectStop(last, { quiet: true })
  }

  return {
    // preferiti locali di Roma, per la pagina Profilo del sito
    localFavorites() { return { city: st.city, cityName: cityCfg().name, stops: favorites(), lines: lineFavorites() } },
    favPts(kind, f) { return favPts(kind, f) },
    favRank(kind) { return favRank(kind === 'stop' ? favorites() : lineFavorites()) },
    openStop(f) { st.tab = 'stops'; selectStop(f, { quiet: true }) },
    openLine(id, info) { st.tab = 'lines'; st.lineCtx = null; chooseLine(id, info) },
    currentTab() { return st.tab },
    // scheda scelta dal menu del sito (interruttore Sardegna/Continente)
    tab(name) {
      if (!tabs.some((t) => t.dataset.ctTab === name)) return
      st.tab = name
      if (st.visible) selectTab(name)
    },
    show() {
      st.visible = true
      if (!started) start()
      selectTab(st.tab)
    },
    hide() {
      st.visible = false
      if (tripDialog.open) tripDialog.close()
      schedule()
    },
  }
}

function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371000, toR = Math.PI / 180
  const a = Math.sin((lat2 - lat1) * toR / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin((lon2 - lon1) * toR / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}
