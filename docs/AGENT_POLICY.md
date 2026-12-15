# Politica di orchestrazione a tre modelli (risparmio token)

Data: 15 dicembre 2026 · Si applica a ogni sessione di lavoro su questo progetto.

## Ruoli

| Ruolo | Modello | Ragionamento | Compito |
|---|---|---|---|
| **Coordinatore** | GLM 5.3 | alto | Legge le guide e il codice chiave, sceglie le priorità, spezza il lavoro in compiti piccoli e autosufficienti, verifica il risultato finale. È l'unico che legge documentazione lunga e fa scelte di architettura. |
| **Esecutore** | DeepSeek V4.1 Flash | basso | Implementa un solo compito per volta, con istruzioni precise (file, righe, comportamento atteso). Non esplora il progetto oltre i file indicati. |
| **Controllore** | GLM 5.3 | medio | Rivede solo il diff del compito appena eseguito: correttezza, regressione, rispetto delle regole del progetto (CONTESTO.md §5). Non riscrive il codice: segnala problemi all'esecutore. |

## Regole di risparmio token

1. **Un compito per sessione esecutore.** Prompt autosufficiente con percorsi assoluti dei file, righe di riferimento e criteri di "fatto". Niente "migliora il sito".
2. **L'esecutore non legge le guide.** Il coordinatore estrae dalla guida solo i requisiti del compito e li incolla nel prompt. Le guide restano in `/Users/alessio/Documents/Sardegna Transit/RIADATTAMENTO/`.
3. **Nessun dump di file interi nel prompt.** L'esecutore legge i file con offset/limit o grep; il coordinatore passa solo righe e firme rilevanti.
4. **Il controllore rivede il diff, non il progetto.** Consegna: elenco puntato di problemi (file:riga, gravità) o "nessun problema". Massimo 1 giro di fix per compito; oltre, interviene il coordinatore.
5. **Verifica meccanica prima del modello.** `npm run build` e grep dei comportamenti attesi si fanno con la shell, non consumando contesto del modello.
6. **Output sintetico.** Ogni sessione riassume in ≤10 righe cosa ha cambiato e come l'ha verificato.
7. **Nessuna azione con effetti esterni** (deploy, migrazioni remote, push) senza autorizzazione esplicita dell'utente: il coordinatore si ferma e chiede.

## Flusso

```
Coordinatore: definisce compito + criteri di accettazione
      │
      ▼
Esecutore (DeepSeek Flash, low): implementa e auto-verifica con build
      │
      ▼
Controllore (GLM 5.3, medium): rivede il diff
      │
      ├── problemi → 1 giro di fix dell'esecutore → ri-controllo rapido
      ▼
Coordinatore: verifica finale (build + flusso reale) e riferisce all'utente
```

## Scelte di priorità

L'ordine delle priorità segue la guida alla riscrittura (§15): P0 inserimento libero
e risoluzione indirizzi, P0 countdown/stato programmato-live, P0 pipeline feed.
Le regole non negoziabili del progetto sono in `CONTESTO.md` §5 e nella guida §0.2.
