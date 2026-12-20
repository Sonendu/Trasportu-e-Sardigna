// Ricerca locale di vie, località e luoghi, tollerante agli errori di battitura.
//
// L'elenco (OpenStreetMap, preparato dal workflow places-index in
// /geo/<area>.json) si scarica una volta alla prima ricerca e resta in memoria.
// La ricerca avviene tutta nel browser: il testo digitato non viene inviato a
// nessuno. Come nelle app di mappe:
//  – l'ultima parola si completa mentre si scrive («villad» → Villadossola);
//  – ogni parola tollera 1 errore (2 se lunga): lettere sbagliate, mancanti,
//    in più o scambiate («viladosola», «villadsosola»);
//  – le parole generiche («via», «piazza», «di»…) contano poco; il nome del comune
//    scritto nella ricerca («via roma quartu») sposta in alto le vie di quel comune.

const indexes = new Map()

const GENERIC = new Set(['via', 'viale', 'vle', 'piazza', 'pza', 'piazzale', 'corso', 'cso', 'largo', 'vicolo', 'vico', 'strada', 'localita', 'loc',
  'lungomare', 'traversa', 'salita', 'contrada', 'di', 'del', 'della', 'dei', 'delle', 'degli', 'da', 'de', 'e', 'la', 'il', 'lo', 'le', 'i', 'gli', 'a', 'al', 'alla', 'in', 'sa', 'su', 'is', 'sas', 'sos'])
// abbreviazioni frequenti → forma intera
const ABBREV = { 'v': 'via', 'vle': 'viale', 'pza': 'piazza', 'pzza': 'piazza', 'p': 'piazza', 'cso': 'corso', 'c': 'corso', 'lgo': 'largo', 's': 'san', 'ss': 'santissimo', 'sta': 'santa', 'sto': 'santo', 'loc': 'localita', 'fraz': 'frazione', 'osp': 'ospedale', 'staz': 'stazione', 'aerop': 'aeroporto' }
const KIND_LABEL = ['Città', 'Località', 'Via', 'Luogo']
const STREET_WORDS = new Set(['via', 'viale', 'piazza', 'piazzale', 'corso', 'largo', 'vicolo', 'vico', 'strada', 'lungomare', 'traversa', 'salita'])

export function normText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function tokens(value) {
  return normText(value).split(' ').filter(Boolean).map((t) => ABBREV[t] || t)
}

// distanza di Damerau-Levenshtein (con scambio di lettere vicine), con uscita
// anticipata oltre «max»
function editDistance(a, b, max) {
  const la = a.length, lb = b.length
  if (Math.abs(la - lb) > max) return max + 1
  let prev2 = null
  let prev = new Array(lb + 1)
  for (let j = 0; j <= lb; j++) prev[j] = j
  for (let i = 1; i <= la; i++) {
    const cur = new Array(lb + 1)
    cur[0] = i
    let rowMin = cur[0]
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1)
      cur[j] = v
      if (v < rowMin) rowMin = v
    }
    if (rowMin > max) return max + 1
    prev2 = prev
    prev = cur
  }
  return prev[lb]
}

const maxErrors = (len) => (len >= 8 ? 2 : len >= 4 ? 1 : 0)

function buildIndex(data) {
  const items = data.items
  const towns = data.towns || []
  const cats = data.cats || []
  const vocab = new Map() // parola -> elenco di elementi
  const townVocab = new Map() // parola -> elenco di comuni
  const add = (map, tok, id) => {
    let list = map.get(tok)
    if (!list) map.set(tok, (list = []))
    if (list[list.length - 1] !== id) list.push(id)
  }
  const itemTokens = new Array(items.length)
  for (let i = 0; i < items.length; i++) {
    const [name, , , , , , alias] = items[i]
    const toks = tokens(alias ? `${name} ${alias.replace(/\|/g, ' ')}` : name)
    itemTokens[i] = toks
    for (const t of toks) add(vocab, t, i)
  }
  towns.forEach((t, i) => { for (const tok of tokens(t)) add(townVocab, tok, i) })
  // parole raggruppate per lettera iniziale (e per seconda lettera, per gli errori sulla prima)
  const byFirst = new Map(), bySecond = new Map()
  for (const w of vocab.keys()) {
    if (!byFirst.has(w[0])) byFirst.set(w[0], [])
    byFirst.get(w[0]).push(w)
    if (w.length >= 5) {
      if (!bySecond.has(w[1])) bySecond.set(w[1], [])
      bySecond.get(w[1]).push(w)
    }
  }
  return { data, items, towns, cats, vocab, townVocab, byFirst, bySecond, itemTokens }
}

export function loadPlaceIndex(area) {
  if (!indexes.has(area)) {
    const p = fetch(`/geo/${area}.json`, { cache: 'force-cache' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(buildIndex)
      .catch((e) => { indexes.delete(area); throw e })
    indexes.set(area, p)
  }
  return indexes.get(area)
}

// parole del vocabolario simili a «q»: [parola, qualità 0..1]
function matchWord(ix, q, isLast) {
  const out = new Map()
  const put = (w, s) => { if ((out.get(w) || 0) < s) out.set(w, s) }
  if (ix.vocab.has(q)) put(q, 1)
  const errs = maxErrors(q.length)
  const scan = (list) => {
    for (const w of list) {
      if (isLast && q.length >= 2 && w.startsWith(q)) { put(w, w === q ? 1 : 0.92); continue }
      if (errs) {
        const d = editDistance(q, w, errs)
        if (d <= errs) { put(w, d === 1 ? 0.78 : 0.6); continue }
        // completamento con errore: «viladoss» ~ «villadossola»
        if (isLast && q.length >= 4 && w.length > q.length) {
          const dp = Math.min(editDistance(q, w.slice(0, q.length), 1), editDistance(q, w.slice(0, q.length + 1), 1))
          if (dp <= 1) put(w, 0.7)
        }
      }
    }
  }
  scan(ix.byFirst.get(q[0]) || [])
  if (q.length >= 5) scan(ix.bySecond.get(q[1]) || [])
  return out
}

/**
 * Cerca «term» nell'elenco dell'area. Restituisce al massimo «limit» risultati:
 * { name, kind (0 città, 1 località, 2 via, 3 luogo), kindLabel, town, lat, lon, score }
 * near: [lat, lon] opzionale, per preferire i risultati vicini a parità di punteggio.
 */
export async function searchPlaceIndex(area, term, { limit = 6, near = null } = {}) {
  const ix = await loadPlaceIndex(area)
  const raw = tokens(term)
  if (!raw.length || normText(term).length < 2) return []
  const significant = raw.filter((t) => !GENERIC.has(t))
  const words = significant.length ? significant : raw
  const lastWord = raw[raw.length - 1]
  const scores = new Map() // elemento -> {sum, hits}
  const townBonus = new Map()
  const usedWords = []
  for (const w of words) {
    const isLast = w === lastWord
    const weight = Math.min(1, 0.45 + w.length / 8)
    const matches = matchWord(ix, w, isLast)
    // la parola può essere anche il nome del comune
    for (const [tw, list] of ix.townVocab) {
      const ok = tw === w || (isLast && w.length >= 3 && tw.startsWith(w)) || (maxErrors(w.length) && editDistance(w, tw, maxErrors(w.length)) <= maxErrors(w.length))
      if (ok) for (const t of list) townBonus.set(t, Math.max(townBonus.get(t) || 0, weight))
    }
    if (!matches.size) { usedWords.push({ w, matched: false }); continue }
    usedWords.push({ w, matched: true })
    const best = new Map()
    for (const [vw, q] of matches) {
      for (const id of ix.vocab.get(vw)) if ((best.get(id) || 0) < q) best.set(id, q)
    }
    for (const [id, q] of best) {
      const s = scores.get(id) || { sum: 0, hits: 0 }
      s.sum += q * weight
      s.hits += 1
      scores.set(id, s)
    }
  }
  // parole che corrispondono solo a un comune (es. «quartu»): non devono escludere le vie
  const townOnly = usedWords.filter((u) => !u.matched).length
  const needed = Math.max(1, words.length - townOnly - (words.length >= 3 ? 1 : 0))
  const genericTyped = raw.filter((t) => GENERIC.has(t))
  const out = []
  for (const [id, s] of scores) {
    if (s.hits < needed) continue
    const it = ix.items[id]
    const [name, kind, town] = it
    let score = s.sum / words.length
    const nameNorm = normText(name)
    if (nameNorm.startsWith(normText(term))) score += 0.25
    if (townBonus.has(town)) score += 0.35 * townBonus.get(town)
    if (genericTyped.length && genericTyped.some((g) => ix.itemTokens[id][0] === g)) score += 0.08
    // «via …», «piazza …»: si cerca una strada, non una città o un luogo
    if (kind !== 2 && genericTyped.some((g) => STREET_WORDS.has(g))) score -= 0.3
    // comune scritto nella ricerca ma l'elemento è altrove
    if (townBonus.size && !townBonus.has(town)) score -= 0.15
    if (kind === 0) score += 0.12
    if (kind === 3) score += 0.02
    score -= Math.min(0.1, Math.max(0, ix.itemTokens[id].length - words.length - 1) * 0.02)
    if (near) {
      const dLat = it[3] / 1e5 - near[0], dLon = (it[4] / 1e5 - near[1]) * 0.75
      score -= Math.min(0.15, Math.sqrt(dLat * dLat + dLon * dLon) * 0.6)
    }
    out.push({ id, score })
  }
  out.sort((a, b) => b.score - a.score)
  const seen = new Set()
  const res = []
  for (const { id, score } of out) {
    const [name, kind, town, lat, lon, cat] = ix.items[id]
    const key = `${normText(name)}|${town}`
    if (seen.has(key)) continue
    seen.add(key)
    res.push({
      name,
      kind,
      kindLabel: kind === 3 && cat >= 0 ? ix.cats[cat] : KIND_LABEL[kind],
      town: ix.towns[town] || '',
      lat: lat / 1e5,
      lon: lon / 1e5,
      score,
    })
    if (res.length >= limit) break
  }
  return res
}
