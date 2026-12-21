// Lingue del sito (20/12/2026). Il testo dell'interfaccia è scritto in italiano
// nel codice; qui lo si traduce al volo nel DOM: nodi di testo e attributi
// (placeholder, aria-label, title, alt), anche quelli creati dopo dal codice.
// I dizionari stanno in ./i18n/<lingua>.json (generati da tools/i18n_build.py):
//   { "s": { "testo italiano": "traduzione" }, "p": [["Tra {0} min", "In {0} min"]] }
// Nomi di fermate, linee e avvisi dei gestori non sono nei dizionari: restano
// come li pubblica il gestore. Per escludere un elemento: translate="no".

export const LANGS = [
  { id: 'it', label: 'Italiano', short: 'IT' },
  { id: 'en', label: 'English', short: 'EN' },
  { id: 'es', label: 'Español', short: 'ES' },
  { id: 'fr', label: 'Français', short: 'FR' },
  { id: 'de', label: 'Deutsch', short: 'DE' },
  { id: 'pt', label: 'Português', short: 'PT' },
  { id: 'zh', label: '中文', short: '中文' },
]
const HTML_LANG = { it: 'it', en: 'en', es: 'es', fr: 'fr', de: 'de', pt: 'pt-BR', zh: 'zh-CN' }
const KEY = 'tes:lang'
const ATTRS = ['placeholder', 'aria-label', 'title', 'alt']
const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'CODE', 'PRE'])
const loaders = import.meta.glob('./i18n/*.json')

let lang = 'it'
let exact = new Map()
let patterns = []
let observer = null
const textRec = new WeakMap() // nodo → { src, out }
const attrRec = new WeakMap() // elemento → { attr: { src, out } }
const listeners = new Set()

const WS = /\s+/g
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function compile(dict) {
  exact = new Map(Object.entries(dict.s || {}))
  patterns = (dict.p || []).map(([src, out]) => {
    const parts = src.split(/\{(\d+)\}/)
    let re = '^'
    const order = []
    let longest = ''
    parts.forEach((p, i) => {
      if (i % 2) { re += '([\\s\\S]+?)'; order.push(Number(p)) } else { re += esc(p); if (p.trim().length > longest.length) longest = p.trim() }
    })
    // prefisso fisso più lungo prima: «Orari della linea da {0}» batte «Orari della linea {0} da {1}»
    return { re: new RegExp(re + '$'), out, order, anchor: longest, prefix: parts[0].length, weight: src.replace(/\{\d+\}/g, '').length }
  }).filter((p) => p.anchor.length >= 2).sort((a, b) => b.prefix - a.prefix || b.weight - a.weight)
}

function viaPattern(core) {
  for (const p of patterns) {
    if (!core.includes(p.anchor)) continue
    const m = core.match(p.re)
    if (!m) continue
    const vals = []
    p.order.forEach((n, i) => { vals[n] = m[i + 1] })
    return p.out.replace(/\{(\d+)\}/g, (_, n) => fragment(vals[n] ?? ''))
  }
  return null
}

// pezzo catturato da un modello («· prossima 11:23 · verso Sassari»): si traducono le sue parti
function fragment(v, depth = 0) {
  const core = v.trim()
  if (!core || depth > 1) return v
  const hit = exact.get(core)
  if (hit != null) return v.replace(core, hit)
  if (!core.includes(' · ') && !/^·/.test(core)) {
    const pat = viaPatternNoFrag(core)
    return pat != null ? v.replace(core, pat) : v
  }
  return v.split(' · ').map((x) => (x.trim() ? fragment(x, depth + 1) : x)).join(' · ')
}
function viaPatternNoFrag(core) {
  for (const p of patterns) {
    if (!core.includes(p.anchor)) continue
    const m = core.match(p.re)
    if (!m) continue
    const vals = []
    p.order.forEach((n, i) => { vals[n] = m[i + 1] })
    return p.out.replace(/\{(\d+)\}/g, (_, n) => { const x = vals[n] ?? ''; return exact.get(x.trim()) ?? x })
  }
  return null
}

function lookup(core) {
  const hit = exact.get(core)
  if (hit != null) return hit
  const pat = viaPattern(core)
  if (pat != null) return pat
  // «Autobus · ARST», «Fermata · CTM»: si traducono i pezzi separati da « · »
  if (core.includes(' · ')) {
    let changed = false
    const out = core.split(' · ').map((x) => { const t = exact.get(x) ?? viaPattern(x); if (t != null) { changed = true; return t } return x })
    if (changed) return out.join(' · ')
  }
  return null
}

/** Traduce una stringa italiana nella lingua attiva (uguale se non è nel dizionario). */
export function t(s) {
  if (lang === 'it' || s == null) return s
  const str = String(s)
  const m = str.match(/^(\s*)([\s\S]*?)(\s*)$/)
  const core = m[2].replace(WS, ' ')
  if (!core || !/\p{L}/u.test(core)) return str
  const out = lookup(core)
  return out == null ? str : m[1] + out + m[3]
}

function skipped(el) {
  return !el || SKIP.has(el.nodeName) || el.isContentEditable || !!el.closest?.('[translate="no"]')
}

function doText(n) {
  const el = n.parentElement
  if (skipped(el)) return
  const rec = textRec.get(n)
  const cur = n.data
  const src = rec && cur === rec.out ? rec.src : cur
  const out = t(src)
  textRec.set(n, { src, out })
  if (out !== cur) n.data = out
}

function doAttr(el, a) {
  if (!el.hasAttribute(a) || skipped(el)) return
  let recs = attrRec.get(el)
  if (!recs) { recs = {}; attrRec.set(el, recs) }
  const rec = recs[a]
  const cur = el.getAttribute(a)
  const src = rec && cur === rec.out ? rec.src : cur
  const out = t(src)
  recs[a] = { src, out }
  if (out !== cur) el.setAttribute(a, out)
}

function walk(root) {
  if (!root) return
  if (root.nodeType === 3) { doText(root); return }
  if (root.nodeType !== 1 && root.nodeType !== 9) return
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.nodeType === 1 && SKIP.has(n.nodeName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  })
  let n = root.nodeType === 1 ? root : tw.nextNode()
  if (root.nodeType === 1) n = root
  while (n) {
    if (n.nodeType === 3) doText(n)
    else for (const a of ATTRS) if (n.hasAttribute(a)) doAttr(n, a)
    n = tw.nextNode()
  }
}

function observe() {
  if (observer) return
  observer = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'characterData') doText(m.target)
      else if (m.type === 'attributes') doAttr(m.target, m.attributeName)
      else m.addedNodes.forEach(walk)
    }
  })
  observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS })
}

// alert/confirm/prompt scritti in italiano nel codice
let dialogsPatched = false
function patchDialogs() {
  if (dialogsPatched) return
  dialogsPatched = true
  for (const k of ['alert', 'confirm', 'prompt']) {
    const orig = window[k]?.bind(window)
    if (orig) window[k] = (msg, ...rest) => orig(t(msg), ...rest)
  }
}

function stored() { try { return localStorage.getItem(KEY) } catch { return null } }

/** Lingua iniziale: quella scelta, altrimenti quella del browser se è tra le nostre, altrimenti italiano. */
export function initialLang() {
  const s = stored()
  if (s && LANGS.some((l) => l.id === s)) return s
  for (const raw of navigator.languages || [navigator.language || 'it']) {
    const id = String(raw).toLowerCase().split('-')[0]
    if (LANGS.some((l) => l.id === id)) return id
  }
  return 'it'
}

export function currentLang() { return lang }
export function onLangChange(fn) { listeners.add(fn); return () => listeners.delete(fn) }

/** Cambia lingua (save=true quando la sceglie la persona). */
export async function setLang(id, { save = true } = {}) {
  if (!LANGS.some((l) => l.id === id)) id = 'it'
  if (save) { try { localStorage.setItem(KEY, id) } catch { /* archivio non disponibile */ } }
  if (id === 'it') { exact = new Map(); patterns = [] } else {
    const load = loaders[`./i18n/${id}.json`]
    if (!load) return
    try { compile((await load()).default) } catch { return }
  }
  lang = id
  document.documentElement.lang = HTML_LANG[id] || id
  if (id !== 'it') { observe(); patchDialogs() }
  walk(document.documentElement)
  syncPickers()
  listeners.forEach((fn) => { try { fn(id) } catch { /* ignora */ } })
}

// selettori di lingua: <select data-lang-picker> e pulsanti [data-lang-button]
function syncPickers() {
  document.querySelectorAll('select[data-lang-picker]').forEach((s) => { s.value = lang })
  document.querySelectorAll('[data-lang-short]').forEach((e) => { e.textContent = LANGS.find((l) => l.id === lang)?.short || 'IT' })
}

export function mountLangPickers() {
  document.querySelectorAll('select[data-lang-picker]').forEach((s) => {
    if (s.dataset.ready) return
    s.dataset.ready = '1'
    s.setAttribute('translate', 'no')
    s.replaceChildren(...LANGS.map((l) => { const o = document.createElement('option'); o.value = l.id; o.textContent = l.label; o.lang = HTML_LANG[l.id]; return o }))
    s.value = lang
    s.addEventListener('change', () => setLang(s.value))
  })
  const dlg = document.getElementById('langDialog')
  document.querySelectorAll('[data-lang-button]').forEach((b) => {
    if (b.dataset.ready) return
    b.dataset.ready = '1'
    b.addEventListener('click', () => { if (dlg) { try { dlg.showModal() } catch { dlg.setAttribute('open', '') } dlg.querySelector(`[data-lang="${lang}"]`)?.focus() } })
  })
  if (dlg && !dlg.dataset.ready) {
    dlg.dataset.ready = '1'
    const list = dlg.querySelector('.lang-list')
    list.replaceChildren(...LANGS.map((l) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'lang-option'
      b.dataset.lang = l.id
      b.lang = HTML_LANG[l.id]
      b.setAttribute('translate', 'no')
      b.textContent = l.label
      b.addEventListener('click', async () => { await setLang(l.id); dlg.close() })
      return b
    }))
    dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close() })
  }
  syncPickers()
  dlg?.querySelectorAll('.lang-option').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === lang)))
  onLangChange(() => dlg?.querySelectorAll('.lang-option').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === lang))))
}
