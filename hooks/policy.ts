/**
 * policy.ts — logica pura del guard (niente I/O, niente $).
 *
 * Cosa fa: decide (1) quale soglia vale davvero per la finestra del modello in
 * uso, (2) in che fase passa il guard quando cambia il contesto o arriva un
 * messaggio, (3) se una chiamata a un tool è permessa nella fase corrente,
 * (4) se un messaggio viene da una persona.
 * Perché separata: così si testa e si modifica senza toccare il cablaggio
 * degli hook in register.ts.
 */
import type { GuardPhase } from '../types'

/** I dati di una tool call che servono alla policy, già estratti dall'evento. */
export type ToolCallFacts = {
  /** Nome del tool (es. "Write", "Bash", "mcp__ccd_session__start_session"). */
  tool: string
  /** `file_path` dell'input (Read, Write, Edit). */
  filePath?: string
  /** `path` dell'input (Grep, Glob): la cartella o il file in cui cercano. */
  path?: string
  /** `pattern` dell'input: per Glob è un percorso con jolly, per Grep un'espressione regolare. */
  pattern?: string
  /** Nome della skill, solo per il tool "Skill". */
  skill?: string
}

/** Esito di un messaggio dell'utente: nuova fase + istruzione da allegare per il modello. */
export type PromptOutcome = {
  phase: GuardPhase
  /** Quale istruzione allegare al prompt; undefined = nessuna. */
  instruction?: 'ask' | 'handoff'
}

/** I limiti della finestra di contesto letti dall'engine; un campo assente = non noto. */
export type ContextLimits = {
  /** Finestra del modello in uso, in token. */
  window?: number
  /** Token a cui parte la compattazione automatica; assente se è spenta o non si è potuta leggere. */
  autoCompact?: number
}

/** La soglia che vale davvero e perché è (eventualmente) più bassa di quella configurata. */
export type EffectiveThreshold = {
  tokens: number
  /** Cosa l'ha abbassata: la compattazione automatica, la finestra del modello, o niente. */
  cappedBy: 'none' | 'autoCompact' | 'window'
}

/**
 * Da dove arriva un messaggio (`e.origin` + `e.isMeta` di prompt.submit).
 * Tutto opzionale: un engine più vecchio non manda questi campi.
 */
export type SubmitFacts = {
  /** `e.origin.kind`: "composer", "bridge", "sdk", "task-notification"… */
  kind?: string
  /** true per un messaggio che la persona non vede come scritto da lei. */
  isMeta?: boolean
  /** Solo per kind "plugin": la mod l'ha inviato come parole dell'utente. */
  asUser?: boolean
}

// MODIFICABILE: percorsi che il modello può leggere/scrivere durante l'handoff: qualsiasi cartella
// "pmap" (quindi pmap/, .claude/pmap/, .opencode/pmap/) e il file HANDOFF.md.
// Confronto fatto su path normalizzato (slash in avanti, minuscolo, ".." già risolti).
const HANDOFF_PATH = /(^|\/)pmap(\/|$)|(^|\/)handoff\.md$/

// MODIFICABILE: cartelle delle skill di handoff, in sola lettura (le loro reference).
const HANDOFF_SKILL_PATH = /(^|\/)skills\/(unity-)?project-mapper(\/|$)/

// MODIFICABILE: tool sempre permessi, anche a guard scattato (servono per chiedere).
const ALWAYS_ALLOWED_TOOLS = new Set(['AskUserQuestion'])

// MODIFICABILE: tool che scrivono, permessi in handoff solo se `file_path` è in HANDOFF_PATH.
const HANDOFF_WRITE_TOOLS = new Set(['Write', 'Edit'])

// MODIFICABILE: tool che leggono, permessi in handoff su HANDOFF_PATH e su HANDOFF_SKILL_PATH.
const HANDOFF_READ_TOOLS = new Set(['Read', 'Grep', 'Glob'])

// MODIFICABILE: tool permessi in handoff senza vincoli di percorso
// (ToolSearch serve a caricare start_session, che nell'app desktop è "deferred").
const HANDOFF_FREE_TOOLS = new Set(['ToolSearch', 'mcp__ccd_session__start_session'])

// MODIFICABILE: skill invocabili in handoff: le due che sanno scrivere il passaggio di consegne
// su pmap (progetti generici e progetti Unity). Stesso elenco citato in messages.ts.
const HANDOFF_SKILLS = new Set(['project-mapper', 'unity-project-mapper'])

// MODIFICABILE: origini di un messaggio che NON sono una persona (notifiche, timer, altre sessioni).
// Elenco di esclusione e non di inclusione: un'origine che l'engine aggiungerà domani viene
// trattata come persona, così la risposta alla domanda di handoff non resta mai ignorata.
const MACHINE_ORIGINS = new Set([
  'task-notification',
  'scheduled-trigger',
  'peer',
  'peer-send-message',
  'projects-relay',
  'coordinator',
  'observer',
  'observer-activity',
  'auto-continuation',
])

// MODIFICABILE: soglia minima accettata, da /context-guard soglia e dai settings (evita blocchi a ogni turno).
export const MIN_THRESHOLD = 10_000

// MODIFICABILE: soglia usata se l'opzione manca o non è un numero (uguale al default di plugin.json).
export const DEFAULT_THRESHOLD = 180_000

// MODIFICABILE: spazio tenuto libero sotto la compattazione automatica. Deve bastare per l'ultimo
// risultato di un tool più la scrittura dell'handoff, altrimenti la compattazione parte a metà consegna.
export const AUTO_COMPACT_MARGIN = 20_000

// MODIFICABILE: spazio tenuto libero sotto la finestra del modello quando la compattazione
// automatica è spenta o non si è potuta leggere.
export const WINDOW_MARGIN = 20_000

/**
 * Interpreta il valore di "/context-guard soglia <valore>".
 * Accetta "30000", "30k", "30_000". @returns i token, o undefined se non valido o sotto MIN_THRESHOLD.
 */
export function parseThreshold(raw: string | undefined): number | undefined {
  const match = raw?.replace(/[_.]/g, '').match(/^(\d+)(k?)$/)
  if (!match) return undefined
  const tokens = Number(match[1]) * (match[2] === 'k' ? 1000 : 1)
  return tokens >= MIN_THRESHOLD ? tokens : undefined
}

/**
 * Interpreta la parola dopo "/context-guard off" e "/context-guard on".
 * @returns 'conversation' se manca, 'global' per "globale" o "global", undefined se non riconosciuta.
 */
export function parseScope(raw: string | undefined): 'conversation' | 'global' | undefined {
  if (raw === undefined || raw === '') return 'conversation'
  return raw === 'globale' || raw === 'global' ? 'global' : undefined
}

/**
 * Soglia configurata, resa sicura: i settings si possono scrivere anche a mano.
 * @returns il valore se è un numero ≥ MIN_THRESHOLD; MIN_THRESHOLD se è un numero più basso;
 *          DEFAULT_THRESHOLD se manca o non è un numero finito positivo.
 */
export function configuredThreshold(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return DEFAULT_THRESHOLD
  return Math.max(MIN_THRESHOLD, Math.round(value))
}

/**
 * Soglia che vale davvero: quella configurata, abbassata se starebbe sopra il punto in cui
 * l'engine compatta da solo (lì il guard non scatterebbe mai) o troppo vicino alla fine della finestra.
 * Esempio: configurata 180k, compattazione a 167k → 147k. Finestra da 1M, compattazione a 400k → 180k.
 */
export function effectiveThreshold(configured: number, limits: ContextLimits): EffectiveThreshold {
  const ceiling =
    limits.autoCompact !== undefined
      ? { tokens: limits.autoCompact - AUTO_COMPACT_MARGIN, cappedBy: 'autoCompact' as const }
      : limits.window !== undefined
        ? { tokens: limits.window - WINDOW_MARGIN, cappedBy: 'window' as const }
        : undefined
  // Finestra minuscola (tetto ≤ 0): nessun tetto sensato, resta la soglia configurata.
  if (ceiling === undefined || ceiling.tokens <= 0 || configured <= ceiling.tokens) {
    return { tokens: configured, cappedBy: 'none' }
  }
  return ceiling
}

/** true se i token di contesto hanno raggiunto la soglia. Token assenti = non ancora misurati. */
export function isOverThreshold(tokens: number | undefined, threshold: number): boolean {
  return tokens !== undefined && tokens >= threshold
}

/** Rende una fase valida da un valore letto dallo stato (che torna anche da una conversazione ripresa). */
export function asPhase(value: unknown): GuardPhase {
  return value === 'tripped' || value === 'asked' || value === 'handoff' || value === 'off' ? value : 'ok'
}

/**
 * Nuova fase dopo una misura del contesto.
 * - sotto soglia o non misurato (es. dopo /compact o /clear): torna a "ok", salvo guard spento;
 * - sopra soglia: da "ok" scatta "tripped"; le altre fasi restano come sono.
 */
export function phaseAfterMeasure(phase: GuardPhase, isOver: boolean): GuardPhase {
  if (phase === 'off') return 'off'
  if (!isOver) return 'ok'
  return phase === 'ok' ? 'tripped' : phase
}

/** Nuova fase dopo un tool rifiutato: il rifiuto stesso dice al modello di chiedere. */
export function phaseAfterDeny(phase: GuardPhase): GuardPhase {
  return phase === 'tripped' ? 'asked' : phase
}

/**
 * Nuova fase e istruzione quando una persona invia un messaggio (non uno slash command).
 * - tripped: Claude non ha ancora chiesto → gli si dice di chiedere, senza fare il task.
 * - asked/handoff: il messaggio è la risposta → istruzioni di handoff.
 */
export function phaseAfterPrompt(phase: GuardPhase): PromptOutcome {
  switch (phase) {
    case 'tripped':
      return { phase: 'asked', instruction: 'ask' }
    case 'asked':
    case 'handoff':
      return { phase: 'handoff', instruction: 'handoff' }
    default:
      return { phase }
  }
}

/**
 * true se il messaggio viene da una persona che può rispondere alla domanda di handoff.
 * Non lo sono: i messaggi che la persona non vede (isMeta), notifiche, timer, altre sessioni,
 * le altre mod (salvo invio "come utente"), e il turno di un host senza nessuno davanti
 * (`claude -p`, SDK: kind "sdk" con `isAttended` false).
 * @param isAttended true se la sessione ha qualcuno davanti (terminale o app collegata)
 */
export function isPersonSubmit(submit: SubmitFacts, isAttended: boolean): boolean {
  if (submit.isMeta === true) return false
  if (submit.kind === undefined) return true
  if (MACHINE_ORIGINS.has(submit.kind)) return false
  if (submit.kind === 'plugin') return submit.asUser === true
  if (submit.kind === 'sdk') return isAttended
  return true
}

/**
 * Normalizza un percorso Windows/POSIX per il confronto: slash in avanti, minuscolo,
 * "." tolti e ".." risolti ("pmap/../src/a.ts" → "src/a.ts"), così un ".." non fa
 * passare per "dentro pmap" un file che sta fuori.
 */
export function normalizePath(path: string): string {
  const parts: string[] = []
  for (const part of path.replace(/\\/g, '/').toLowerCase().split('/')) {
    if (part === '' || part === '.') continue
    const last = parts[parts.length - 1]
    if (part === '..' && last !== undefined && last !== '..') parts.pop()
    else parts.push(part)
  }
  return parts.join('/')
}

/** Nome della skill senza prefisso: "mapper:project-mapper" e "/project-mapper" → "project-mapper". */
function skillBaseName(skill: string): string {
  const name = skill.trim().replace(/^\//, '')
  return name.slice(name.lastIndexOf(':') + 1).toLowerCase()
}

/**
 * Percorso su cui giudicare una tool call su file, o undefined se non ne dichiara uno.
 * Grep si giudica solo su `path`: il suo `pattern` è un'espressione regolare, non un percorso
 * (senza `path` cerca in tutto il progetto). Glob senza `path` si giudica sul `pattern`,
 * che è un percorso con jolly; con `path`, il `pattern` non deve risalire con "..".
 */
function fileTarget(call: ToolCallFacts): string | undefined {
  if (call.tool === 'Grep') return call.path
  if (call.tool === 'Glob') {
    if (call.path === undefined) return call.pattern
    return call.pattern !== undefined && /(^|[\\/])\.\.([\\/]|$)/.test(call.pattern) ? undefined : call.path
  }
  return call.filePath
}

/** true se la tool call è permessa nella fase data. */
export function isToolAllowed(phase: GuardPhase, call: ToolCallFacts): boolean {
  if (phase === 'ok' || phase === 'off') return true
  if (ALWAYS_ALLOWED_TOOLS.has(call.tool)) return true
  if (phase !== 'handoff') return false

  if (HANDOFF_FREE_TOOLS.has(call.tool)) return true
  if (call.tool === 'Skill') return call.skill !== undefined && HANDOFF_SKILLS.has(skillBaseName(call.skill))

  const isWrite = HANDOFF_WRITE_TOOLS.has(call.tool)
  if (!isWrite && !HANDOFF_READ_TOOLS.has(call.tool)) return false
  const target = fileTarget(call)
  if (target === undefined) return false
  const path = normalizePath(target)
  return HANDOFF_PATH.test(path) || (!isWrite && HANDOFF_SKILL_PATH.test(path))
}
