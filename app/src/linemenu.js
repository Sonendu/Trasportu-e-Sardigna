// Menu della linea (Sardegna e Continente): toccando una linea si sceglie
// «Mostra percorso» (mappa con il tracciato e le frecce della direzione),
// «Fermate della linea» o «Orari di partenza». Più le frecce sulle mappe.
import L from 'leaflet'

const ICON_ROUTE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8 18h6.5a3.5 3.5 0 0 0 0-7h-5a3.5 3.5 0 0 1 0-7H16"/></svg>'
const ICON_STOPS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M7 4v16"/><circle cx="7" cy="6" r="2.2" fill="currentColor"/><circle cx="7" cy="12" r="2.2" fill="currentColor"/><circle cx="7" cy="18" r="2.2" fill="currentColor"/><path d="M12 6h8M12 12h8M12 18h8"/></svg>'
const ICON_TIMES = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>'

let dlg = null
let resolver = null

function build() {
  dlg = document.createElement('dialog')
  dlg.className = 'line-menu-dialog'
  dlg.setAttribute('aria-labelledby', 'lineMenuTitle')
  dlg.innerHTML = `<div class="modal-card">
    <div class="modal-head"><div><h2 id="lineMenuTitle">Linea</h2><p id="lineMenuSub"></p></div>
      <button class="modal-close" type="button" data-pick="" aria-label="Chiudi"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
    <div class="line-menu-body">
      <button type="button" class="line-menu-opt" data-pick="route">${ICON_ROUTE}<span><strong>Mostra percorso</strong><small>Mappa con il tracciato e la direzione di marcia</small></span></button>
      <button type="button" class="line-menu-opt" data-pick="stops">${ICON_STOPS}<span><strong>Fermate della linea</strong><small>Elenco delle fermate: tocca una fermata per le attese</small></span></button>
      <button type="button" class="line-menu-opt" data-pick="times">${ICON_TIMES}<span><strong>Orari di partenza</strong><small>Partenze per fermata e giorno</small></span></button>
    </div></div>`
  dlg.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick]')
    if (b) { finish(b.dataset.pick || null); return }
    if (e.target === dlg) finish(null) // tocco fuori dalla scheda
  })
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(null) })
  document.body.append(dlg)
}

function finish(v) {
  if (dlg?.open) dlg.close()
  const r = resolver
  resolver = null
  r?.(v)
}

/** Chiede cosa mostrare della linea. Risolve 'route' | 'stops' | 'times' | null (annullato). */
export function askLineView({ title, sub, badge } = {}) {
  if (!dlg) build()
  if (resolver) finish(null)
  const h = dlg.querySelector('#lineMenuTitle')
  h.replaceChildren()
  if (badge) h.append(badge, document.createTextNode(' '))
  h.append(document.createTextNode(title || 'Linea'))
  dlg.querySelector('#lineMenuSub').textContent = sub || 'Cosa vuoi vedere?'
  return new Promise((res) => {
    resolver = res
    try { dlg.showModal() } catch { dlg.setAttribute('open', '') }
    dlg.querySelector('[data-pick="route"]').focus()
  })
}

/** Interruttore «Percorso | Fermate | Orari» dentro il dettaglio della linea. */
export function mountModeSwitch(box, mode, onChange) {
  if (!box) return
  if (!box.childElementCount) {
    box.classList.add('line-mode-switch')
    box.setAttribute('role', 'group')
    box.setAttribute('aria-label', 'Cosa mostrare della linea')
    for (const [k, label, icon] of [['route', 'Percorso', ICON_ROUTE], ['stops', 'Fermate', ICON_STOPS], ['times', 'Orari', ICON_TIMES]]) {
      const b = document.createElement('button')
      b.type = 'button'
      b.dataset.mode = k
      b.innerHTML = `${icon}<span>${label}</span>`
      b.addEventListener('click', () => { if (box.dataset.current !== k) box._onChange?.(k) })
      box.append(b)
    }
  }
  box._onChange = onChange
  box.dataset.current = mode
  box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)))
}

/**
 * Frecce lungo il tracciato nel verso di marcia. Restituisce i livelli aggiunti.
 * L'angolo si calcola in proiezione Mercatore (conserva gli angoli a ogni zoom).
 */
export function addDirectionArrows(map, latlngs, color = '#087b52') {
  const pts = (latlngs || []).map((p) => L.latLng(p)).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
  if (pts.length < 2) return []
  const cum = [0]
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i - 1].distanceTo(pts[i]))
  const total = cum[cum.length - 1]
  if (!(total > 30)) return []
  const n = Math.max(2, Math.min(14, Math.round(total / 600)))
  const step = total / (n + 1)
  const crs = map.options.crs
  const out = []
  let seg = 1
  for (let k = 1; k <= n; k++) {
    const d = step * k
    while (seg < pts.length - 1 && cum[seg] < d) seg++
    const a = pts[seg - 1], b = pts[seg]
    const len = cum[seg] - cum[seg - 1] || 1
    const t = Math.min(1, Math.max(0, (d - cum[seg - 1]) / len))
    const at = L.latLng(a.lat + (b.lat - a.lat) * t, a.lng + (b.lng - a.lng) * t)
    const pa = crs.latLngToPoint(a, 0), pb = crs.latLngToPoint(b, 0)
    const deg = Math.atan2(pb.y - pa.y, pb.x - pa.x) * 180 / Math.PI
    const icon = L.divIcon({
      className: 'dir-arrow-icon',
      html: `<span class="dir-arrow" style="--a:${deg.toFixed(1)}deg;--c:${color}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6.5 4.5 15 10l-8.5 5.5z"/></svg></span>`,
      iconSize: [22, 22],
      iconAnchor: [11, 11],
    })
    out.push(L.marker(at, { icon, interactive: false, keyboard: false, zIndexOffset: 400 }).addTo(map))
  }
  return out
}
