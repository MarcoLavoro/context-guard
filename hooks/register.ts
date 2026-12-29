/**
 * register.ts — cablaggio degli hook della mod context-guard.
 *
 * Cosa fa: quando il contesto della conversazione supera la soglia (default
 * 180k token, abbassata da sola se il modello compatta prima) blocca i tool,
 * fa chiedere a Claude se fare il passaggio di consegne su pmap e, dopo la
 * risposta, permette solo le operazioni di handoff (scrivere pmap, aprire una
 * nuova sessione).
 * Quando si usa: è una mod; si carica da sola nelle sessioni dove è attiva.
 *
 * La logica di decisione sta in policy.ts, i testi in messages.ts:
 * qui solo il collegamento eventi → stato → risposta.
 */
import { atom, read, update } from 'claude-code'
import type { ConfigValue, EngineInterface, PluginOptions, Register } from 'claude-code'

import type { GuardPhase } from '../types'
import {
  COMMAND_USAGE,
  GUARD_OFF,
  GUARD_OFF_GLOBAL,
  GUARD_ON_ONLY_HERE,
  askInstruction,
  cappedToast,
  commandStatus,
  denyBeforeAsk,
  denyDuringHandoff,
  handoffInstruction,
  statusText,
  thresholdNotSaved,
  thresholdSaved,
  thresholdUsage,
  trippedToast,
  unattendedNotice,
} from './messages'
import {
  MIN_THRESHOLD,
  asPhase,
  configuredThreshold,
  effectiveThreshold,
  isOverThreshold,
  isPersonSubmit,
  isToolAllowed,
  parseScope,
  parseThreshold,
  phaseAfterDeny,
  phaseAfterMeasure,
  phaseAfterPrompt,
} from './policy'
import type { ContextLimits, EffectiveThreshold, SubmitFacts, ToolCallFacts } from './policy'

// Nome della mod: è anche il nome del comando e la prima metà della chiave /config.
const PLUGIN_NAME = 'context-guard'
const COMMAND = PLUGIN_NAME
// Chiave /config dell'opzione soglia: "<plugin>.<campo userConfig>".
const THRESHOLD_CONFIG_KEY = 'context-guard.thresholdTokens'

// Chiave in $.store (condiviso da tutte le sessioni, resta tra un avvio e l'altro):
// true = guard spento ovunque con "/context-guard off globale".
const GLOBAL_OFF_KEY = 'isOffEverywhere'

// MODIFICABILE: separatore tra le etichette nel footer (uguale in terse-enforcer).
const MODES_SEPARATOR = ' · '

// MODIFICABILE: quante volte si riprova a leggere il punto di compattazione automatica
// prima di accontentarsi della sola finestra del modello (si riparte se cambia il modello).
const MAX_LIMIT_READ_FAILURES = 3

/**
 * Fase corrente del guard. Scritta sempre con `lasts: 'transcript'`: resta con la
 * conversazione, quindi un guard spento resta spento anche riprendendola; /clear la azzera.
 */
// plugin e key scritti come letterali: il validatore della mod li deve poter leggere.
const phase = atom({ plugin: 'context-guard', key: 'phase' } as const, 'ok' as GuardPhase)

/**
 * true se in questa conversazione il guard è stato riacceso con "/context-guard on" mentre
 * era spento ovunque: vince sullo spegnimento globale. Resta con la conversazione, come la fase.
 */
const isForcedOn = atom({ plugin: 'context-guard', key: 'isForcedOn' } as const, false as boolean)

/**
 * Scritta del footer ("ctx 125k/160k"); null = niente scritta ($.state vuole dati JSON: no undefined).
 * In $.state perché il footer che la legge si ridisegna da solo a ogni scrittura.
 */
const footer = atom({ plugin: 'context-guard', key: 'footer' } as const, null as string | null)

/** Quello che la mod ricorda in memoria tra un evento e l'altro; riparte da capo a ogni reload. */
type Live = {
  /** Soglia chiesta dall'utente (opzione `thresholdTokens`), già resa sicura. */
  configured: number
  /** Ultimi token visti: serve solo per i testi, la verità resta $.session.usage(). */
  lastTokens: number | undefined
  /** Finestra del modello e punto di compattazione automatica, come li ha dati l'engine. */
  limits: ContextLimits
  /** true finché il punto di compattazione non è stato letto per la finestra corrente. */
  needsLimits: boolean
  /** Letture del punto di compattazione fallite di fila. */
  limitFailures: number
  /** false solo se l'engine ha detto che la sessione non è interattiva (`claude -p`, SDK). */
  isInteractive: boolean
  /** true dopo il primo disegno chiesto da una superficie: lì qualcuno guarda. */
  hasDrawn: boolean
  /** true dopo l'avviso "la soglia configurata non scatterebbe mai" per la finestra corrente. */
  hasWarnedCap: boolean
  /** true dopo l'avviso "sessione non interattiva: nessun blocco". */
  hasLoggedUnattended: boolean
}

/**
 * true se il guard è spento ovunque. Riletto ogni volta: così vale anche per le chat già aperte.
 * Non lancia: se lo store non si legge il guard resta attivo.
 */
async function isOffEverywhere($: EngineInterface): Promise<boolean> {
  try {
    return (await $.store.get(GLOBAL_OFF_KEY)) === true
  } catch {
    return false
  }
}

/** Fase scritta nella conversazione, scartando un valore non valido (il transcript è modificabile). */
async function readOwnPhase($: EngineInterface): Promise<GuardPhase> {
  return asPhase(await read($, phase))
}

/** Fase che vale adesso: quella della conversazione, o "off" se il guard è spento ovunque. */
async function readPhase($: EngineInterface): Promise<GuardPhase> {
  const own = await readOwnPhase($)
  if (own === 'off' || (await read($, isForcedOn)) === true) return own
  return (await isOffEverywhere($)) ? 'off' : own
}

/** Segna (o toglie) il "riacceso solo qui" di questa conversazione. */
async function setForcedOn($: EngineInterface, value: boolean): Promise<void> {
  if ((await read($, isForcedOn)) !== value) await update($, isForcedOn, () => value, { lasts: 'transcript' })
}

/** Scrive la fase della conversazione solo se cambia. @returns la fase scritta */
async function writePhase($: EngineInterface, next: GuardPhase): Promise<GuardPhase> {
  if ((await readOwnPhase($)) !== next) await update($, phase, () => next, { lasts: 'transcript' })
  return next
}

/** Scrive la scritta del footer solo se cambia (ogni scrittura ridisegna). */
async function setFooter($: EngineInterface, text: string | null): Promise<void> {
  if ((await read($, footer)) !== text) await update($, footer, () => text)
}

/**
 * Salva un'opzione userConfig nei settings via $.config.set.
 * Non lancia mai: da Claude Code 2.1.3xx $.config.set lancia "no /config row
 * with key ..." per le opzioni dei plugin, e un hook che lancia lascia il
 * comando senza risposta.
 * @returns undefined se salvata, altrimenti il motivo (rifiuto o errore).
 */
async function trySaveOption($: EngineInterface, key: string, value: ConfigValue): Promise<string | undefined> {
  try {
    return (await $.config.set({ key, value })).deny
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** Legge un campo stringa dall'input di un tool qualsiasi (gli input sono tipizzati per tool). */
function readString(input: object, key: string): string | undefined {
  const value = (input as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : undefined
}

/** Estrae dall'evento tool.call i soli dati che servono alla policy. */
function toFacts(e: object & { tool: string }): ToolCallFacts {
  return {
    // String(): su alcune build Grep e Glob non sono tra i tool tipizzati.
    tool: String(e.tool),
    filePath: readString(e, 'file_path'),
    path: readString(e, 'path'),
    pattern: readString(e, 'pattern'),
    skill: readString(e, 'skill'),
  }
}

/** Estrae da prompt.submit da dove arriva il messaggio (campi assenti su un engine più vecchio). */
function toSubmitFacts(e: object): SubmitFacts {
  const fields = e as { isMeta?: unknown; origin?: { kind?: unknown; asUser?: unknown } }
  const kind = fields.origin?.kind
  return {
    kind: typeof kind === 'string' ? kind : undefined,
    isMeta: fields.isMeta === true,
    asUser: fields.origin?.asUser === true,
  }
}

/** Le fasi in cui il guard sta bloccando qualcosa. */
function isBlocking(current: GuardPhase): boolean {
  return current === 'tripped' || current === 'asked' || current === 'handoff'
}

/** La soglia che vale adesso: quella configurata, abbassata sui limiti letti dall'engine. */
function thresholdOf(live: Live): EffectiveThreshold {
  return effectiveThreshold(live.configured, live.limits)
}

/**
 * true se la sessione gira senza nessuno davanti (`claude -p`, SDK senza interfaccia):
 * lì nessuno può rispondere alla domanda di handoff, quindi il guard avvisa e non blocca.
 * Nel dubbio (errore, engine più vecchio) risponde false: il guard resta attivo.
 */
async function isUnattended($: EngineInterface, live: Live): Promise<boolean> {
  if (live.isInteractive || live.hasDrawn) return false
  try {
    return (await $.session.surfaces()).length === 0
  } catch {
    return false
  }
}

/**
 * Tiene aggiornati i limiti della finestra: a ogni cambio di finestra (cambio modello)
 * rilegge dall'engine il punto di compattazione automatica. Non lancia mai: se la
 * lettura non riesce resta la sola finestra, e si riprova fino a MAX_LIMIT_READ_FAILURES.
 */
async function refreshLimits($: EngineInterface, live: Live, window: number | undefined): Promise<void> {
  if (window !== undefined && window > 0 && window !== live.limits.window) {
    live.limits = { window }
    live.needsLimits = true
    live.limitFailures = 0
    live.hasWarnedCap = false
  }
  if (!live.needsLimits || live.limitFailures >= MAX_LIMIT_READ_FAILURES) return
  try {
    // "summary": stima in locale, nessuna richiesta di rete.
    const { context } = await $.session.usage({ breakdown: 'summary' })
    const breakdown = context.breakdown
    if (breakdown === undefined) {
      live.limitFailures += 1
      return
    }
    const autoCompact = breakdown.isAutoCompactEnabled ? breakdown.autoCompactThreshold : undefined
    live.limits = {
      window: context.window > 0 ? context.window : live.limits.window,
      autoCompact: typeof autoCompact === 'number' && autoCompact > 0 ? autoCompact : undefined,
    }
    live.needsLimits = false
  } catch {
    live.limitFailures += 1
  }
}

/**
 * Registra una nuova misura del contesto: aggiorna limiti, fase e footer, e mostra
 * le notifiche (soglia abbassata; guard scattato).
 * @returns la fase dopo la misura
 */
async function applyMeasure(
  $: EngineInterface,
  live: Live,
  tokens: number | undefined,
  window: number | undefined,
): Promise<GuardPhase> {
  live.lastTokens = tokens
  await refreshLimits($, live, window)
  const limit = thresholdOf(live)
  const before = await readPhase($)
  // A guard spento la soglia non conta: niente avviso.
  if (before !== 'off' && limit.cappedBy !== 'none' && !live.hasWarnedCap) {
    live.hasWarnedCap = true
    const cause = limit.cappedBy === 'autoCompact' ? live.limits.autoCompact : live.limits.window
    $.ui.toast(cappedToast(live.configured, limit.tokens, limit.cappedBy, cause ?? limit.tokens))
  }

  const after = phaseAfterMeasure(before, isOverThreshold(tokens, limit.tokens))
  if (after !== before) await writePhase($, after)
  if (before === 'ok' && after === 'tripped' && tokens !== undefined && !(await isUnattended($, live))) {
    $.ui.toast(trippedToast(tokens, limit.tokens))
  }
  await setFooter($, after === 'off' ? null : statusText(tokens, limit.tokens, isBlocking(after)))
  return after
}

/** Chiede all'engine il contesto di adesso e lo registra. @returns la fase dopo la misura */
async function measureNow($: EngineInterface, live: Live): Promise<GuardPhase> {
  const { context } = await $.session.usage()
  return applyMeasure($, live, context.tokens, context.window)
}

/** Come measureNow, ma non lancia: se l'engine non risponde resta la fase che c'era. */
async function tryMeasureNow($: EngineInterface, live: Live): Promise<GuardPhase> {
  try {
    return await measureNow($, live)
  } catch {
    return readPhase($)
  }
}

export const register: Register = (on, options: PluginOptions) => {
  const live: Live = {
    configured: configuredThreshold(options.thresholdTokens),
    lastTokens: undefined,
    limits: {},
    needsLimits: true,
    limitFailures: 0,
    isInteractive: true,
    hasDrawn: false,
    hasWarnedCap: false,
    hasLoggedUnattended: false,
  }

  on('session.start', async ($, e, next) => {
    live.isInteractive = (e as { isInteractive?: boolean }).isInteractive !== false
    await $.command.register({
      name: COMMAND,
      description: 'Context guard: status | off [globale] | on [globale] | reset | soglia <token>',
    })
    const started = await next(e)
    // Prima misura: fa comparire il footer e, se serve, l'avviso "soglia abbassata" già all'avvio.
    await tryMeasureNow($, live)
    return started
  }).catch(($, e, next) => next(e))

  // Contesto sempre visibile nel footer del prompt (riga di modello, effort),
  // solo "ctx 125k/160k". Perché non la status line: lì l'app desktop mette
  // davanti il nome della mod. Perché un testo proprio: le `modes` disegnate
  // dall'engine l'app desktop non le mostra; un Text proprio sì. Convivenza con
  // terse-enforcer (stesso schema): ognuna aggiunge la sua etichetta a `modes`
  // e chiede a chi sta sotto; chi trova sotto solo l'engine disegna il testo con
  // tutte le etichette. Ordine indifferente.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    live.hasDrawn = true
    const text = await read($, footer) // letto durante il disegno → ridisegno a ogni cambio
    if (text === null) return next(e)
    const modes = [...e.props.modes, text]
    const drawn = await next({ ...e, props: { ...e.props, modes } })
    if (drawn.type !== 'engine') return drawn // un'altra mod sotto ha già disegnato tutto
    const { Text } = $.ui.resolve(e)
    return Text({ dimColor: true, children: modes.join(MODES_SEPARATOR) })
  }).catch(($, e, next) =>
    // Fail-open: se il disegno si rompe il footer resta quello dell'engine.
    next(e),
  )

  // Sensore 1: misura spinta dall'engine a fine turno.
  on('session.measure', async ($, e, next) => {
    await applyMeasure($, live, e.context.tokens, e.context.window)
    return next(e)
  }).catch(($, e, next) => next(e))

  // Sensore 2 + blocco: a ogni tool call rilegge il contesto, così il guard
  // scatta anche a metà di un turno lungo, non solo alla fine.
  on('tool.call', async ($, e, next) => {
    // I subagent hanno un contesto loro: non si bloccano.
    if (e.agentId !== undefined) return next(e)

    const current = await measureNow($, live)
    if (isToolAllowed(current, toFacts(e))) return next(e)

    const limit = thresholdOf(live)
    if (await isUnattended($, live)) {
      // Nessuno può rispondere alla domanda: un blocco fermerebbe il lavoro per sempre.
      if (!live.hasLoggedUnattended) {
        live.hasLoggedUnattended = true
        $.ui.log(unattendedNotice(live.lastTokens, limit.tokens))
      }
      return next(e)
    }

    await writePhase($, phaseAfterDeny(current))
    return { deny: current === 'handoff' ? denyDuringHandoff() : denyBeforeAsk(live.lastTokens, limit.tokens) }
  }).catch(($, e, next) =>
    // Fail-open: se il guard stesso si rompe non deve bloccare il lavoro.
    next(e),
  )

  // Messaggio in arrivo: se il guard è scattato e a scrivere è una persona,
  // allega le istruzioni per il modello.
  on('prompt.submit', async ($, e, next) => {
    if (e.command !== undefined) return next(e)

    // Rimisura prima di decidere: dopo /compact il contesto è sceso e la fase vecchia non vale più.
    const current = await tryMeasureNow($, live)
    if (!isBlocking(current)) return next(e)

    // Solo la risposta di una persona fa avanzare la fase: una notifica di un task o un
    // promemoria a tempo non sono un "sì" alla domanda di handoff.
    const submit = toSubmitFacts(e)
    const isAttended = submit.kind === 'sdk' ? !(await isUnattended($, live)) : true
    if (!isPersonSubmit(submit, isAttended)) return next(e)

    const outcome = phaseAfterPrompt(current)
    await writePhase($, outcome.phase)
    if (outcome.instruction === undefined) return next(e)

    const text =
      outcome.instruction === 'ask'
        ? askInstruction(live.lastTokens, thresholdOf(live).tokens)
        : handoffInstruction()
    return next({ ...e, context: [...(e.context ?? []), text] })
  }).catch(($, e, next) => next(e))

  // /clear: comincia una conversazione nuova, il guard riparte da "ok" (anche se era spento:
  // lo spegnimento vale per la conversazione, come la fase che resta nel transcript).
  // Lo spegnimento globale invece resta: vale per tutte le conversazioni.
  // Le altre chiusure non toccano la fase: deve restare scritta per quando si riprende.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      live.lastTokens = undefined
      await writePhase($, 'ok')
      await setForcedOn($, false)
      const isOff = (await readPhase($)) === 'off'
      await setFooter($, isOff ? null : statusText(undefined, thresholdOf(live).tokens, false))
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: COMMAND }, async ($, e) => {
    // "soglia 30000" → sub = "soglia", value = "30000"
    const [sub = '', value] = e.args.trim().toLowerCase().split(/\s+/)
    switch (sub) {
      case 'soglia':
      case 'threshold': {
        const parsed = parseThreshold(value)
        if (parsed === undefined) return { text: thresholdUsage(MIN_THRESHOLD) }
        // Scrive l'opzione userConfig nei settings: la mod si ricarica col nuovo valore.
        const failure = await trySaveOption($, THRESHOLD_CONFIG_KEY, parsed)
        if (failure !== undefined) return { text: thresholdNotSaved(parsed, PLUGIN_NAME, failure) }
        return { text: thresholdSaved(parsed) }
      }
      case '':
      case 'status': {
        // Rilegge anche il punto di compattazione: può essere cambiato dai settings.
        live.needsLimits = true
        live.limitFailures = 0
        const current = await tryMeasureNow($, live)
        const status = commandStatus(current, live.lastTokens, thresholdOf(live).tokens, live.configured)
        return { text: (await isOffEverywhere($)) ? `${status} · spento ovunque: sì` : status }
      }
      case 'off': {
        // "off" = questa conversazione; "off globale" = tutte, anche le prossime.
        const scope = parseScope(value)
        if (scope === undefined) return { text: COMMAND_USAGE }
        if (scope === 'global') await $.store.set(GLOBAL_OFF_KEY, true)
        else await writePhase($, 'off')
        await setForcedOn($, false)
        await setFooter($, null)
        return { text: scope === 'global' ? GUARD_OFF_GLOBAL : GUARD_OFF }
      }
      case 'on':
      case 'reset': {
        const scope = parseScope(value)
        if (scope === undefined) return { text: COMMAND_USAGE }
        if (scope === 'global') await $.store.delete(GLOBAL_OFF_KEY)
        // Ancora spento ovunque: "on" senza "globale" lo riaccende solo in questa conversazione.
        const isOnlyHere = await isOffEverywhere($)
        await setForcedOn($, isOnlyHere)
        await writePhase($, 'ok')
        live.needsLimits = true
        live.limitFailures = 0
        // Rimisura subito: se si è ancora sopra soglia il guard riscatta da solo.
        const current = await tryMeasureNow($, live)
        const status = commandStatus(current, live.lastTokens, thresholdOf(live).tokens, live.configured)
        return { text: isOnlyHere ? `${status}\n${GUARD_ON_ONLY_HERE}` : status }
      }
      default:
        return { text: COMMAND_USAGE }
    }
  }).catch(($, e, next) => ({
    text: `Context guard: comando non riuscito (${next.error.message ?? next.error.kind}). ${COMMAND_USAGE}`,
  }))
}
