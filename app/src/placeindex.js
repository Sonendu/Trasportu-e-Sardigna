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
// parole troppo comuni nei nomi dei comuni per indicarne uno («san», «monte»…)
const WEAK_TOWN = new Set(['san', 'santa', 'santo', 'sant', 'santissimo', 'monte', 'porto', 'villa', 'nuova', 'nuovo', 'marina', 'torre', 'terra', 'castel', 'castello', 'isola', 'santu', 'sa', 'su', 'is', 'sas', 'de', 'di'])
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
// doppie tolte: «poeto» e «poetto», «viladosola» e «villadossola» coincidono
const squash = (w) => w.replace(/(.)\1+/g, '$1')

function buildIndex(data) {
  const items = data.items
  const towns = data.towns || []
  const cats = data.cats || []
  const vocab = new Map() // parola -> elenco di elementi
  const catVocab = new Map() // parola del tipo di luogo («stazione») -> elementi
  const townVocab = new Map() // parola -> elenco di comuni
  const add = (map, tok, id) => {
    let list = map.get(tok)
    if (!list) map.set(tok, (list = []))
    if (list[list.length - 1] !== id) list.push(id)
  }
  const itemTokens = new Array(items.length)
  for (let i = 0; i < items.length; i++) {
    const [name, , , , , cat, alias] = items[i]
    const toks = tokens(alias ? `${name} ${alias.replace(/\|/g, ' ')}` : name)
    itemTokens[i] = toks
    for (const t of toks) add(vocab, t, i)
    // il tipo di luogo si può cercare: «stazione sassari», «ospedale nuoro»
    if (cat >= 0 && cats[cat]) for (const t of tokens(cats[cat])) if (!toks.includes(t)) add(catVocab, t, i)
  }
  towns.forEach((t, i) => { for (const tok of tokens(t)) add(townVocab, tok, i) })
  // quante voci ha ogni comune: a parità di nome si preferiscono i centri più grandi
  const townSize = new Array(towns.length).fill(0)
  for (const it of items) if (it[2] >= 0) townSize[it[2]]++
  const maxSize = Math.max(2, ...townSize)
  const townWeight = townSize.map((n) => Math.log10(n + 1) / Math.log10(maxSize + 1))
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
  const lodging = new Set(cats.map((c, i) => (/^(Hotel|Ostello|Campeggio|B&B|Affittacamere)$/i.test(c) ? i : -1)).filter((i) => i >= 0))
  return { data, items, towns, cats, lodging, vocab, catVocab, townVocab, byFirst, bySecond, itemTokens, townWeight }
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
  const qs = squash(q)
  const scan = (list) => {
    for (const w of list) {
      if (isLast && q.length >= 2 && w.startsWith(q)) { put(w, w === q ? 1 : 0.92); continue }
      if (q.length >= 4 && squash(w) === qs) { put(w, 0.92); continue }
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
function isSubsequence(words, toks) {
  let j = 0
  for (const t of toks) if (j < words.length && t === words[j]) j++
  return j === words.length
}

export async function searchPlaceIndex(area, term, { limit = 6, near = null, preferTown = null } = {}) {
  const ix = await loadPlaceIndex(area)
  const raw = tokens(term)
  if (!raw.length || normText(term).length < 2) return []
  const significant = raw.filter((t) => !GENERIC.has(t))
  const words = significant.length ? significant : raw
  const lastWord = raw[raw.length - 1]
  const scores = new Map() // elemento -> {sum, hit: insieme delle parole trovate nel nome}
  // per ogni parola, i comuni il cui nome le somiglia («quartu» → Quartu Sant'Elena)
  const townHits = words.map(() => new Map())
  words.forEach((w, wi) => {
    const isLast = wi === words.length - 1 && w === lastWord
    const weight = Math.min(1, 0.45 + w.length / 8)
    const matches = matchWord(ix, w, isLast)
    // la parola può essere anche il nome del comune (solo se la ricerca ha più parole)
    if (words.length > 1 && w.length >= 3 && !WEAK_TOWN.has(w)) {
      const errs = maxErrors(w.length)
      for (const [tw, list] of ix.townVocab) {
        let q = 0
        if (tw === w) q = 1
        else if (isLast && w.length >= 3 && tw.startsWith(w)) q = 0.9
        else if (w.length >= 4 && squash(tw) === squash(w)) q = 0.9
        else if (errs && editDistance(w, tw, errs) <= errs) q = 0.75
        if (q) for (const t of list) townHits[wi].set(t, Math.max(townHits[wi].get(t) || 0, q * weight))
      }
    }
    const best = new Map()
    for (const [vw, q] of matches) {
      for (const id of ix.vocab.get(vw)) if ((best.get(id) || 0) < q) best.set(id, q)
    }
    for (const [id, q] of best) {
      const s = scores.get(id) || { sum: 0, hit: new Set(), cat: 0 }
      s.sum += q * weight
      s.hit.add(wi)
      scores.set(id, s)
    }
    // il tipo di luogo («stazione», «ospedale»): vale come parola trovata, ma da solo non basta
    if (w.length >= 4) {
      for (const [cw, list] of ix.catVocab) {
        const q = cw === w ? 0.85 : (isLast && cw.startsWith(w)) ? 0.8 : (squash(cw) === squash(w) || editDistance(w, cw, 1) <= 1) ? 0.7 : 0
        if (!q) continue
        for (const id of list) {
          const s = scores.get(id) || { sum: 0, hit: new Set(), cat: 0 }
          if (s.hit.has(wi)) continue
          s.sum += q * weight
          s.hit.add(wi)
          s.cat++
          scores.set(id, s)
        }
      }
    }
  })
  // gli elementi del comune nominato contano anche se il nome non contiene quella parola
  const anyTown = townHits.some((m) => m.size)
  const needed = Math.max(1, words.length - (words.length >= 3 ? 1 : 0))
  const genericTyped = raw.filter((t) => GENERIC.has(t))
  const termNorm = raw.join(' ')
  const out = []
  for (const [id, s] of scores) {
    const it = ix.items[id]
    const [name, kind, town] = it
    let viaTown = 0, townScore = 0
    townHits.forEach((m, wi) => {
      if (!m.has(town)) return
      townScore = Math.max(townScore, m.get(town))
      if (!s.hit.has(wi)) viaTown++
    })
    if (s.hit.size + viaTown < needed) continue
    // senza nessuna parola del nome non è un risultato (solo il comune)
    if (!s.hit.size) continue
    // trovato solo per tipo e comune («stazione» + «sassari»), senza parole del nome
    const onlyType = s.hit.size === s.cat
    let score = s.sum / Math.max(1, words.length - viaTown)
    const nameNorm = tokens(name).join(' ')
    if (nameNorm.startsWith(termNorm)) score += 0.25
    // parole scritte tutte presenti e nello stesso ordine («via garibaldi» ~ «Via Giuseppe Garibaldi»)
    else if (raw.length > 1 && isSubsequence(raw, nameNorm.split(' '))) score += 0.22
    else if (termNorm.length >= 6 && nameNorm.includes(termNorm)) score += 0.1
    if (townScore) score += 0.35 * townScore
    if (genericTyped.length && genericTyped.some((g) => ix.itemTokens[id][0] === g)) score += 0.08
    // «via …», «piazza …»: si cerca una strada, non una città o un luogo
    if (kind !== 2 && genericTyped.some((g) => STREET_WORDS.has(g))) score -= 0.3
    // comune scritto nella ricerca ma l'elemento è altrove
    if (anyTown && !townScore) score -= 0.15
    if (onlyType) score -= 0.35
    // alberghi e simili: utili, ma raramente sono la meta che si cerca
    if (kind === 3 && ix.lodging.has(it[5]) && !nameNorm.startsWith(termNorm)) score -= 0.12
    score += 0.1 * (ix.townWeight[town] || 0)
    // città scelta nella sezione Continente: a parità, prima il suo comune
    if (preferTown && ix.towns[town] === preferTown) score += 0.08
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
