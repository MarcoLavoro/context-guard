/**
 * Test della mod context-guard: soglia (anche rispetto alla finestra del modello),
 * blocco, handoff, origine dei messaggi, sessioni non interattive, comandi.
 * Gli hook registrati con `on` qui stanno "sotto" la mod e fanno da engine.
 */
import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import {
  DEFAULT_THRESHOLD,
  MIN_THRESHOLD,
  configuredThreshold,
  effectiveThreshold,
  normalizePath,
} from '../hooks/policy'

const THRESHOLD = 180_000

/** Un messaggio scritto dalla persona al prompt. */
const TYPED = { origin: { kind: 'composer' }, wait: false } as const
/** Un comando lanciato dalla persona al prompt. */
const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as const
const START = { cwd: '/', surface: 'desktop', isInteractive: true } as const

type FakeOptions = {
  /** Token di contesto correnti; undefined = non ancora misurati (sessione nuova o appena compattata). */
  tokens: () => number | undefined
  /** Finestra del modello. Default 200k. */
  window?: number
  /** Punto di compattazione automatica; 'off' = spenta; assente = l'engine non dà il dettaglio. */
  autoCompact?: number | 'off'
  /** true = $.session.usage lancia. */
  isUsageBroken?: () => boolean
}

/**
 * Installa un engine finto che riporta `tokens()` come contesto corrente.
 * @returns ciò che la mod ha mandato a $.ui.status, $.ui.toast e $.ui.log
 */
function fakeEngine(on: On, options: FakeOptions | (() => number | undefined)) {
  const fake: FakeOptions = typeof options === 'function' ? { tokens: options } : options
  const window = fake.window ?? 200_000
  const statuses: unknown[] = []
  const toasts: string[] = []
  const logs: string[] = []
  on('session.usage', (_, e) => {
    if (fake.isUsageBroken?.() === true) throw new Error('usage non disponibile')
    const wantsBreakdown = (e as { breakdown?: string } | undefined)?.breakdown !== undefined
    const breakdown =
      wantsBreakdown && fake.autoCompact !== undefined
        ? {
            isAutoCompactEnabled: fake.autoCompact !== 'off',
            ...(fake.autoCompact === 'off' ? {} : { autoCompactThreshold: fake.autoCompact }),
          }
        : undefined
    return {
      value: { startedAt: 0, context: { tokens: fake.tokens(), window, breakdown }, rateLimits: [] },
    } as never
  })
  on('ui.toast', (_, e) => {
    toasts.push(String((e as { text?: unknown }).text))
    return { value: undefined }
  })
  on('ui.log', (_, e) => {
    logs.push(String((e as { text?: unknown }).text))
    return { value: undefined }
  })
  on('ui.status', (_, e) => {
    statuses.push(e.text)
    return { value: undefined }
  })
  on('command.register', () => ({ value: { command: 'context-guard' } }))
  on('tool.call', () => ({ result: {} }))
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  return { statuses, toasts, logs }
}

/** Fa scattare il guard e porta la sessione in handoff con un "sì" della persona. */
async function reachHandoff($: Engine) {
  await $.tool.call({ tool: 'Bash', command: 'ls' }) // scatta + chiede
  return $.prompt.submit({ text: 'sì, procedi', ...TYPED })
}

/** Chiede il footer (SessionMode) alla mod; risponde ciò che disegna, come JSON. */
async function drawFooter($: Engine) {
  return JSON.stringify(
    await $.ui.render({ surface: 'desktop', component: 'SessionMode', requestId: 'footer', props: { modes: [] } } as never),
  )
}

// ---------------------------------------------------------------- soglia e blocco

test('sotto soglia i tool passano', async ($, on) => {
  fakeEngine(on, () => 50_000)
  const ran = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(ran.deny).toBeUndefined()
})

test('sopra soglia i tool sono bloccati, AskUserQuestion no', async ($, on) => {
  fakeEngine(on, () => THRESHOLD + 2_000)
  const bash = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(bash.deny).toContain('CONTEXT GUARD')

  const ask = await $.tool.call({
    tool: 'AskUserQuestion',
    questions: [{ question: 'ok?', header: 'h', multiSelect: false, options: [] }],
  } as never)
  expect(ask.deny).toBeUndefined()
})

test('i subagent non sono mai bloccati (hanno un contesto loro)', async ($, on) => {
  fakeEngine(on, () => THRESHOLD + 2_000)
  const main = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(main.deny).toContain('CONTEXT GUARD')

  const sub = await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'a1' })
  expect(sub.deny).toBeUndefined()
})

test('fail-open: se la misura del contesto lancia, il tool passa', async ($, on) => {
  fakeEngine(on, { tokens: () => THRESHOLD + 2_000, isUsageBroken: () => true })
  const ran = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(ran.deny).toBeUndefined()
})

test('session.measure a fine turno fa scattare il guard: il messaggio dopo chiede, non esegue', async ($, on) => {
  const { toasts } = fakeEngine(on, () => THRESHOLD + 5_000)
  await $.session.measure({
    context: { tokens: THRESHOLD + 5_000, window: 200_000 },
    rateLimits: [],
    changed: ['context'],
  } as never)
  expect(toasts.join('\n')).toContain('contesto a 185k')

  const sent = await $.prompt.submit({ text: 'continua col refactor', ...TYPED })
  expect(sent.context?.join('\n')).toContain('NON eseguire la richiesta')
})

// ---------------------------------------------------------------- soglia e finestra del modello

test('finestra 200k con compattazione a 167k: la soglia 180k scende a 147k e la mod lo dice', async ($, on) => {
  const { toasts } = fakeEngine(on, { tokens: () => 150_000, autoCompact: 167_000 })
  on('ui.render', () => ({ type: 'engine', ref: 0 }) as never)
  const bash = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(bash.deny).toContain('147k')
  expect(toasts.join('\n')).toContain('non scatterebbe mai')

  expect(await drawFooter($)).toContain('ctx 150k/147k')

  await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(toasts.filter(text => text.includes('non scatterebbe mai')).length).toBe(1)
})

test('finestra 1M con compattazione a 400k: resta la soglia configurata', async ($, on) => {
  const { toasts } = fakeEngine(on, { tokens: () => 150_000, window: 1_000_000, autoCompact: 400_000 })
  const under = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(under.deny).toBeUndefined()
  expect(toasts).toEqual([])
})

test('compattazione automatica spenta: il tetto è la finestra meno il margine', async ($, on) => {
  fakeEngine(on, { tokens: () => 150_000, window: 160_000, autoCompact: 'off' })
  const bash = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(bash.deny).toContain('140k')
})

// Il minimo vale anche per un valore scritto a mano nei settings: `min` in plugin.json lo fa
// rifiutare dall'engine (la mod non si carica e l'engine dice perché); se un engine non
// conoscesse `min`, la mod lo alza comunque da sola.
test('policy: soglia configurata sotto il minimo o non valida', () => {
  expect(configuredThreshold(500)).toBe(MIN_THRESHOLD)
  expect(configuredThreshold(150_000)).toBe(150_000)
  expect(configuredThreshold(undefined)).toBe(DEFAULT_THRESHOLD)
  expect(configuredThreshold(Number.NaN)).toBe(DEFAULT_THRESHOLD)
})

test('policy: soglia in uso rispetto ai limiti della finestra', () => {
  expect(effectiveThreshold(180_000, {})).toEqual({ tokens: 180_000, cappedBy: 'none' })
  expect(effectiveThreshold(180_000, { window: 200_000 })).toEqual({ tokens: 180_000, cappedBy: 'none' })
  expect(effectiveThreshold(180_000, { window: 200_000, autoCompact: 167_000 })).toEqual({
    tokens: 147_000,
    cappedBy: 'autoCompact',
  })
  expect(effectiveThreshold(180_000, { window: 160_000 })).toEqual({ tokens: 140_000, cappedBy: 'window' })
  expect(effectiveThreshold(180_000, { window: 1_000_000, autoCompact: 400_000 }).tokens).toBe(180_000)
})

test('policy: i percorsi si confrontano dopo aver risolto ".."', () => {
  expect(normalizePath('C:\\Progetto\\pmap\\..\\src\\a.ts')).toBe('c:/progetto/src/a.ts')
  expect(normalizePath('./pmap//STATUS.md')).toBe('pmap/STATUS.md'.toLowerCase())
  expect(normalizePath('../pmap/x')).toBe('../pmap/x')
})

// ---------------------------------------------------------------- handoff

test("dopo la risposta dell'utente: solo pmap scrivibile, istruzioni handoff allegate", async ($, on) => {
  fakeEngine(on, () => THRESHOLD + 2_000)
  const sent = await reachHandoff($)
  expect(sent.context?.join('\n')).toContain('passaggio di consegne')
  expect(sent.context?.join('\n')).toContain('.claude/pmap/INDEX.md')

  const pmap = await $.tool.call({ tool: 'Write', file_path: 'C:\\progetto\\pmap\\STATUS.md', content: 'x' })
  expect(pmap.deny).toBeUndefined()

  const nested = await $.tool.call({ tool: 'Write', file_path: '/home/me/app/.claude/pmap/STATUS.md', content: 'x' })
  expect(nested.deny).toBeUndefined()

  const handoff = await $.tool.call({ tool: 'Write', file_path: 'C:\\progetto\\HANDOFF.md', content: 'x' })
  expect(handoff.deny).toBeUndefined()

  const other = await $.tool.call({ tool: 'Write', file_path: 'C:\\progetto\\src\\a.ts', content: 'x' })
  expect(other.deny).toContain('handoff')
})

test('in handoff un ".." non fa uscire da pmap', async ($, on) => {
  fakeEngine(on, () => THRESHOLD + 2_000)
  await reachHandoff($)

  const escaped = await $.tool.call({ tool: 'Write', file_path: 'C:\\progetto\\pmap\\..\\src\\a.ts', content: 'x' })
  expect(escaped.deny).toContain('handoff')

  const read = await $.tool.call({ tool: 'Read', file_path: 'pmap/../.env' })
  expect(read.deny).toContain('handoff')
})

test('in handoff Grep si giudica solo su `path`, Glob non risale con ".."', async ($, on) => {
  fakeEngine(on, () => THRESHOLD + 2_000)
  await reachHandoff($)

  const wide = await $.tool.call({ tool: 'Grep', pattern: 'pmap/' } as never)
  expect(wide.deny).toContain('handoff')

  const scoped = await $.tool.call({ tool: 'Grep', pattern: 'TODO', path: 'pmap' } as never)
  expect(scoped.deny).toBeUndefined()

  const glob = await $.tool.call({ tool: 'Glob', pattern: 'pmap/**/*.md' } as never)
  expect(glob.deny).toBeUndefined()

  const climbing = await $.tool.call({ tool: 'Glob', pattern: '../src/**', path: 'pmap' } as never)
  expect(climbing.deny).toContain('handoff')
})

test('in handoff le reference delle skill mapper si leggono ma non si scrivono', async ($, on) => {
  fakeEngine(on, () => THRESHOLD + 2_000)
  await reachHandoff($)

  const reference = 'C:\\Users\\me\\.claude\\skills\\project-mapper\\references\\grow.md'
  const read = await $.tool.call({ tool: 'Read', file_path: reference })
  expect(read.deny).toBeUndefined()

  const write = await $.tool.call({ tool: 'Write', file_path: reference, content: 'x' })
  expect(write.deny).toContain('handoff')
})

test('in handoff: le due skill mapper passano (anche con prefisso), le altre skill no', async ($, on) => {
  fakeEngine(on, () => THRESHOLD + 2_000)
  await reachHandoff($)

  const generic = await $.tool.call({ tool: 'Skill', skill: 'project-mapper' } as never)
  expect(generic.deny).toBeUndefined()

  const unity = await $.tool.call({ tool: 'Skill', skill: 'unity-project-mapper' } as never)
  expect(unity.deny).toBeUndefined()

  const prefixed = await $.tool.call({ tool: 'Skill', skill: 'my-skills:project-mapper' } as never)
  expect(prefixed.deny).toBeUndefined()

  const other = await $.tool.call({ tool: 'Skill', skill: 'cleanup-discipline' } as never)
  expect(other.deny).toContain('handoff')

  const lookalike = await $.tool.call({ tool: 'Skill', skill: 'project-mapper-setup' } as never)
  expect(lookalike.deny).toContain('handoff')
})

// ---------------------------------------------------------------- chi sta scrivendo

test('un messaggio che non viene da una persona non vale come risposta alla domanda', async ($, on) => {
  fakeEngine(on, () => THRESHOLD + 2_000)
  await $.tool.call({ tool: 'Bash', command: 'ls' }) // scatta + chiede

  const notified = await $.prompt.submit({ text: 'task finito', origin: { kind: 'task-notification' }, wait: false })
  expect(notified.context).toBeUndefined()

  const meta = await $.prompt.submit({ text: 'promemoria', isMeta: true, ...TYPED })
  expect(meta.context).toBeUndefined()

  // ancora in attesa della risposta: i file di pmap non sono scrivibili
  const early = await $.tool.call({ tool: 'Write', file_path: 'pmap/STATUS.md', content: 'x' })
  expect(early.deny).toContain('CONTEXT GUARD')

  const answered = await $.prompt.submit({ text: 'sì', ...TYPED })
  expect(answered.context?.join('\n')).toContain('passaggio di consegne')
})

test('sessione non interattiva (claude -p): avvisa una volta, non blocca mai', async ($, on) => {
  const { logs, toasts } = fakeEngine(on, () => THRESHOLD + 2_000)
  on('session.surfaces', () => ({ value: [] }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })

  const first = await $.tool.call({ tool: 'Bash', command: 'ls' })
  const second = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(first.deny).toBeUndefined()
  expect(second.deny).toBeUndefined()
  expect(logs.length).toBe(1)
  expect(logs[0]).toContain('non è interattiva')
  expect(toasts).toEqual([])

  const sent = await $.prompt.submit({ text: 'vai avanti', origin: { kind: 'sdk' }, wait: false })
  expect(sent.context).toBeUndefined()
})

test('host SDK con una superficie collegata (app): il guard blocca come in terminale', async ($, on) => {
  fakeEngine(on, () => THRESHOLD + 2_000)
  on('session.surfaces', () => ({ value: ['desktop'] }) as never)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })

  const bash = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(bash.deny).toContain('CONTEXT GUARD')

  const sent = await $.prompt.submit({ text: 'sì', origin: { kind: 'sdk' }, wait: false })
  expect(sent.context?.join('\n')).toContain('passaggio di consegne')
})

// ---------------------------------------------------------------- compattazione, /clear, comandi

test('dopo una compattazione il contesto scende: fase di nuovo ok, nessuna istruzione allegata', async ($, on) => {
  let tokens: number | undefined = THRESHOLD + 2_000
  fakeEngine(on, () => tokens)
  await $.tool.call({ tool: 'Bash', command: 'ls' }) // scatta + chiede

  tokens = undefined // appena compattato: nessuna misura fino alla prossima risposta
  const sent = await $.prompt.submit({ text: 'continua', ...TYPED })
  expect(sent.context).toBeUndefined()

  tokens = 40_000
  const bash = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(bash.deny).toBeUndefined()
})

test('/clear riporta il guard a ok', async ($, on) => {
  let tokens: number | undefined = THRESHOLD + 2_000
  fakeEngine(on, () => tokens)
  await reachHandoff($)

  tokens = undefined
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: undefined } as never)
  const sent = await $.prompt.submit({ text: 'nuovo task', ...TYPED })
  expect(sent.context).toBeUndefined()

  tokens = 20_000
  const write = await $.tool.call({ tool: 'Write', file_path: 'src/a.ts', content: 'x' })
  expect(write.deny).toBeUndefined()
})

test('/context-guard off sblocca tutto; on lo riattiva', async ($, on) => {
  fakeEngine(on, () => THRESHOLD + 2_000)
  await $.session.start(START)
  const out = await $.command.run({ command: 'context-guard', args: 'off', ...RUN })
  expect(out.text).toContain('spento')

  const bash = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(bash.deny).toBeUndefined()

  // una chiusura che non è /clear (es. uscita) non riaccende il guard: la fase resta nel transcript
  await $.session.end({ reason: 'other', sessionId: 's1', resume: undefined } as never)
  const still = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(still.deny).toBeUndefined()

  const again = await $.command.run({ command: 'context-guard', args: 'on', ...RUN })
  expect(again.text).toContain('fase: tripped')
  const blocked = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(blocked.deny).toContain('CONTEXT GUARD')
})

test('/clear riaccende un guard spento: lo spegnimento vale per la conversazione', async ($, on) => {
  fakeEngine(on, () => THRESHOLD + 2_000)
  await $.session.start(START)
  await $.command.run({ command: 'context-guard', args: 'off', ...RUN })
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: undefined } as never)

  const bash = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(bash.deny).toContain('CONTEXT GUARD')
})

/** Lancia "/context-guard <args>" come la persona al prompt. */
function runGuard($: Engine, args: string) {
  return $.command.run({ command: 'context-guard', args, ...RUN })
}

/** Store finto in memoria: `values` è ciò che altre sessioni troverebbero su disco. */
function fakeStore(on: On, values: Map<string, unknown>) {
  on('store.get', (_, e) => ({ value: values.get(e.key) }))
  on('store.set', (_, e) => {
    values.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    values.delete(e.key)
    return { value: undefined }
  })
}

test('/context-guard off globale: spento anche dopo /clear, on globale lo riaccende', async ($, on) => {
  const values = new Map<string, unknown>()
  fakeStore(on, values)
  fakeEngine(on, () => THRESHOLD + 2_000)
  await $.session.start(START)

  expect((await runGuard($, 'off globale')).text).toContain('spento ovunque')
  expect(values.get('isOffEverywhere')).toBe(true)
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: undefined } as never)
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).deny).toBeUndefined()
  expect((await runGuard($, 'status')).text).toContain('spento ovunque: sì')

  await runGuard($, 'on globale')
  expect(values.size).toBe(0)
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).deny).toContain('CONTEXT GUARD')
})

test('spento ovunque da un altra chat: qui nessun blocco, footer o avviso di soglia abbassata', async ($, on) => {
  fakeStore(on, new Map([['isOffEverywhere', true]]))
  const { toasts } = fakeEngine(on, { tokens: () => 175_000, autoCompact: 167_000 })
  on('ui.render', () => ({ type: 'engine', ref: 0 }) as never)
  await $.session.start(START)

  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).deny).toBeUndefined()
  const sent = await $.prompt.submit({ text: 'vai avanti', ...TYPED })
  expect(sent.context ?? []).toEqual([])
  expect(await drawFooter($)).not.toContain('ctx')
  expect(toasts).toEqual([])
})

test('spento ovunque: "on" lo riaccende solo in questa conversazione, /clear torna al globale', async ($, on) => {
  const values = new Map<string, unknown>([['isOffEverywhere', true]])
  fakeStore(on, values)
  fakeEngine(on, () => THRESHOLD + 2_000)
  await $.session.start(START)

  expect((await runGuard($, 'on')).text).toContain('solo in questa conversazione')
  expect(values.get('isOffEverywhere')).toBe(true)
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).deny).toContain('CONTEXT GUARD')

  await $.session.end({ reason: 'clear', sessionId: 's1', resume: undefined } as never)
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).deny).toBeUndefined()
})

test('/context-guard off con una parola sconosciuta: mostra l uso e non spegne niente', async ($, on) => {
  fakeEngine(on, () => THRESHOLD + 2_000)
  await $.session.start(START)
  expect((await runGuard($, 'off tutto')).text).toContain('Uso:')
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).deny).toContain('CONTEXT GUARD')
})

test('/context-guard reset fa ripartire la domanda di handoff', async ($, on) => {
  fakeEngine(on, () => THRESHOLD + 2_000)
  await $.session.start(START)
  await reachHandoff($)

  const reply = await $.command.run({ command: 'context-guard', args: 'reset', ...RUN })
  expect(reply.text).toContain('fase: tripped')

  const pmap = await $.tool.call({ tool: 'Write', file_path: 'pmap/STATUS.md', content: 'x' })
  expect(pmap.deny).toContain("Chiedi all'utente")
})

test('/context-guard status mostra soglia in uso e soglia configurata quando differiscono', async ($, on) => {
  fakeEngine(on, { tokens: () => 50_000, autoCompact: 167_000 })
  await $.session.start(START)
  const reply = await $.command.run({ command: 'context-guard', args: 'status', ...RUN })
  expect(reply.text).toContain('soglia: 147k (configurata 180k)')
})

test('/context-guard soglia salva la soglia nei settings', async ($, on) => {
  fakeEngine(on, () => 50_000)
  const written: unknown[] = []
  on('config.set', (_, e) => {
    written.push([e.key, e.value])
    return { value: e.value }
  })
  await $.session.start(START)

  const ok = await $.command.run({ command: 'context-guard', args: 'soglia 30k', ...RUN })
  expect(ok.text).toContain('30k')
  expect(written).toEqual([['context-guard.thresholdTokens', 30_000]])

  const bad = await $.command.run({ command: 'context-guard', args: 'soglia 500', ...RUN })
  expect(bad.text).toContain('Uso:')
  expect(written.length).toBe(1)
})

// Claude Code 2.1.3xx: $.config.set lancia per le opzioni dei plugin → prima il comando restava muto.
test('/context-guard soglia: se $.config.set lancia risponde col comando da terminale, senza nomi di marketplace', async ($, on) => {
  fakeEngine(on, () => 50_000)
  on('config.set', () => {
    throw new Error('no /config row with key context-guard.thresholdTokens')
  })
  await $.session.start(START)

  const reply = await $.command.run({ command: 'context-guard', args: 'soglia 170k', ...RUN })
  expect(reply.text).toContain('NON salvata')
  expect(reply.text).toContain(`echo '{"thresholdTokens":"170000"}' | claude plugin configure context-guard --values-stdin`)
  expect(reply.text).not.toContain('toolscreati')
})

// ---------------------------------------------------------------- footer

test('footer: "ctx <usati>/<soglia>" senza status line, sparisce con /context-guard off', async ($, on) => {
  const { statuses } = fakeEngine(on, () => 50_000)
  on('ui.render', () => ({ type: 'engine', ref: 0 }) as never)
  on('command.run', () => ({ text: '' }))
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'ls' }) // misura il contesto

  expect(await drawFooter($)).toContain('ctx 50k/180k')
  expect(statuses).toEqual([])

  await $.command.run({ command: 'context-guard', args: 'off', ...RUN })
  expect(await drawFooter($)).not.toContain('ctx')
})

test('footer: se un altra mod sotto disegna, le passa "ctx ..." e tiene il suo disegno', async ($, on) => {
  const seen: (readonly string[])[] = []
  fakeEngine(on, () => 50_000)
  on('ui.render', (_, e) => {
    if (e.component === 'SessionMode') seen.push(e.props.modes)
    return { type: 'Text', props: {}, children: ['ALTRA MOD'] } as never
  })
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(await drawFooter($)).toContain('ALTRA MOD')
  expect(seen).toEqual([['ctx 50k/180k']])
})
