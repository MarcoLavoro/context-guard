/**
 * messages.ts — tutti i testi della mod (per il modello e per l'utente).
 *
 * Tenuti qui, separati dalla logica, così si cambiano le parole senza
 * rischiare di rompere il comportamento.
 */

/** 182345 → "182k". */
export function formatK(tokens: number): string {
  return `${Math.round(tokens / 1000)}k`
}

// MODIFICABILE: scritta nel footer del prompt.
export function statusText(tokens: number | undefined, threshold: number, isActive: boolean): string {
  const used = tokens === undefined ? '?' : formatK(tokens)
  return isActive ? `ctx ${used}/${formatK(threshold)} ⛔ handoff` : `ctx ${used}/${formatK(threshold)}`
}

// MODIFICABILE: notifica a comparsa quando scatta la soglia.
export function trippedToast(tokens: number, threshold: number): string {
  return `Context guard: contesto a ${formatK(tokens)} (soglia ${formatK(threshold)}). Claude si ferma e chiede l'handoff.`
}

/** Perché la soglia in uso è più bassa di quella configurata, in parole. */
function capReason(cappedBy: 'autoCompact' | 'window', limit: number): string {
  return cappedBy === 'autoCompact'
    ? `la compattazione automatica parte a ${formatK(limit)}`
    : `la finestra del modello è di ${formatK(limit)}`
}

// MODIFICABILE: avviso (una volta per sessione) quando la soglia configurata non potrebbe mai scattare.
export function cappedToast(
  configured: number,
  effective: number,
  cappedBy: 'autoCompact' | 'window',
  limit: number,
): string {
  return `Context guard: la soglia configurata (${formatK(configured)}) non scatterebbe mai, perché ${capReason(cappedBy, limit)}. Uso ${formatK(effective)}.`
}

// MODIFICABILE: riga scritta una volta nel transcript quando la soglia è superata in una sessione senza nessuno davanti.
export function unattendedNotice(tokens: number | undefined, threshold: number): string {
  const at = tokens === undefined ? '' : ` (${formatK(tokens)})`
  return `Context guard: contesto oltre la soglia di ${formatK(threshold)}${at}, ma la sessione non è interattiva: nessun tool bloccato, solo questo avviso.`
}

// MODIFICABILE: domanda che il modello deve fare all'utente.
function askLine(tokens: number | undefined): string {
  const at = tokens === undefined ? '' : ` a ${formatK(tokens)}`
  return `"Contesto${at}. Posso segnare lo stato su pmap e aprire una nuova sessione per continuare?"`
}

/** Testo del rifiuto di un tool quando il guard è scattato e Claude non ha ancora chiesto. */
export function denyBeforeAsk(tokens: number | undefined, threshold: number): string {
  return [
    `CONTEXT GUARD: contesto oltre la soglia di ${formatK(threshold)} token. Tool bloccati.`,
    'STOP: non proseguire il task, non tentare altri tool.',
    `Chiedi all'utente: ${askLine(tokens)} e termina il turno.`,
  ].join('\n')
}

/** Testo del rifiuto di un tool durante l'handoff (tool fuori dalla lista permessa). */
export function denyDuringHandoff(): string {
  return [
    'CONTEXT GUARD (handoff): permessi solo Write/Edit dentro una cartella pmap (pmap/, .claude/pmap/) o su HANDOFF.md;',
    'Read/Grep/Glob lì e nelle cartelle delle skill project-mapper/unity-project-mapper (Grep e Glob con `path` esplicito, senza "..");',
    'la skill project-mapper (unity-project-mapper nei progetti Unity), AskUserQuestion, ToolSearch e mcp__ccd_session__start_session.',
    "Se l'utente ha detto di NON fare l'handoff, digli di eseguire /context-guard off per continuare qui.",
  ].join('\n')
}

/** Istruzione allegata al prompt se la soglia è scattata a fine turno e Claude non ha chiesto. */
export function askInstruction(tokens: number | undefined, threshold: number): string {
  return [
    `CONTEXT GUARD: il contesto ha superato ${formatK(threshold)} token.`,
    'NON eseguire la richiesta qui sopra. I tool sono bloccati.',
    `Rispondi solo chiedendo all'utente: ${askLine(tokens)}`,
    'Ricorda la sua richiesta: verrà segnata nel passaggio di consegne.',
  ].join('\n')
}

// MODIFICABILE: procedura di handoff che il modello esegue dopo il sì dell'utente.
export function handoffInstruction(): string {
  return [
    "CONTEXT GUARD: hai chiesto all'utente se fare il passaggio di consegne; il messaggio qui sopra dovrebbe essere la sua risposta.",
    'Se è un SÌ:',
    '1. Se il progetto ha una mappa pmap (pmap/INDEX.md, oppure .claude/pmap/INDEX.md): aggiornala con la skill project-mapper',
    '   (unity-project-mapper se il progetto è Unity) — STATUS (task corrente, fatto, da fare, file toccati,',
    '   eventuale richiesta utente in sospeso), il "DA QUI" in INDEX, una riga in CHANGELOG.',
    '   Se la mappa non esiste: scrivi HANDOFF.md nella root del progetto con le stesse informazioni.',
    '2. Nuova sessione: se tra i tuoi tool c\'è mcp__ccd_session__start_session (solo app desktop; caricalo con ToolSearch se è deferred),',
    '   avvia una sessione "fresh" con brief: "Leggi INDEX.md della mappa pmap (o HANDOFF.md) e continua il task".',
    "   Altrimenti di' all'utente di eseguire /clear e poi scrivere: leggi la mappa pmap (o HANDOFF.md) e continua.",
    'Se è un NO: non fare altro; digli che per continuare qui deve eseguire /context-guard off.',
    "Se non è una risposta a quella domanda (parla d'altro, o non viene dall'utente): non eseguire niente e ripeti la domanda.",
  ].join('\n')
}

/** Risposta del comando /context-guard senza argomenti o con "status". */
export function commandStatus(
  phase: string,
  tokens: number | undefined,
  threshold: number,
  configured: number = threshold,
): string {
  const used = tokens === undefined ? 'non ancora misurato' : `${formatK(tokens)} token`
  const limit =
    configured === threshold ? formatK(threshold) : `${formatK(threshold)} (configurata ${formatK(configured)})`
  return `Context guard — fase: ${phase} · contesto: ${used} · soglia: ${limit}`
}

export const COMMAND_USAGE = 'Uso: /context-guard [status | off [globale] | on [globale] | reset | soglia <token>]'

export const GUARD_OFF =
  'Context guard spento per questa conversazione (resta spento anche se la riprendi; /clear lo riaccende). /context-guard on per riattivarlo, /context-guard off globale per spegnerlo in tutte le chat.'

export const GUARD_OFF_GLOBAL =
  'Context guard spento ovunque: tutte le nuove chat e quelle già aperte. /context-guard on globale per riattivarlo, /context-guard on per riattivarlo solo in una chat.'

export const GUARD_ON_ONLY_HERE =
  'Riacceso solo in questa conversazione: altrove resta spento. /context-guard on globale per riattivarlo ovunque.'

export function thresholdUsage(min: number): string {
  return `Uso: /context-guard soglia <token> — es. 30000 o 30k (minimo ${formatK(min)}).`
}

export function thresholdSaved(tokens: number): string {
  return `Soglia impostata a ${formatK(tokens)} e salvata nei settings: vale anche per le prossime sessioni.`
}

/**
 * Soglia non salvabile dalla mod: comando da terminale per salvarla a mano.
 * Perché: da Claude Code 2.1.3xx $.config.set non trova più le opzioni dei plugin
 * ("no /config row with key ...") → il comando restava senza risposta.
 * `claude plugin configure --values-stdin` vuole un oggetto JSON di sole stringhe.
 * @param pluginName nome della mod; se è installata da più marketplace serve l'id completo
 * @param reason motivo restituito/lanciato dall'engine
 */
export function thresholdNotSaved(tokens: number, pluginName: string, reason: string): string {
  return [
    `Soglia ${formatK(tokens)} NON salvata dalla mod (${reason}).`,
    'Salvala dal terminale (PowerShell, bash o zsh), poi apri una nuova sessione o esegui /reload-plugins:',
    `echo '{"thresholdTokens":"${tokens}"}' | claude plugin configure ${pluginName} --values-stdin`,
    `Se il comando non trova la mod, usa il suo id completo (${pluginName}@<marketplace>), come lo mostra "claude plugin list".`,
  ].join('\n')
}
