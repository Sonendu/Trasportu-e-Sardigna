// Trasportu e Sardigna — logica dell'interfaccia (versione statica accessibile).
// Tutte le funzioni della pagina sono collegate ai dati reali:
//  - RPC Supabase (search_stops, stop_departures, trip_stop_times, search_itineraries)
//  - Edge Function ctm-cache (fermate, partenze e corse CTM in streaming)
//  - Edge Function feed-status (stato delle fonti)
// Gli orari sono sempre "programmati": nessuna posizione o ritardo simulato.

import { REST_BASE, FUNCTIONS_BASE, ANON_KEY } from './config.js'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

const AUTH_HEADERS = {
  apikey: ANON_KEY,
  Authorization: `Bearer ${ANON_KEY}`,
}

const ROUTE_LABELS = {
  0: 'Tram',
  1: 'Metro',
  2: 'Treno',
  3: 'Autobus',
  4: 'Traghetto',
}

const OPERATOR_URLS = {
  arst_cagliari: 'https://www.arst.sardegna.it/',
  ctm_cagliari: 'https://www.ctmcagliari.it/',
  aspo_olbia: 'https://www.aspo.it/',
  atp_sassari: 'https://atpsassari.it/',
  atp_nuoro: 'https://www.atpnuoro.it/',
  trenitalia: 'https://www.trenitalia.com/it.html',
}

// Codice → nome operatore, riempito quando arrivano i dati delle fonti.
const OPERATOR_NAMES = new Map()

// -----------------------------------------------------------------------
// Livello dati: REST Supabase + Edge Function, con timeout esplicito.
// -----------------------------------------------------------------------

async function fetchJson(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      ...options,
      headers: { Accept: 'application/json', ...AUTH_HEADERS, ...(options.headers || {}) },
      signal: controller.signal,
    })
    let data = null
    try {
      data = await response.json()
    } catch {
      throw new Error('Il servizio ha restituito una risposta non leggibile.')
    }
    if (!response.ok) {
      const detail =
        data?.error?.message || (typeof data?.error === 'string' ? data.error : null) ||
        data?.message || (typeof data?.detail === 'string' ? data.detail : null)
      throw new Error(detail || 'Servizio temporaneamente non disponibile.')
    }
    return data
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error('Il servizio non ha risposto in tempo. Riprova tra poco.')
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

async function rpc(name, params) {
  return fetchJson(`${REST_BASE}/rpc/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  })
}

async function edgeFunction(name, query = '') {
  return fetchJson(`${FUNCTIONS_BASE}/${name}${query}`)
}

async function restGet(path) {
  return fetchJson(`${REST_BASE}${path}`)
}

// Dati di tracciamento reali (GTFS-RT) se esistono: tabella trip_updates.
// Restituisce una mappa gtfs_trip_id → { delay_seconds } con aggiornamenti
// recenti (ultimi 90 minuti). Se la tabella è vuota resta tutto "programmato".
async function fetchLiveUpdates(gtfsTripIds) {
  const map = new Map()
  if (!gtfsTripIds.length) return map
  try {
    const since = new Date(Date.now() - 90 * 60000).toISOString()
    const ids = gtfsTripIds
      .filter(Boolean)
      .slice(0, 40)
      .map((id) => `"${encodeURIComponent(String(id))}"`)
      .join(',')
    const rows = await restGet(
      `/trip_updates?select=gtfs_trip_id,gtfs_stop_id,delay_seconds,update_timestamp,acquired_at&acquired_at=gte.${since}&gtfs_trip_id=in.(${ids})&order=acquired_at.desc&limit=100`
    )
    for (const row of Array.isArray(rows) ? rows : []) {
      if (row.gtfs_trip_id && !map.has(row.gtfs_trip_id)) {
        map.set(row.gtfs_trip_id, {
          delay_seconds: Number.isFinite(Number(row.delay_seconds)) ? Number(row.delay_seconds) : 0,
          gtfs_stop_id: row.gtfs_stop_id || null,
        })
      }
    }
  } catch {
    // nessun dato di tracciamento disponibile: si resta sugli orari programmati
  }
  return map
}

// -----------------------------------------------------------------------
// Normalizzazione: fermate del database e fermate CTM in un unico formato.
// -----------------------------------------------------------------------

function routeCategory(routeType) {
  if (routeType === 2) return 'train'
  if (routeType === 3) return 'bus'
  return 'other'
}

function normalizeDbStop(row) {
  return {
    label: row.name,
    subtitle: `${row.operator_name} · fermata nel database`,
    kind: 'stop',
    lat: row.latitude,
    lon: row.longitude,
    stop_uuid: row.id,
    gtfs_stop_id: row.gtfs_stop_id,
    operator_name: row.operator_name,
    external: false,
  }
}

function normalizeCtmStop(stop) {
  return {
    label: stop.name,
    subtitle: 'CTM Cagliari · orari in streaming',
    kind: 'stop',
    lat: stop.latitude,
    lon: stop.longitude,
    stop_uuid: null,
    gtfs_stop_id: stop.gtfs_stop_id,
    operator_name: 'CTM Cagliari',
    external: true,
  }
}

async function searchAllStops(term, limit) {
  const results = await Promise.allSettled([
    rpc('search_stops', { p_term: term, p_limit: limit }),
    edgeFunction('ctm-cache', `?q=${encodeURIComponent(term)}&limit=${limit}`),
  ])
  const dbRows =
    results[0].status === 'fulfilled' && Array.isArray(results[0].value) ? results[0].value : []
  const ctmRows =
    results[1].status === 'fulfilled' && Array.isArray(results[1].value?.stops)
      ? results[1].value.stops
      : []
  return [...dbRows.map(normalizeDbStop), ...ctmRows.map(normalizeCtmStop)]
}

// -----------------------------------------------------------------------
// Orari: gli orari GTFS sono secondi dalla mezzanotte del giorno di
// servizio (possono superare 86400 → marcati “+1”, mai troncati).
// -----------------------------------------------------------------------

function romeDateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Rome',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  return Object.fromEntries(parts.map((part) => [part.type, part.value]))
}

function secondsToClock(seconds) {
  if (seconds == null || !Number.isFinite(Number(seconds))) return '—'
  const s = ((Number(seconds) % 86400) + 86400) % 86400
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

// Istante effettivo (epoch ms) di un orario di servizio, in fusorario Europe/Rome.
function romeServiceEpoch(serviceDate, seconds) {
  const noonUtc = Date.parse(`${serviceDate}T12:00:00Z`)
  if (!Number.isFinite(noonUtc)) return null
  const parts = romeDateParts(new Date(noonUtc))
  const asUTC = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute)
  )
  const offsetMinutes = Math.round((asUTC - noonUtc) / 60000)
  return noonUtc - offsetMinutes * 60000 + (Number(seconds) - 43200) * 1000
}

// -----------------------------------------------------------------------
// Avvio dell'applicazione.
// -----------------------------------------------------------------------

;(() => {
  'use strict'

  const $ = (selector, root = document) => root.querySelector(selector)
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector))
  const state = {
    points: new Map(),
    selectedStop: null,
    stopSuggestions: [],
    journeyBusy: false,
    stopBusy: false,
  }

  function safeErrorMessage(error) {
    const message = String(error?.message || 'Si è verificato un problema.')
    return message.length > 260 ? message.slice(0, 257) + '…' : message
  }

  function make(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  function announce(id, message) {
    const node = document.getElementById(id)
    if (node) node.textContent = message
  }

  function localDateString(date = new Date()) {
    const p = romeDateParts(date)
    return `${p.year}-${p.month}-${p.day}`
  }

  function localDateTimeString(date = new Date()) {
    const p = romeDateParts(date)
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
  }

  function nextRomeDeparture(offsetMinutes = 15) {
    const first = new Date(Date.now() + offsetMinutes * 60000)
    const firstParts = romeDateParts(first)
    const minute = Number(firstParts.minute)
    const rounded = new Date(first.getTime() + ((5 - (minute % 5)) % 5) * 60000)
    const parts = romeDateParts(rounded)
    return {
      date: `${parts.year}-${parts.month}-${parts.day}`,
      time: `${parts.hour}:${parts.minute}`,
    }
  }

  function selectedModes() {
    return $$('input[name="mode"]:checked').map((input) => input.value)
  }

  function debounce(fn, delay = 300) {
    let timer
    return (...args) => {
      clearTimeout(timer)
      timer = setTimeout(() => fn(...args), delay)
    }
  }

  function formatDuration(minutes) {
    const n = Math.max(0, Number(minutes) || 0)
    const h = Math.floor(n / 60)
    const m = n % 60
    return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`
  }

  function formatStopName(stop) {
    return stop?.name || stop?.label || 'Fermata'
  }

  // Autocomplete accessibile: il focus resta nell'input e l'opzione attiva
  // viene annunciata attraverso aria-activedescendant.
  function setupAutocomplete({ inputId, listId, statusId, errorId, search, pointKey, choose }) {
    const input = document.getElementById(inputId)
    const list = document.getElementById(listId)
    const status = document.getElementById(statusId)
    const error = document.getElementById(errorId)
    let items = []
    let activeIndex = -1
    let requestCounter = 0
    let closeTimer

    function setExpanded(expanded) {
      input.setAttribute('aria-expanded', String(expanded))
      list.hidden = !expanded
      if (!expanded) {
        input.removeAttribute('aria-activedescendant')
        activeIndex = -1
      }
    }

    function clearSelection() {
      state.points.delete(pointKey)
      if (error) error.textContent = ''
      input.setAttribute('aria-invalid', 'false')
    }

    function renderOptions(results) {
      items = results || []
      activeIndex = -1
      list.replaceChildren()
      if (!items.length) {
        setExpanded(false)
        if (status)
          status.textContent =
            input.value.trim().length >= 2
              ? 'Nessun suggerimento trovato. Controlla la scrittura o prova un nome più completo.'
              : ''
        return
      }
      items.forEach((item, index) => {
        const option = make('div', 'suggestion')
        option.id = `${listId}-option-${index}`
        option.setAttribute('role', 'option')
        option.setAttribute('aria-selected', 'false')
        const title = make('strong', '', item.label || 'Risultato')
        const sub = make('span', '', item.subtitle || 'Fermata')
        option.append(title, sub)
        option.addEventListener('pointerdown', (event) => event.preventDefault())
        option.addEventListener('click', () => select(index))
        list.append(option)
      })
      setExpanded(true)
      if (status)
        status.textContent = `${items.length} suggerimenti disponibili. Usa le frecce per scorrere e Invio per selezionare.`
    }

    function setActive(nextIndex) {
      if (!items.length) return
      activeIndex = Math.max(0, Math.min(items.length - 1, nextIndex))
      $$('.suggestion', list).forEach((option, index) => {
        const active = index === activeIndex
        option.setAttribute('aria-selected', String(active))
        if (active) {
          input.setAttribute('aria-activedescendant', option.id)
          option.scrollIntoView({ block: 'nearest' })
        }
      })
    }

    function select(index) {
      const item = items[index]
      if (!item) return
      input.value = item.label || ''
      const selected = {
        label: item.label || '',
        lat: item.lat === null || item.lat === undefined ? null : Number(item.lat),
        lon: item.lon === null || item.lon === undefined ? null : Number(item.lon),
        kind: item.kind || 'stop',
        stop_uuid: item.stop_uuid || null,
        gtfs_stop_id: item.gtfs_stop_id || null,
        operator_name: item.operator_name || '',
        external: !!item.external,
      }
      state.points.set(pointKey, selected)
      if (error) error.textContent = ''
      input.setAttribute('aria-invalid', 'false')
      if (status) status.textContent = `Selezionato: ${selected.label}.`
      setExpanded(false)
      if (typeof choose === 'function') choose(item)
      input.focus()
    }

    const runSearch = debounce(async () => {
      const query = input.value.trim()
      if (query.length < 2) {
        renderOptions([])
        if (status) status.textContent = ''
        return
      }
      const currentRequest = ++requestCounter
      if (status) status.textContent = 'Ricerca suggerimenti in corso.'
      try {
        const results = await search(query)
        if (currentRequest !== requestCounter || input.value.trim() !== query) return
        renderOptions(results)
      } catch (errorValue) {
        if (currentRequest !== requestCounter) return
        renderOptions([])
        if (status)
          status.textContent = `Non riesco a caricare i suggerimenti. ${safeErrorMessage(errorValue)}`
      }
    }, 330)

    input.addEventListener('input', () => {
      clearSelection()
      input.removeAttribute('aria-activedescendant')
      runSearch()
    })
    input.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' && !list.hidden) {
        event.preventDefault()
        setActive(activeIndex + 1)
      } else if (event.key === 'ArrowUp' && !list.hidden) {
        event.preventDefault()
        setActive(activeIndex < 0 ? items.length - 1 : activeIndex - 1)
      } else if (event.key === 'Enter' && !list.hidden && activeIndex >= 0) {
        event.preventDefault()
        select(activeIndex)
      } else if (event.key === 'Escape' && !list.hidden) {
        event.preventDefault()
        setExpanded(false)
        if (status) status.textContent = 'Elenco suggerimenti chiuso.'
      }
    })
    input.addEventListener('blur', () => {
      closeTimer = setTimeout(() => setExpanded(false), 160)
    })
    input.addEventListener('focus', () => {
      clearTimeout(closeTimer)
      if (items.length && input.value.trim().length >= 2) setExpanded(true)
    })
    return { input, selectFirst: () => select(0), clear: clearSelection }
  }

  const journeyFrom = setupAutocomplete({
    inputId: 'journeyFrom',
    listId: 'journeyFromOptions',
    statusId: 'journeyFromStatus',
    errorId: 'journeyFromError',
    pointKey: 'origin',
    search: (q) => searchAllStops(q, 8),
  })
  const journeyTo = setupAutocomplete({
    inputId: 'journeyTo',
    listId: 'journeyToOptions',
    statusId: 'journeyToStatus',
    errorId: 'journeyToError',
    pointKey: 'destination',
    search: (q) => searchAllStops(q, 8),
  })
  setupAutocomplete({
    inputId: 'stopSearch',
    listId: 'stopSearchOptions',
    statusId: 'stopSearchStatus',
    errorId: 'stopSearchError',
    pointKey: 'stop',
    search: (q) => searchAllStops(q, 12),
    choose: (item) => {
      state.selectedStop = item
      $('#stopSearch').value = item.label || ''
    },
  })

  $('#stopSearch').addEventListener('input', () => {
    state.selectedStop = null
    $('#stopFormError').textContent = ''
    $('#stopSearch').setAttribute('aria-invalid', 'false')
  })

  function setButtonBusy(button, busy, busyText) {
    if (!button) return
    if (busy) {
      button.dataset.originalText = button.textContent.trim()
      button.disabled = true
      button.textContent = busyText
    } else {
      button.disabled = false
      if (button.dataset.originalText) button.textContent = button.dataset.originalText
      delete button.dataset.originalText
    }
  }

  // ---------------------------------------------------------------------
  // Pianificatore di viaggio (RPC search_itineraries).
  // ---------------------------------------------------------------------

  function mapItinerary(it) {
    return {
      type: it.type,
      transfers: it.type === 'one_transfer' ? 1 : 0,
      depart_seconds: it.depart_seconds,
      arrive_seconds: it.arrive_seconds,
      duration_minutes: Math.round((it.duration_seconds || 0) / 60),
      origin_walk_meters: it.origin_walk_meters || 0,
      dest_walk_meters: it.dest_walk_meters || 0,
      legs: (it.legs || []).map((leg) => ({
        mode: routeCategory(leg.route_type),
        mode_label: ROUTE_LABELS[leg.route_type] || 'Mezzo',
        line: leg.route_short_name || leg.route_long_name || '',
        agency: leg.operator_name || '',
        from: leg.from_stop_name,
        to: leg.to_stop_name,
        from_time: secondsToClock(leg.from_seconds),
        to_time: secondsToClock(leg.to_seconds),
      })),
    }
  }

  function renderJourneyResults(itineraries, origin, destination) {
    const area = $('#journeyResultsContent')
    area.replaceChildren()
    if (!itineraries.length) {
      const empty = make('div', 'empty-state')
      empty.append(make('h3', '', 'Nessun collegamento trovato'))
      empty.append(
        make(
          'p',
          '',
          `Non ci sono corse disponibili tra ${origin.label} e ${destination.label} con i criteri selezionati. Prova a cambiare orario, data o numero massimo di cambi. Le fermate CTM non sono incluse nel calcolo.`
        )
      )
      area.append(empty)
      announce('journeyAnnouncement', 'Ricerca completata. Nessun collegamento trovato.')
      return
    }
    const heading = make(
      'p',
      'muted small',
      `${itineraries.length} ${itineraries.length === 1 ? 'alternativa trovata' : 'alternative trovate'} tra ${origin.label} e ${destination.label}.`
    )
    area.append(heading)
    const list = make('div', 'results-list')
    itineraries.forEach((item, index) => {
      const card = make('article', 'result-card')
      const top = make('div', 'result-top')
      const times = make('div')
      const departAfterMidnight = item.depart_seconds >= 86400
      const arriveAfterMidnight = item.arrive_seconds >= 86400
      const timeText = make('div', 'result-time')
      timeText.textContent = `${secondsToClock(item.depart_seconds)}${departAfterMidnight ? ' +1' : ''} – ${secondsToClock(item.arrive_seconds)}${arriveAfterMidnight ? ' +1' : ''}`
      if (departAfterMidnight || arriveAfterMidnight)
        timeText.title = 'Gli orari con “+1” superano la mezzanotte del giorno di servizio.'
      const routeText = make('div', 'small muted', `${origin.label} → ${destination.label}`)
      times.append(timeText, routeText)
      const duration = make('div', 'small')
      duration.append(make('strong', '', formatDuration(item.duration_minutes)))
      duration.append(document.createElement('br'), make('span', 'muted', 'Durata programmata'))
      top.append(times, duration)
      card.append(top)

      const chips = make('div', 'result-meta')
      chips.append(make('span', 'meta-chip', item.transfers ? `${item.transfers} cambio` : 'Diretto'))
      const modes = [...new Set((item.legs || []).map((leg) => leg.mode_label || 'Trasporto pubblico'))]
      chips.append(make('span', 'meta-chip', modes.join(' + ')))
      chips.append(make('span', 'meta-chip status-scheduled', 'Orari programmati'))
      card.append(chips)

      if (item.origin_walk_meters > 0 || item.dest_walk_meters > 0) {
        const walkParts = []
        if (item.origin_walk_meters > 0)
          walkParts.push(`circa ${item.origin_walk_meters} m a piedi fino alla fermata di partenza`)
        if (item.dest_walk_meters > 0)
          walkParts.push(`circa ${item.dest_walk_meters} m a piedi dall'ultima fermata alla destinazione`)
        card.append(make('p', 'tiny muted', `Spostamento a piedi: ${walkParts.join(' · ')}.`))
      }

      const detailId = `journey-detail-${index}`
      const toggle = make('button', 'text-button', 'Mostra fermate e dettagli del percorso')
      toggle.type = 'button'
      toggle.setAttribute('aria-expanded', 'false')
      toggle.setAttribute('aria-controls', detailId)
      const details = make('div', 'result-detail')
      details.id = detailId
      details.hidden = true
      const detailHeading = make('h4', '', 'Dettagli del percorso')
      details.append(detailHeading)
      ;(item.legs || []).forEach((leg, legIndex) => {
        const subhead = make('p', 'small')
        const strong = make('strong', '', `${leg.mode_label} ${leg.line ? leg.line + ' · ' : ''}${leg.agency}`)
        subhead.append(strong)
        details.append(subhead)
        const timeline = make('ol', 'timeline')
        timeline.append(make('li', '', `${leg.from_time} · Partenza da ${leg.from || 'fermata non indicata'}`))
        timeline.append(make('li', '', `${leg.to_time} · Arrivo a ${leg.to || 'fermata non indicata'}`))
        details.append(timeline)
        if (legIndex < item.legs.length - 1)
          details.append(make('p', 'small muted', 'Cambio previsto per il collegamento successivo.'))
      })
      details.append(
        make(
          'p',
          'tiny muted',
          'Gli orari riportati provengono da dati programmati. Non sono una previsione GPS in tempo reale.'
        )
      )
      toggle.addEventListener('click', () => {
        const opening = details.hidden
        details.hidden = !opening
        toggle.setAttribute('aria-expanded', String(opening))
        toggle.textContent = opening ? 'Nascondi i dettagli del percorso' : 'Mostra fermate e dettagli del percorso'
      })
      card.append(toggle, details)
      list.append(card)
    })
    area.append(list)
    announce(
      'journeyAnnouncement',
      `${itineraries.length} alternative trovate. Gli orari sono programmati e non in tempo reale.`
    )
  }

  const initialJourneyTime = nextRomeDeparture(15)
  $('#journeyDate').value = initialJourneyTime.date
  $('#journeyDate').min = localDateString()
  $('#journeyTime').value = initialJourneyTime.time
  $('#stopWhen').value = localDateTimeString()

  $('#journeyForm').addEventListener('submit', async (event) => {
    event.preventDefault()
    const errorNode = $('#journeyFormError')
    errorNode.textContent = ''
    const origin = state.points.get('origin')
    const destination = state.points.get('destination')
    if (!origin) {
      $('#journeyFromError').textContent = 'Seleziona una fermata o località dall’elenco dei suggerimenti.'
      $('#journeyFrom').setAttribute('aria-invalid', 'true')
      $('#journeyFrom').focus()
      return
    }
    if (!destination) {
      $('#journeyToError').textContent = 'Seleziona una destinazione dall’elenco dei suggerimenti.'
      $('#journeyTo').setAttribute('aria-invalid', 'true')
      $('#journeyTo').focus()
      return
    }
    const ctmNote =
      'Questa fermata è servita da CTM: il calcolo del percorso non la copre ancora. Puoi consultarne le partenze nella sezione Fermate.'
    if (origin.external || !origin.stop_uuid) {
      $('#journeyFromError').textContent = ctmNote
      $('#journeyFrom').setAttribute('aria-invalid', 'true')
      $('#journeyFrom').focus()
      return
    }
    if (destination.external || !destination.stop_uuid) {
      $('#journeyToError').textContent = ctmNote
      $('#journeyTo').setAttribute('aria-invalid', 'true')
      $('#journeyTo').focus()
      return
    }
    const modes = selectedModes()
    if (!modes.length) {
      errorNode.textContent = 'Seleziona almeno un mezzo di trasporto.'
      return
    }
    const date = $('#journeyDate').value
    const time = $('#journeyTime').value
    if (!date || !time) {
      errorNode.textContent = 'Inserisci una data e un orario validi.'
      return
    }
    const [hours, minutes] = time.split(':').map(Number)
    const departAfterSeconds = hours * 3600 + minutes * 60
    const maxTransfers = Number($('#maxTransfers').value)
    const payload = {
      p_origin_stop_id: origin.stop_uuid,
      p_destination_stop_id: destination.stop_uuid,
      p_service_date: date,
      p_depart_after_seconds: departAfterSeconds,
      p_limit: 30,
    }
    const button = $('#journeySubmit')
    setButtonBusy(button, true, 'Ricerca in corso…')
    $('#journeyResultsContent').replaceChildren(
      make('p', 'loading-indicator', 'Sto cercando i collegamenti disponibili.')
    )
    announce('journeyAnnouncement', 'Ricerca del viaggio in corso.')
    try {
      const data = await rpc('search_itineraries', payload)
      let itineraries = (data?.itineraries || []).map(mapItinerary)
      // Filtri lato client: numero massimo di cambi e mezzi selezionati.
      itineraries = itineraries.filter((it) => {
        if (maxTransfers === 0 && it.transfers > 0) return false
        if (!it.legs.length) return false
        return it.legs.every((leg) => modes.includes(leg.mode))
      })
      itineraries.sort((a, b) => a.depart_seconds - b.depart_seconds)
      renderJourneyResults(itineraries, origin, destination)
      $('#journeyResults').focus()
    } catch (error) {
      $('#journeyResultsContent').replaceChildren()
      const alert = make('div', 'empty-state')
      alert.setAttribute('role', 'alert')
      alert.append(make('h3', '', 'Non riesco a cercare il viaggio'))
      alert.append(make('p', '', safeErrorMessage(error)))
      alert.append(
        make(
          'p',
          'small muted',
          'Controlla la connessione e riprova. Se il problema continua, i dati potrebbero essere in aggiornamento.'
        )
      )
      $('#journeyResultsContent').append(alert)
      announce('journeyAnnouncement', 'La ricerca non è riuscita.')
      $('#journeyResults').focus()
    } finally {
      setButtonBusy(button, false)
    }
  })

  $('#journeyForm').addEventListener('reset', () => {
    setTimeout(() => {
      state.points.delete('origin')
      state.points.delete('destination')
      $('#journeyFromError').textContent = ''
      $('#journeyToError').textContent = ''
      $('#journeyFormError').textContent = ''
      $('#journeyFrom').value = ''
      $('#journeyTo').value = ''
      const nextTime = nextRomeDeparture(15)
      $('#journeyDate').value = nextTime.date
      $('#journeyDate').min = localDateString()
      $('#journeyTime').value = nextTime.time
      $('#journeyResultsContent').replaceChildren()
      $('#journeyResultsContent').append(
        make('p', 'muted small', 'Esegui una ricerca per visualizzare i collegamenti disponibili.')
      )
      announce('journeyAnnouncement', 'Modulo azzerato.')
    }, 0)
  })

  $('#swapJourney').addEventListener('click', () => {
    const from = $('#journeyFrom')
    const to = $('#journeyTo')
    const text = from.value
    from.value = to.value
    to.value = text
    const p1 = state.points.get('origin')
    const p2 = state.points.get('destination')
    if (p2) state.points.set('origin', p2)
    else state.points.delete('origin')
    if (p1) state.points.set('destination', p1)
    else state.points.delete('destination')
    $('#journeyFromError').textContent = ''
    $('#journeyToError').textContent = ''
    announce('journeyAnnouncement', 'Partenza e destinazione scambiate.')
  })

  // ---------------------------------------------------------------------
  // Partenze per fermata (database + CTM in streaming).
  // ---------------------------------------------------------------------

  function normalizeDeparture(row, external) {
    return {
      line: row.route_short_name || row.route_long_name || 'Linea',
      agency: row.operator_name || 'Operatore',
      headsign: row.headsign || row.route_long_name || null,
      seconds: row.departure_seconds,
      after_midnight: row.is_after_midnight || (row.departure_seconds || 0) >= 86400,
      mode: routeCategory(row.route_type),
      mode_label: ROUTE_LABELS[row.route_type] || 'Mezzo',
      trip_ref: external ? row.gtfs_trip_id : row.trip_id,
      gtfs_trip_id: row.gtfs_trip_id || null,
      external,
      live: null,
    }
  }

  function countdownForEpoch(epochMs) {
    if (!Number.isFinite(epochMs)) return 'Orario programmato'
    const diff = Math.round((epochMs - Date.now()) / 60000)
    if (diff < 0) return 'Orario trascorso'
    if (diff === 0) return 'Partenza prevista adesso'
    if (diff > 720) return 'Orario programmato'
    return `Tra ${diff} min · orario previsto`
  }

  $('#stopForm').addEventListener('submit', async (event) => {
    event.preventDefault()
    const stop = state.selectedStop || state.points.get('stop')
    const errorNode = $('#stopFormError')
    errorNode.textContent = ''
    if (!stop || (!stop.stop_uuid && !stop.gtfs_stop_id)) {
      $('#stopSearchError').textContent = 'Scegli una fermata dall’elenco dei suggerimenti.'
      $('#stopSearch').setAttribute('aria-invalid', 'true')
      $('#stopSearch').focus()
      return
    }
    const button = $('#stopSubmit')
    setButtonBusy(button, true, 'Caricamento partenze…')
    $('#departureResults').replaceChildren(
      make('p', 'loading-indicator', 'Sto recuperando gli orari programmati.')
    )
    const when = $('#stopWhen').value
    const serviceDate = when ? when.slice(0, 10) : localDateString()
    const fromSeconds = when
      ? Number(when.slice(11, 13)) * 3600 + Number(when.slice(14, 16)) * 60
      : null
    try {
      let rows
      if (stop.external) {
        const data = await edgeFunction(
          'ctm-cache',
          `?stop=${encodeURIComponent(stop.gtfs_stop_id)}&date=${serviceDate}&after=${fromSeconds ?? 0}&limit=30`
        )
        rows = (data?.departures || []).map((d) => normalizeDeparture(d, true))
      } else {
        const data = await rpc('stop_departures', {
          p_stop_id: stop.stop_uuid,
          p_service_date: serviceDate,
          p_from_seconds: fromSeconds,
          p_limit: 30,
        })
        rows = (Array.isArray(data) ? data : []).map((d) => normalizeDeparture(d, false))
      }
      // Dati di tracciamento reali (se esistono): altrimenti resta "programmato".
      const liveMap = await fetchLiveUpdates(rows.map((r) => r.gtfs_trip_id))
      for (const row of rows) {
        const live = liveMap.get(row.gtfs_trip_id)
        if (live) row.live = live
      }
      renderDepartures(rows, stop, serviceDate)
      $('#departures-title').focus?.()
    } catch (error) {
      const alert = make('div', 'empty-state')
      alert.setAttribute('role', 'alert')
      alert.append(make('h3', '', 'Non riesco a caricare le partenze'))
      alert.append(make('p', '', safeErrorMessage(error)))
      $('#departureResults').replaceChildren(alert)
      announce('departureAnnouncement', 'Non è stato possibile caricare le partenze.')
    } finally {
      setButtonBusy(button, false)
    }
  })

  function renderDepartures(departures, selectedStop, serviceDate) {
    const area = $('#departureResults')
    area.replaceChildren()
    $('#departuresSubtitle').textContent = `${formatStopName(selectedStop)} · ${selectedStop.operator_name || 'Operatore'}${selectedStop.external ? ' · orari in streaming' : ''}`
    $('#refreshDepartures').disabled = false
    if (!departures.length) {
      const empty = make('div', 'empty-state')
      empty.append(make('h3', '', 'Nessuna partenza trovata'))
      empty.append(
        make(
          'p',
          '',
          `Non risultano corse programmate per ${formatStopName(selectedStop)} in questa data e da questo orario. Prova un altro giorno o un'ora precedente.`
        )
      )
      area.append(empty)
      announce('departureAnnouncement', `Nessuna partenza trovata per ${formatStopName(selectedStop)}.`)
      return
    }
    departures.forEach((departure, index) => {
      const live = departure.live
      const effectiveSeconds =
        live && live.delay_seconds ? departure.seconds + live.delay_seconds : departure.seconds
      const card = make('article', 'departure-card')
      const head = make('div', 'departure-head')
      const left = make('div')
      left.append(
        make('div', 'departure-line', `${departure.line} · ${departure.agency}`)
      )
      left.append(
        make('div', 'departure-destination', `Direzione ${departure.headsign || 'destinazione non indicata'}`)
      )
      const clock = make('div', 'departure-clock')
      const strong = make('strong', '', secondsToClock(effectiveSeconds))
      if (effectiveSeconds >= 86400) {
        strong.textContent = `${strong.textContent} +1`
        strong.title = 'Orario oltre la mezzanotte del giorno di servizio.'
      }
      clock.append(strong)
      if (live) {
        const parts = ['Live']
        if (live.delay_seconds >= 300) parts.push(`in ritardo di ${Math.round(live.delay_seconds / 60)} min`)
        else if (live.delay_seconds <= -300) parts.push(`in anticipo di ${Math.abs(Math.round(live.delay_seconds / 60))} min`)
        else parts.push('puntuale')
        const diff = Math.round((romeServiceEpoch(serviceDate, effectiveSeconds) - Date.now()) / 60000)
        if (Number.isFinite(diff) && diff > 0 && diff <= 720) parts.push(`tra ${diff} min`)
        clock.append(make('span', '', parts.join(' · ')))
      } else {
        clock.append(make('span', '', countdownForEpoch(romeServiceEpoch(serviceDate, departure.seconds))))
      }
      head.append(left, clock)
      card.append(head)
      card.append(
        make(
          'p',
          'tiny muted',
          live
            ? 'Orario stimato dai dati di tracciamento del mezzo (fonte ufficiale)'
            : 'Orario programmato · non è un dato GPS in tempo reale'
        )
      )

      const actions = make('div', 'departure-actions')
      actions.append(make('span', 'pill', departure.mode_label))
      actions.append(
        live
          ? make('span', 'pill pill-live', 'Live')
          : make('span', 'pill pill-scheduled', 'Programmato')
      )
      const detailId = `stop-trip-detail-${index}`
      const toggle = make('button', 'text-button', 'Mostra il percorso della corsa')
      toggle.type = 'button'
      toggle.setAttribute('aria-expanded', 'false')
      toggle.setAttribute('aria-controls', detailId)
      actions.append(toggle)
      const detail = make('div', 'result-detail')
      detail.id = detailId
      detail.hidden = true
      toggle.addEventListener('click', async () => {
        if (!detail.hidden) {
          detail.hidden = true
          toggle.setAttribute('aria-expanded', 'false')
          toggle.textContent = 'Mostra il percorso della corsa'
          return
        }
        if (!detail.dataset.loaded) {
          toggle.disabled = true
          toggle.textContent = 'Caricamento percorso…'
          try {
            let routeStops
            if (departure.external) {
              const routeData = await edgeFunction(
                'ctm-cache',
                `?trip=${encodeURIComponent(departure.trip_ref)}`
              )
              routeStops = routeData?.stops || []
            } else {
              routeStops = await rpc('trip_stop_times', { p_trip_id: departure.trip_ref })
              if (!Array.isArray(routeStops)) routeStops = []
            }
            detail.replaceChildren(make('h4', '', 'Fermate della corsa'))
            const timeline = make('ol', 'timeline')
            routeStops.forEach((routeStop) => {
              const time = secondsToClock(
                routeStop.departure_seconds ?? routeStop.arrival_seconds
              )
              const isCurrent = routeStop.stop_name === formatStopName(selectedStop)
              timeline.append(
                make('li', '', `${time === '—' ? '' : time + ' · '}${routeStop.stop_name}${isCurrent ? ' (questa fermata)' : ''}`)
              )
            })
            detail.append(timeline)
            detail.dataset.loaded = 'true'
            toggle.textContent = 'Nascondi il percorso della corsa'
            announce('departureAnnouncement', `Percorso caricato: ${routeStops.length} fermate.`)
          } catch (error) {
            detail.replaceChildren(make('p', 'field-error', safeErrorMessage(error)))
            toggle.textContent = 'Riprova a caricare il percorso'
          } finally {
            toggle.disabled = false
          }
        } else {
          toggle.textContent = 'Nascondi il percorso della corsa'
        }
        detail.hidden = false
        toggle.setAttribute('aria-expanded', 'true')
      })
      card.append(actions, detail)
      area.append(card)
    })
    announce(
      'departureAnnouncement',
      `${departures.length} partenze programmate trovate per ${formatStopName(selectedStop)}.`
    )
  }

  $('#refreshDepartures').addEventListener('click', () => {
    if (state.selectedStop || state.points.get('stop')) $('#stopForm').requestSubmit()
  })
  $('#setNow').addEventListener('click', () => {
    $('#stopWhen').value = localDateTimeString()
    announce('departureAnnouncement', 'Impostata la data e l’ora attuali.')
  })

  // Scelta rapida dei comuni: inserisce il testo e avvia l'autocomplete,
  // senza presumere coordinate o fermate non presenti nei dati.
  $$('.place-button').forEach((button) => {
    button.addEventListener('click', () => {
      const place = button.dataset.place || ''
      $('#journeyFrom').value = place
      state.points.delete('origin')
      $('#journeyFrom').dispatchEvent(new Event('input', { bubbles: true }))
      $('#journeyFrom').focus()
      document
        .getElementById('viaggio')
        .scrollIntoView({
          behavior:
            document.body.classList.contains('reduce-motion') ||
            window.matchMedia('(prefers-reduced-motion: reduce)').matches
              ? 'auto'
              : 'smooth',
          block: 'start',
        })
      announce('journeyAnnouncement', `${place} inserita come partenza. Scegli un suggerimento.`)
    })
  })

  // ---------------------------------------------------------------------
  // Stato delle fonti (Edge Function feed-status + CTM in streaming).
  // ---------------------------------------------------------------------

  function feedStatusMessage(feed) {
    const imported = feed.last_imported_at
      ? new Date(feed.last_imported_at)
      : null
    const importedLabel = imported
      ? ` · aggiornato il ${new Intl.DateTimeFormat('it-IT', {
          dateStyle: 'medium',
          timeZone: 'Europe/Rome',
        }).format(imported)}`
      : ''
    if (feed.status === 'active') {
      return `Orari programmati importati${feed.feed_version ? ` (versione ${feed.feed_version})` : ''}${importedLabel}.`
    }
    if (feed.status === 'error') {
      return `Problema nell'ultima importazione${feed.last_error ? `: ${feed.last_error}` : ''}.`
    }
    if (feed.status === 'pending') {
      return 'Importazione non ancora completata per questa fonte.'
    }
    return 'Stato della fonte da verificare.'
  }

  const FEED_LABELS = {
    active: ['Orari disponibili', 'ready'],
    streaming: ['Orari in streaming', 'ready'],
    error: ["Errore nell'ultima importazione", 'problem'],
    pending: ['In attesa dell’importazione', 'pending'],
    stale: ['Dati da aggiornare', 'pending'],
    expired: ['Fonte non valida o disattivata', 'problem'],
  }

  function renderFeedStatus(feeds) {
    const area = $('#operatorStatus')
    area.replaceChildren()
    feeds.forEach((feed) => {
      const card = make('article', 'operator-card')
      card.append(make('h3', '', feed.name))
      card.append(make('p', '', feed.message || 'Stato non specificato.'))
      if (feed.valid_until)
        card.append(
          make(
            'p',
            'tiny muted',
            `Dati validi fino al ${feed.valid_until.split('-').reverse().join('/')}.`
          )
        )
      const [label, className] = FEED_LABELS[feed.status] || ['Stato da verificare', 'pending']
      const stateRow = make('span', 'operator-state')
      const dot = make('span', `state-dot ${className}`)
      dot.setAttribute('aria-hidden', 'true')
      stateRow.append(dot, document.createTextNode(label))
      card.append(stateRow)
      const link = make('a', '', 'Sito ufficiale')
      link.href = OPERATOR_URLS[feed.code] || 'https://www.sardegnamobilita.it/open-data'
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      card.append(link)
      area.append(card)
    })
    area.setAttribute('aria-busy', 'false')
    announce(
      'sourceAnnouncement',
      `${feeds.length} fonti controllate. Lo stato di ciascun operatore è riportato nell'elenco.`
    )
  }

  async function loadFeedStatus() {
    const area = $('#operatorStatus')
    area.setAttribute('aria-busy', 'true')
    try {
      // Lettura diretta della tabella feeds via REST (lettura pubblica via RLS),
      // come nella versione precedente: l'Edge Function feed-status non espone
      // header CORS e non è chiamabile dal browser.
      const data = await restGet(
        '/feeds?select=status,valid_from,valid_until,feed_version,last_imported_at,last_error,operator:operators(code,name)&order=last_imported_at.desc.nullslast'
      )
      const feeds = (Array.isArray(data) ? data : []).map((feed) => {
        if (feed.operator?.code) OPERATOR_NAMES.set(feed.operator.code, feed.operator.name)
        return {
          name: feed.operator?.name || 'Operatore',
          code: feed.operator?.code || '',
          status: feed.status,
          message: feedStatusMessage(feed),
          valid_until: feed.valid_until || null,
        }
      })
      feeds.push({
        name: 'CTM Cagliari',
        code: 'ctm_cagliari',
        status: 'streaming',
        message:
          'Orari serviti in streaming da un indice statico: la CTM non è importata nel database per ragioni di spazio.',
        valid_until: null,
      })
      renderFeedStatus(feeds)
    } catch (error) {
      area.replaceChildren()
      const note = make('div', 'empty-state')
      note.setAttribute('role', 'alert')
      note.append(make('h3', '', 'Stato fonti non disponibile'))
      note.append(make('p', '', safeErrorMessage(error)))
      area.append(note)
      area.setAttribute('aria-busy', 'false')
    }
  }

  $('#refreshSources').addEventListener('click', () => loadFeedStatus())

  // ---------------------------------------------------------------------
  // Menu mobile, navigazione e preferenze di accessibilità.
  // ---------------------------------------------------------------------

  const menuToggle = $('#menuToggle')
  const primaryNav = $('#primaryNav')
  function closeMenu(returnFocus = false) {
    primaryNav.classList.remove('open')
    menuToggle.setAttribute('aria-expanded', 'false')
    menuToggle.setAttribute('aria-label', 'Apri il menu di navigazione')
    if (returnFocus) menuToggle.focus()
  }
  menuToggle.addEventListener('click', () => {
    const opening = menuToggle.getAttribute('aria-expanded') !== 'true'
    menuToggle.setAttribute('aria-expanded', String(opening))
    menuToggle.setAttribute(
      'aria-label',
      opening ? 'Chiudi il menu di navigazione' : 'Apri il menu di navigazione'
    )
    primaryNav.classList.toggle('open', opening)
    if (opening) $('a', primaryNav).focus()
  })
  $$('a', primaryNav).forEach((link) => link.addEventListener('click', () => closeMenu()))
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (primaryNav.classList.contains('open')) closeMenu(true)
      $('#accessibilityTools').open = false
    }
  })

  const navMap = new Map([
    ['panoramica', 'panoramica'],
    ['viaggio', 'viaggio'],
    ['fermate', 'fermate'],
    ['rete', 'rete'],
    ['operatori', 'operatori'],
  ])
  const observedSections = [...navMap.keys()]
    .map((id) => document.getElementById(id))
    .filter(Boolean)
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0]
        if (!visible) return
        const current = navMap.get(visible.target.id)
        $$('[data-nav]').forEach((link) => {
          if (link.dataset.nav === current) link.setAttribute('aria-current', 'page')
          else link.removeAttribute('aria-current')
        })
        $$('[data-mobile-nav]').forEach((link) => {
          if (link.dataset.mobileNav === current) link.setAttribute('aria-current', 'page')
          else link.removeAttribute('aria-current')
        })
      },
      { rootMargin: '-25% 0px -60% 0px', threshold: [0, 0.1, 0.25, 0.5] }
    )
    observedSections.forEach((section) => observer.observe(section))
  }

  const largeTextToggle = $('#largeTextToggle')
  const contrastToggle = $('#contrastToggle')
  const motionToggle = $('#motionToggle')
  const reducedMotionQuery = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)')
  if (reducedMotionQuery?.matches) {
    motionToggle.checked = true
    document.body.classList.add('reduce-motion')
  }
  largeTextToggle.addEventListener('change', () =>
    document.body.classList.toggle('large-text', largeTextToggle.checked)
  )
  contrastToggle.addEventListener('change', () =>
    document.body.classList.toggle('high-contrast', contrastToggle.checked)
  )
  motionToggle.addEventListener('change', () =>
    document.body.classList.toggle('reduce-motion', motionToggle.checked)
  )
  $('#resetPreferences').addEventListener('click', () => {
    largeTextToggle.checked = false
    contrastToggle.checked = false
    motionToggle.checked = !!reducedMotionQuery?.matches
    document.body.classList.remove('large-text', 'high-contrast')
    document.body.classList.toggle('reduce-motion', motionToggle.checked)
    announce('journeyAnnouncement', 'Impostazioni di accessibilità ripristinate.')
  })

  // ---------------------------------------------------------------------
  // Orologio (data e ora attuali, fusorario Europe/Rome) in alto a destra.
  // ---------------------------------------------------------------------

  const clockChip = $('#clockChip')
  const WEEKDAYS = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab']
  const MONTHS = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic']
  function updateClock() {
    const p = romeDateParts(new Date())
    const local = new Date(Number(p.year), Number(p.month) - 1, Number(p.day))
    clockChip.textContent = `${WEEKDAYS[local.getDay()]} ${p.day} ${MONTHS[Number(p.month) - 1]} · ${p.hour}:${p.minute}`
  }
  updateClock()
  setInterval(updateClock, 30000)

  // ---------------------------------------------------------------------
  // Mappa interattiva (Leaflet + OpenStreetMap): fermate del database
  // nell'area visibile, con prossime partenze nel popup della fermata.
  // ---------------------------------------------------------------------

  function goToStopFromMap(stop) {
    state.selectedStop = stop
    state.points.set('stop', { ...stop, kind: 'stop' })
    $('#stopSearch').value = stop.label
    $('#stopSearchError').textContent = ''
    $('#stopSearch').setAttribute('aria-invalid', 'false')
    $('#stopWhen').value = localDateTimeString()
    $('#stopForm').requestSubmit?.()
    document.getElementById('fermate').scrollIntoView({
      behavior:
        document.body.classList.contains('reduce-motion') ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'auto'
          : 'smooth',
      block: 'start',
    })
    announce('departureAnnouncement', `Partenze di ${stop.label} in caricamento nella sezione Fermate.`)
  }

  function initMap() {
    const container = document.getElementById('leafletMap')
    if (!container) return
    // In ambienti senza layout (test) la mappa non si inizializza.
    if (!container.clientWidth || container.clientWidth <= 0) return
    let map
    try {
      map = L.map(container, { attributionControl: true, zoomControl: true }).setView([40.1, 9.0], 8)
    } catch {
      return
    }
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>',
      maxZoom: 19,
    }).addTo(map)
    const stopIcon = L.divIcon({ className: 'stop-div-icon', html: '●', iconSize: [14, 14] })
    const loading = $('#mapLoading')
    const hint = $('#mapHint')
    let layer = null
    let moveTimer = null

    async function loadPopupDepartures(stop, box) {
      const depList = box.querySelector('.popup-departures')
      if (!depList || depList.dataset.loaded) return
      depList.dataset.loaded = 'true'
      try {
        const now = romeDateParts(new Date())
        const rows = await rpc('stop_departures', {
          p_stop_id: stop.id,
          p_service_date: `${now.year}-${now.month}-${now.day}`,
          p_from_seconds: Number(now.hour) * 3600 + Number(now.minute) * 60,
          p_limit: 5,
        })
        depList.replaceChildren()
        const list = Array.isArray(rows) ? rows : []
        if (!list.length) {
          depList.append(make('span', 'muted', 'nessuna partenza imminente oggi'))
        }
        list.forEach((d) => {
          const rowEl = make('div', 'popup-dep-row')
          const time = make('strong', '', secondsToClock(d.departure_seconds))
          if (d.is_after_midnight || (d.departure_seconds || 0) >= 86400) {
            time.textContent = `${time.textContent} +1`
            time.title = 'Orario oltre la mezzanotte del giorno di servizio.'
          }
          rowEl.append(time)
          rowEl.append(make('span', 'popup-dep-route', d.route_short_name || ''))
          rowEl.append(make('span', '', `→ ${d.headsign || d.route_long_name || ''}`))
          depList.append(rowEl)
        })
        depList.append(make('span', 'tiny muted', 'Orari programmati'))
      } catch {
        depList.replaceChildren(make('span', 'muted', 'partenze non disponibili'))
      }
    }

    async function loadStops() {
      const b = map.getBounds()
      loading.hidden = false
      try {
        const rows = await rpc('stops_in_bbox', {
          p_min_lat: b.getSouth(),
          p_min_lon: b.getWest(),
          p_max_lat: b.getNorth(),
          p_max_lon: b.getEast(),
          p_limit: 500,
        })
        const stops = Array.isArray(rows) ? rows : []
        if (layer) layer.remove()
        layer = L.layerGroup().addTo(map)
        hint.hidden = stops.length < 500
        stops.forEach((s) => {
          const marker = L.marker([s.latitude, s.longitude], {
            icon: stopIcon,
            alt: s.name,
            keyboard: true,
            title: s.name,
          })
          const box = document.createElement('div')
          const nameEl = make('strong', '', s.name)
          box.append(nameEl, document.createElement('br'))
          box.append(make('span', 'tiny muted', OPERATOR_NAMES.get(s.operator_code) || s.operator_code))
          const depList = make('div', 'popup-departures')
          depList.append(make('span', 'muted', 'caricamento partenze…'))
          box.append(depList)
          const stop = {
            label: s.name,
            stop_uuid: s.id,
            gtfs_stop_id: s.gtfs_stop_id,
            operator_code: s.operator_code,
            operator_name: OPERATOR_NAMES.get(s.operator_code) || s.operator_code,
            external: false,
          }
          const moreBtn = make('button', 'popup-more', 'Vedi tutte le partenze')
          moreBtn.type = 'button'
          moreBtn.addEventListener('click', () => goToStopFromMap(stop))
          box.append(moreBtn)
          marker.bindPopup(box, { maxWidth: 300 })
          marker.on('popupopen', () => loadPopupDepartures(stop, box))
          marker.addTo(layer)
        })
      } catch {
        if (layer) layer.remove()
        layer = null
        hint.hidden = true
      } finally {
        loading.hidden = true
      }
    }

    map.whenReady(() => loadStops())
    map.on('moveend', () => {
      clearTimeout(moveTimer)
      moveTimer = setTimeout(loadStops, 400)
    })
  }
  initMap()

  // Controllo iniziale dello stato delle fonti (leggero: nessun download GTFS).
  loadFeedStatus()
})()
