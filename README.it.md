<p align="center"><img src=".github/banner.it.svg" alt="context-guard: Si ferma prima che il contesto si riempia e chiede se passare le consegne" width="100%"></p>

<p align="right"><a href="README.md">English</a> · <b>Italiano</b></p>

# context-guard

**Claude si ferma prima che la conversazione diventi troppo lunga, e ti chiede cosa fare.** Scegli tu: chiudere con una consegna scritta per la sessione dopo, o continuare.

## Perché

Una conversazione lunga riempie il contesto del modello. A un certo punto Claude Code la compatta da solo, spesso a metà di un lavoro, e quello che si perde non lo scegli tu.

Questa mod interviene prima. Non si affida al fatto che Claude ricordi una regola: oltre la soglia i tool sono bloccati davvero.

## Cosa succede

```mermaid
flowchart LR
    A["Contesto sotto<br/>la soglia"] --> B["Soglia superata:<br/>tool bloccati"]
    B --> C{"Claude chiede:<br/>chiudo o continuo?"}
    C -- chiudi --> D["Scrive la consegna,<br/>poi sessione nuova"]
    C -- continua --> E["Scrivi<br/>/context-guard off"]
```

In basso, sotto il prompt, vedi sempre a che punto sei: `ctx 142k/180k`.

La consegna va nella mappa del progetto (`pmap/`) se c'è, altrimenti in `HANDOFF.md`. La mappa la creano le skill [`project-mapper-setup`](https://github.com/MarcoLavoro/project-mapper-setup) e [`unity-project-mapper-setup`](https://github.com/MarcoLavoro/unity-project-mapper-setup): sono facoltative.

## Installazione

Dal terminale, su Windows, macOS e Linux:

```
claude plugin install context-guard --marketplace MarcoLavoro/context-guard
```

Poi apri una sessione nuova di Claude Code. Solo per il progetto in cui sei: aggiungi `--scope project`.

Per aggiornarla: `claude plugin update context-guard@context-guard`. Per toglierla: `claude plugin uninstall context-guard`.

Per partire con una soglia diversa, aggiungi `--config thresholdTokens=150000` al comando di installazione.

**Controlla che funzioni:** scrivi `/context-guard`. Risponde con la fase (`ok`), i token usati e la soglia.

## Comandi

| Comando | Cosa fa |
|---|---|
| `/context-guard` | Mostra fase, token e soglia |
| `/context-guard soglia 150k` | Cambia la soglia (minimo 10k) |
| `/context-guard off` | La spegne in questa conversazione |
| `/context-guard on` | La riaccende |
| `/context-guard off globale` | La spegne in tutte le chat, nuove e già aperte |
| `/context-guard on globale` | La riaccende ovunque |

La soglia predefinita è 180k token. Se Claude Code compatterebbe prima, la mod la abbassa a 20k sotto quel punto e te lo dice.

## Cosa resta permesso durante la consegna

| Permesso | Dove |
|---|---|
| Farti domande | sempre |
| Scrivere | in una cartella `pmap` o in `HANDOFF.md` |
| Leggere e cercare | lì, e nelle cartelle delle due skill mapper |
| Le skill `project-mapper` e `unity-project-mapper` | sempre |
| Aprire una sessione nuova | nell'app desktop |

Tutto il resto viene negato con un messaggio che comincia con `CONTEXT GUARD`.

**Mai bloccati:** i subagent e le sessioni non interattive (`claude -p`, script), dove nessuno potrebbe rispondere alla domanda. Se è la mod a rompersi, i tool passano.

## Se qualcosa non va

| Sintomo | Cosa fare |
|---|---|
| `/context-guard` non esiste | Apri una sessione nuova o esegui `/reload-plugins` |
| La mod non riesce a salvare la soglia | Ti mostra il comando da terminale che la salva |
| La mod non si carica e parla di «options do not fit» | La soglia salvata è sotto 10000: `echo '{"thresholdTokens":"180000"}' \| claude plugin configure context-guard --values-stdin` |
| La soglia mostrata è più bassa della tua | È voluto: la tua sta sopra il punto di compattazione automatica |

## Requisiti e limiti

- Claude Code 2.1.323 o successivo. Provata sulla 2.1.358, su Windows; mai su macOS o Linux.
- Una consegna completa in una sessione vera non è ancora stata provata: [vedi le prove](#prove).
- Se il progetto sta dentro una cartella chiamata `pmap`, durante la consegna è tutto scrivibile.
- Il conteggio dei token è quello che comunica Claude Code: può essere leggermente indietro.

## Prove

Solo i test automatici: **ne passano 33 su 33**. Imitano una sessione, non sono una conversazione con Claude.

| Cosa controllano | Esito |
|---|---|
| Sotto la soglia non blocca niente, sopra blocca gli strumenti | ✅ |
| Dopo la tua risposta si possono scrivere solo i file della consegna | ✅ |
| Con `..` nei percorsi non si esce dalla cartella della mappa | ✅ |
| La soglia si abbassa da sola se il modello compatterebbe prima | ✅ |
| `off`, `on`, `reset` e il comando della soglia fanno quello che dicono | ✅ |
| Non blocca mai i subagent e le sessioni senza nessuno davanti | ✅ |
| Se la misura non riesce, il lavoro va avanti | ✅ |

**Non provato:** se Claude scrive una buona consegna in una conversazione vera. La mod non blocca apposta le sessioni senza nessuno davanti, quindi una prova automatica con il vero Claude non ci può arrivare: serve una persona che risponda alla domanda.

> [!NOTE]
> Fatti il 29 dicembre 2026 con Claude Code 2.1.358 su Windows. Per ripeterli: `claude plugin test .`

## Cosa c'è dentro

| File | A cosa serve |
|---|---|
| [`hooks/policy.ts`](hooks/policy.ts) | Le regole: soglia, fasi, percorsi ammessi |
| [`hooks/messages.ts`](hooks/messages.ts) | Tutti i testi |
| [`hooks/register.ts`](hooks/register.ts) | Il collegamento agli eventi di Claude Code |
| [`tests/`](tests/context-guard.test.ts) | I test: `claude plugin test .` |

## Progetti collegati

| Nome | Tipo | Cosa fa |
|---|---|---|
| [`terse-enforcer`](https://github.com/MarcoLavoro/terse-enforcer) | mod | Risposte corte che restano corte anche nelle conversazioni lunghe |
| [`project-mapper`](https://github.com/MarcoLavoro/project-mapper) | skill | Usa e aggiorna la mappa di un progetto |
| [`project-mapper-setup`](https://github.com/MarcoLavoro/project-mapper-setup) | skill | Crea la mappa di un progetto |
| [`unity-project-mapper`](https://github.com/MarcoLavoro/unity-project-mapper) | skill | Usa e aggiorna la mappa di un progetto Unity |
| [`unity-project-mapper-setup`](https://github.com/MarcoLavoro/unity-project-mapper-setup) | skill | Crea la mappa di un progetto Unity |

## Licenza

Copyright (c) 2026 MarcoLavoro. [PolyForm Strict 1.0.0](LICENSE.md): puoi usare la mod per scopi non commerciali. Non puoi ridistribuirla, modificarla né crearne opere derivate.
