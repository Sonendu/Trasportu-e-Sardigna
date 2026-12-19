// Orario di una linea per direzione (Sardegna e «Viaggia in continente»):
// scelta della fermata e del giorno, partenze raggruppate per ora come sulle
// paline e su Moovit. Gli orari sono programmati (grigio, regola del sito);
// il tempo reale resta nel tabellone della fermata.
//
// mountTimetable(container, opts)
//   opts.stops     [{ id, name, code? }] fermate della direzione, in ordine
//   opts.load      async (stopId, date 'YYYY-MM-DD') => [{ secs, headsign }]
//                  secs = secondi dalla mezzanotte del giorno di servizio (anche > 24 h)
//   opts.stopId    fermata iniziale (default: la prima)
//   opts.todayStr  data di oggi 'YYYY-MM-DD' (Europe/Rome)
//   opts.nowSecs   secondi da mezzanotte, ora (Europe/Rome)
//   opts.maxDays   giorni consultabili da oggi (default 30)

const el = (tag, cls, text) => {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  if (text != null) n.textContent = text
  return n
}
const pad = (n) => String(n).padStart(2, '0')
const LETTERS = 'abcdefghijklmnopqrstuvwxyz'

function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + days, 12))
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`
}

export function romeToday() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, secs: Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second) }
}

export function mountTimetable(container, opts) {
  const today = opts.todayStr || romeToday().date
  const state = { stopId: opts.stopId || opts.stops[0]?.id, date: today, req: 0 }
  container.replaceChildren()
  container.classList.add('tt')

  const head = el('div', 'tt-head')
  head.append(el('h3', 'tt-title', 'Orari di partenza'))
  const controls = el('div', 'tt-controls')

  const stopLab = el('label', 'tt-field')
  stopLab.append(el('span', '', 'Dalla fermata'))
  const sel = el('select')
  opts.stops.forEach((s, i) => {
    const o = el('option', '', `${i + 1}. ${s.name}${s.code ? ` (${s.code})` : ''}`)
    o.value = s.id
    if (s.id === state.stopId) o.selected = true
    sel.append(o)
  })
  stopLab.append(sel)

  const dayGroup = el('div', 'tt-days')
  dayGroup.setAttribute('role', 'group')
  dayGroup.setAttribute('aria-label', 'Giorno')
  const btnToday = el('button', '', 'Oggi')
  const btnTomorrow = el('button', '', 'Domani')
  const dateIn = el('input')
  dateIn.type = 'date'
  dateIn.min = today
  dateIn.max = addDays(today, (opts.maxDays ?? 30) - 1)
  dateIn.value = today
  dateIn.setAttribute('aria-label', 'Altro giorno')
  for (const b of [btnToday, btnTomorrow]) b.type = 'button'
  dayGroup.append(btnToday, btnTomorrow, dateIn)
  controls.append(stopLab, dayGroup)
  head.append(controls)

  const meta = el('p', 'tt-meta')
  meta.setAttribute('aria-live', 'polite')
  const grid = el('div', 'tt-grid')
  const legend = el('ul', 'tt-legend')
  container.append(head, meta, grid, legend)

  const syncDays = () => {
    btnToday.setAttribute('aria-pressed', String(state.date === today))
    btnTomorrow.setAttribute('aria-pressed', String(state.date === addDays(today, 1)))
    dateIn.value = state.date
  }

  async function refresh() {
    const n = ++state.req
    syncDays()
    meta.textContent = 'Carico gli orari…'
    grid.replaceChildren()
    legend.replaceChildren()
    let list
    try {
      list = await opts.load(state.stopId, state.date)
    } catch (e) {
      if (n === state.req) { meta.textContent = e.message || 'Orari non disponibili.'; }
      return
    }
    if (n !== state.req) return
    list = [...list].sort((a, b) => a.secs - b.secs)
    if (!list.length) {
      meta.textContent = state.date === today ? 'Nessuna partenza oggi da questa fermata in questa direzione.' : 'Nessuna partenza in questo giorno da questa fermata in questa direzione.'
      return
    }
    // destinazioni diverse dalla principale: lettera accanto ai minuti
    const count = new Map()
    for (const d of list) count.set(d.headsign || '', (count.get(d.headsign || '') || 0) + 1)
    const main = [...count.entries()].sort((a, b) => b[1] - a[1])[0][0]
    const letter = new Map()
    for (const [h] of [...count.entries()].sort((a, b) => b[1] - a[1])) if (h !== main && letter.size < LETTERS.length) letter.set(h, LETTERS[letter.size])

    const isToday = state.date === today
    const nowS = isToday ? (opts.nowSecs ?? romeToday().secs) : -1
    const next = isToday ? list.find((d) => d.secs >= nowS - 30) : null
    const byHour = new Map()
    for (const d of list) {
      const h = Math.floor(d.secs / 3600)
      if (!byHour.has(h)) byHour.set(h, [])
      byHour.get(h).push(d)
    }
    for (const [h, items] of byHour) {
      const row = el('div', 'tt-row')
      const hh = el('span', 'tt-h', pad(h % 24))
      if (h >= 24) { hh.append(el('small', '', '+1')); hh.title = 'Notte, giorno dopo' }
      const mins = el('span', 'tt-m')
      for (const d of items) {
        const m = el('span', 'tt-min', pad(Math.floor((d.secs % 3600) / 60)))
        const lt = letter.get(d.headsign || '')
        if (lt) m.append(el('sup', '', lt))
        if (isToday && d.secs < nowS - 30) m.classList.add('past')
        if (d === next) { m.classList.add('next'); m.title = 'Prossima partenza' }
        m.setAttribute('aria-label', `${pad(h % 24)}:${m.firstChild.textContent}${d.headsign ? ` per ${d.headsign}` : ''}${d === next ? ', prossima' : ''}`)
        mins.append(m)
      }
      row.append(hh, mins)
      grid.append(row)
    }
    const clock = (s) => `${pad(Math.floor(s / 3600) % 24)}:${pad(Math.floor((s % 3600) / 60))}${s >= 86400 ? ' (+1)' : ''}`
    meta.textContent = `${list.length} partenze · prima ${clock(list[0].secs)} · ultima ${clock(list[list.length - 1].secs)}${next ? ` · prossima ${clock(next.secs)}` : isToday ? ' · per oggi non ce ne sono più' : ''}${main ? ` · verso ${main}` : ''}`
    for (const [h, lt] of letter) legend.append(el('li', '', `${lt} = verso ${h || 'altra destinazione'}`))
    const nextEl = grid.querySelector('.next')
    if (nextEl) { const row = nextEl.closest('.tt-row'); grid.scrollTop = Math.max(0, row.offsetTop - grid.offsetTop - 8) }
  }

  sel.addEventListener('change', () => { state.stopId = sel.value; refresh() })
  btnToday.addEventListener('click', () => { state.date = today; refresh() })
  btnTomorrow.addEventListener('click', () => { state.date = addDays(today, 1); refresh() })
  dateIn.addEventListener('change', () => { if (dateIn.value) { state.date = dateIn.value; refresh() } })
  refresh()
  return { refresh, setStop(id) { state.stopId = id; sel.value = id; refresh() } }
}
