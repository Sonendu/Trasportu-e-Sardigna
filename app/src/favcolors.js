// Colore a scelta per ogni preferito (come le note colorate): pallino sulla scheda
// del preferito, tavolozza che si apre al tocco. I colori restano su questo
// dispositivo (localStorage «tes:favcolors»), anche per i preferiti sincronizzati
// con l'account: è solo un'etichetta visiva, non un dato del preferito.

const KEY = 'tes:favcolors'

export const FAV_COLORS = [
  { id: '', name: 'Nessun colore' },
  { id: 'rosso', name: 'Rosso', hex: '#e5484d' },
  { id: 'arancio', name: 'Arancio', hex: '#f76b15' },
  { id: 'giallo', name: 'Giallo', hex: '#e2b007' },
  { id: 'verde', name: 'Verde', hex: '#30a46c' },
  { id: 'azzurro', name: 'Azzurro', hex: '#0d8fce' },
  { id: 'blu', name: 'Blu', hex: '#3e63dd' },
  { id: 'viola', name: 'Viola', hex: '#8e4ec6' },
  { id: 'rosa', name: 'Rosa', hex: '#d6409f' },
  { id: 'marrone', name: 'Marrone', hex: '#a0663f' },
]

function readAll() {
  try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {} } catch { return {} }
}

export function favColor(key) {
  const id = readAll()[key]
  return FAV_COLORS.find((c) => c.id && c.id === id) || null
}

export function setFavColor(key, id) {
  const all = readAll()
  if (id) all[key] = id
  else delete all[key]
  try { localStorage.setItem(KEY, JSON.stringify(all)) } catch { /* modalità privata: il colore vale solo per questa visita */ }
}

function apply(card, color) {
  if (color) {
    card.style.setProperty('--fav-color', color.hex)
    card.classList.add('has-fav-color')
  } else {
    card.style.removeProperty('--fav-color')
    card.classList.remove('has-fav-color')
  }
}

/**
 * Aggiunge alla scheda del preferito il pulsante colore e la tavolozza.
 * key: identificativo stabile del preferito; label: nome per i lettori di schermo.
 * before: elemento davanti a cui inserire il pulsante (es. il pulsante «rimuovi»).
 */
export function attachFavColor(card, key, label, before = null) {
  let current = favColor(key)
  apply(card, current)

  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'fav-color-btn'
  btn.setAttribute('aria-expanded', 'false')
  const dot = document.createElement('span')
  dot.className = 'fav-color-dot'
  dot.setAttribute('aria-hidden', 'true')
  btn.append(dot)
  const setLabel = () => btn.setAttribute('aria-label', `Colore di ${label}: ${current ? current.name : 'nessuno'}. Cambia colore`)
  setLabel()

  const palette = document.createElement('div')
  palette.className = 'fav-palette'
  palette.setAttribute('role', 'radiogroup')
  palette.setAttribute('aria-label', `Colore di ${label}`)
  palette.hidden = true
  const swatches = FAV_COLORS.map((c) => {
    const s = document.createElement('button')
    s.type = 'button'
    s.className = 'fav-swatch' + (c.id ? '' : ' is-none')
    s.setAttribute('role', 'radio')
    s.setAttribute('aria-label', c.name)
    s.title = c.name
    if (c.hex) s.style.setProperty('--swatch', c.hex)
    s.addEventListener('click', () => {
      current = c.id ? c : null
      setFavColor(key, c.id)
      apply(card, current)
      sync()
      setLabel()
      close()
      btn.focus()
    })
    palette.append(s)
    return s
  })
  const sync = () => swatches.forEach((s, i) => s.setAttribute('aria-checked', String((FAV_COLORS[i].id || '') === (current?.id || ''))))
  sync()

  const close = () => { palette.hidden = true; btn.setAttribute('aria-expanded', 'false') }
  btn.addEventListener('click', () => {
    const open = palette.hidden
    document.querySelectorAll('.fav-palette:not([hidden])').forEach((p) => { p.hidden = true; p.previousElementSibling?.setAttribute?.('aria-expanded', 'false') })
    palette.hidden = !open
    btn.setAttribute('aria-expanded', String(open))
    if (open) (swatches.find((s) => s.getAttribute('aria-checked') === 'true') || swatches[0]).focus()
  })
  palette.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { close(); btn.focus(); return }
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return
    e.preventDefault()
    const i = swatches.indexOf(document.activeElement)
    const n = swatches.length
    swatches[(i + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : n - 1)) % n].focus()
  })

  if (before) card.insertBefore(btn, before)
  else card.append(btn)
  btn.after(palette)
  return btn
}
