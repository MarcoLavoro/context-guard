/**
 * Contratto di stato della mod context-guard.
 *
 * GuardPhase = macchina a stati del guard:
 *  - ok       contesto sotto soglia, tutto permesso
 *  - tripped  soglia superata, Claude non ha ancora chiesto l'handoff
 *  - asked    Claude ha chiesto all'utente; si aspetta la sua risposta
 *  - handoff  l'utente ha risposto: permesse solo le operazioni di consegna (pmap, nuova sessione)
 *  - off      guard spento dall'utente (/context-guard off, oppure off globale)
 *
 * La fase è scritta con `lasts: 'transcript'`: resta con la conversazione (ripresa, fork,
 * compattazione) e riparte da "ok" in una conversazione nuova. Il transcript è un file
 * modificabile: chi legge la fase la passa per `asPhase` (policy.ts) prima di fidarsi.
 */
export type GuardPhase = 'ok' | 'tripped' | 'asked' | 'handoff' | 'off'

declare module 'claude-code' {
  interface PluginState {
    // footer: scritta "ctx 95k/160k" del footer del prompt; null = nessuna scritta.
    // isForcedOn: true = riacceso in questa conversazione mentre è spento ovunque.
    'context-guard': { phase: GuardPhase; footer: string | null; isForcedOn: boolean }
  }
}
