// The M0 check pipeline (02 §5, PT12, PT14): `poly check <file>`.
//
//   0  parse, type, domains          @poly/lang, @poly/core
//      lower, write .poly/build      @poly/lower
//   1  strict validate()             @cognitive-fab/sam-pattern
//   1b translation validation        @poly/ref (PS9.3)
//   2  model check                   polygraph (invariants, step and reject properties)
//   2b deadlock                      @poly/ref (PS5.6)
//   3  effects                       polyrun check-effects, confirmed by @poly/ref (PS5.4, S33)
//
// A stage that cannot run because an earlier one refused is listed as not
// run, with the reason; it never lowers the verdict (02 §5). No stage calls a
// language model.
import { readFileSync, readdirSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { importArtefact } from './import-artefact.js';
import { checkHost, type HostCheck } from './host.js';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { parse, printExpr } from '@poly/lang';
import { readEmbedded } from '@poly/embed';
import { pinnedStd } from './std-pins.js';
import { checkExposure, optsIn, riskWarnings, type RiskWarning } from './risk.js';
import { expandChannels, expandCredentials, expandRoutes, type ChannelPlan, canonicalize, digest, sha256Hex, checkModule, loadCatalogs, type Catalogs, effectKind, effectSignature, fold, verdictOf, diag, loadProject, EXIT_CODES, type Diagnostic, type Module, type Verdict, type Witness } from '@poly/core';
import type * as A from '@poly/core';
import { lowerMachine, type PolicyFault } from '@poly/lower';
import { attachFixes } from './fixes.js';
import { configurationProperties, machineProperties, scopeProperties, type PropertyEntry } from './properties.js';
import { exportable } from './witness.js';
import { handlerClosure } from './handlers.js';
import { policyReports, type PolicyReport } from './policies.js';
import type { RetrySafeEntry, EffectClassEntry } from '@poly/ref';
import { translationValidate, confirmWitness, confirmEffectsWitness, checkJoint, conjunction, checkConfiguration, jointStep, stimuliAt, flattenData, evaluate, type Joint, stateDigestOf, loadLoweredModule, keyOf, type MachineReport, type RefFault, type Vacuous } from '@poly/ref';
import { check as polygraphCheck, type PolygraphViolation } from '@cognitive-fab/polygraph/scripts/check.mjs';
import { checkEffects } from '@cognitive-fab/polygraph/polyrun/src/check-effects.mjs';
import { checkProduct } from '@cognitive-fab/polygraph/polyrun/src/check-product.mjs';
import { resolveUses, STD } from './uses.js';
import { resolveProviders } from './providers.js';
import { resolveRouting, calibrationWarning } from './routing.js';
import { cacheKey, closure, narrowable, programView, readEntry, writeEntry, type Spawns } from './cache.js';
import { CheckUsageError, typedGoals, type GoalSpec, type TypedGoal } from './goals.js';

export type StageName = 'parse-type' | 'lower' | 'validate' | 'translation-validation' | 'model-check' | 'deadlock' | 'liveness' | 'effects' | 'decisions' | 'composition' | 'configuration' | 'flow';

export interface StageRecord {
  stage: StageName;
  status: 'ran' | 'not-run';
  engine: string;
  verdict?: Verdict;
  reason?: string;
  ms?: number;
  note?: string;
  /** Engine output that is not a finding and is printed as it is, never dropped (S39). */
  notes?: string[];
}

export interface MachineCheck {
  machine: string;
  /** PS23, PT33.12: one entry per irreversible effect (its attempts and guarantee), and one per effect with an egress label (its class). */
  retrySafe?: RetrySafeEntry[];
  effectClasses?: EffectClassEntry[];
  stages: StageRecord[];
  /** Properties that were not checked, with the reason and the milestone that checks them (M1-2). */
  notRun: { property: string; reason: string }[];
  /** PT12.3, S128: properties whose antecedent is never true where they are judged; each makes the verdict INCONCLUSIVE. */
  vacuous: VacuousRecord[];
  diagnostics: Diagnostic[];
  verdict: Verdict;
  instance?: InstanceRecord;
  buildDir?: string;
  /** Review A1: the SHA-256 of each artefact as the lowering wrote it, the bytes every later stage checked. */
  artefactDigests?: Record<string, string>;
  /** PS1.4b, PS17.2 (S323, S325): the declassification points the flow stage found, for the certificate. */
  declassify?: { decisions: { kind: string; class: string; answers: number }[]; counts: { machine: string; action: string; param: string; retrieval: string }[] };
  /**
   * PS5.2a (S178): never findings whose witness was environment: unconstrained and which every configuration that
   * includes the machine ruled out. They are not counted.
   */
  ruledOut?: { property: string; configurations: string[]; witness?: Witness }[];
  /** PT14a: the result cache's key for the stages from validate() on, and whether they were read from it. */
  cache?: { key: string; hit: boolean };
  /** PT12.3a, S591: every property of the machine, by name, kind and outcome, in the order of its source. */
  properties?: PropertyEntry[];
}

/** The model-check stage's own diagnostics, so that its verdict can be recomputed when a finding is ruled out. */
const STAGE2 = new WeakMap<MachineCheck, Diagnostic[]>();

/** A vacuous property (PT12.3, S128): its name, its antecedent's source text, and the member it never held for. */
export interface VacuousRecord {
  property: string;
  reason: 'vacuous';
  antecedent: string;
  member?: number;
}

function vacuousRecords(list: Vacuous[]): VacuousRecord[] {
  return list.map((v) => ({
    property: v.property,
    reason: 'vacuous',
    // Review D5: printed as one conjunction, so a part that needs parentheses keeps them.
    antecedent: v.text ?? printExpr(conjunction(v.parts)),
    ...(v.member !== undefined ? { member: v.member } : {}),
  }));
}

export interface InstanceRecord {
  domains: string[];
  states: number;
  transitions: number;
  bounds: string[];
  kernelAssumptions: string[];
  engines: Record<string, string>;
  /** S35: reject properties that name an action with no handler; polygraph never takes that step, so poly-ref alone decides them. */
  refOnly: { property: string; actions: string[] }[];
  /** S38: the machine emits and has no path property, so PL4002 is decided by poly-ref alone. */
  effectsByRefOnly?: boolean;
  /** PS7: the joint states of the parent and its attached children, when it has any. */
  jointStates?: number;
  /** The machine has attached children and no compose invariant, so check-product did not run. */
  compositionByRefOnly?: boolean;
}

/** Stage 4b for one configuration (PS13): poly-ref's exploration of its global states. */
export interface ConfigCheck {
  configuration: string;
  /** PT12.3a, S591: its own properties, then each instance's never statements, by name, kind and outcome. */
  properties?: PropertyEntry[];
  /** PS5.2a (S178): the never statements of each instance's machine, checked on its global steps. */
  nevers?: { instance: string; machine: string; property: string; violated: boolean }[];
  /** PS15.5 (A-F2, as ruled): whose never statements this configuration checked, and whose it left to their own. */
  neverInstances?: { checked: string[]; elsewhere: { instance: string; configuration: string }[] };
  stages: StageRecord[];
  /** Liveness properties, listed as not run (M1-2). */
  notRun: { property: string; reason: string }[];
  /** PT12.3, S128: as for a machine. */
  vacuous: VacuousRecord[];
  diagnostics: Diagnostic[];
  verdict: Verdict;
  /** The checked instance (PT12.3a): the instances, the bounds, and what the verdict assumes. */
  instance?: {
    instances: string[];
    states: number;
    transitions: number;
    bounds: string[];
    kernelAssumptions: string[];
  };
  /** PS13.10, PT14a: each goal of --goals for this configuration, reached with its witness or not. */
  goals?: GoalRecord[];
  /** PT14a: as for a machine. */
  cache?: { key: string; hit: boolean };
}

/** PS13.10: a goal's outcome. A goal is not a finding; one not reached is also a PL5410 among the diagnostics. */
export interface GoalRecord {
  name: string;
  path?: string;
  reached: boolean;
  witness?: Witness;
}

export interface CheckReport {
  file: string;
  module: string | null;
  /** The module digest (PT1.4) the witnesses and fixes of this report were computed on (S69). */
  moduleDigest?: string;
  /** Review A2: the SHA-256 of the source text the check read. */
  sourceDigest?: string;
  verdict: Verdict | 'NONDETERMINISM' | 'ERROR';
  exit: number;
  diagnostics: Diagnostic[];
  machines: MachineCheck[];
  /** Stage 4b: each configuration of the module (PS13). */
  configurations: ConfigCheck[];
  /** PT14a: the configurations --config left out, listed as not run; absent when every one was checked. */
  notSelected?: string[];
  /** PT14a: the goals whose configuration --config left out, listed as not run. */
  goalsNotRun?: { configuration: string; name: string }[];
  /** S190: each module whose enums a machine's build uses: the file it was read from, and its AST digest. */
  typeModules?: Record<string, { file: string; digest: string }>;
  /** PT12 (v1, ruled 2026-10-09): each action parameter named after a state field of its machine; never in the verdict. */
  warnings?: ({ machine: string; action: string; param: string; field: string } | { kind: 'calibration'; route: string; tier: string; map: string; why: string })[];
  error?: string;
  engines: Record<string, string>;
  /** Stage 5 (PT8): the module's policies, one report per trust scope. */
  policies: PolicyReport[];
  /** S41: each effect kind the module declares, with what must agree across the project's modules. */
  effectKinds?: { kind: string; signature: string; effect: string; line?: number; col?: number }[];
}

export interface CheckOptions {
  /** Where `.poly/build` goes; the working directory by default (PT1.5). */
  root?: string;
  /** PT8: the modules the policies of this file govern; the file's own module when it is checked alone. */
  program?: Module[];
  /** S176: a project's modules with their files, where `use` finds the modules it names; absent for a lone file. */
  programFiles?: { file: string; module: Module }[];
  /** PS23.4, G4: the module is one of the standard library (its file is pinned in std/PINS.json), which may declare an effect idempotent by nature; set by checkFile. */
  isStd?: boolean;
  /** S176: the program this module is checked in (it and the modules it uses), set by checkFile for its stages. */
  uses?: Module[];
  /** PT6.5, S152: generate the OpenShell sandbox policies (poly.json's `isolation`). */
  isolation?: 'openshell';
  /** S190, for tests: the directory `std.*` modules are found in, instead of the repository's std/. */
  std?: string;
  /** PS15, set by checkFile: the source as written, which poly-ref reads instead of the expansion. */
  refModule?: Module;
  /** PS15, set by checkFile: the program as written, which poly-ref reads with refModule. */
  refProgram?: Module[];
  /** For one test each (ruled on M8 plan step 10): a deliberately broken check of poly-ref's (REF_FAULTS). */
  refFault?: RefFault;
  /** For the tests of PT34.3 (RT7): a deliberately broken policy lowering of poly-lower's POLICY_FAULTS, which policy-tv must catch. */
  policyFault?: PolicyFault;
  /** PS15, set by checkFile: the machine as poly-ref names it (c.Conversation for a channel's conversation). */
  refMachine?: string;
  /** PS15, set by checkFile: each channel's expansion, for its descriptor. */
  channels?: ChannelPlan[];
  /** PT10e, set by checkFile: the provider profiles the program's credentials name. */
  providers?: Record<string, import('@poly/core').ProviderEntry>;
  /** PT10r, set by checkFile: the price tables and calibration maps the module's routes name, and the source's directory poly-ref reads them from. */
  routing?: import('@poly/core').RoutingFiles;
  sourceDir?: string;
  /** The language server's: the source as the editor holds it, checked instead of the file on disk (S168). */
  text?: string;
  /**
   * PT14a: the result cache's directory. Absent, no cache is read or written: poly admit, the language server,
   * edit-check and the test suite pass none, so a certificate never rests on a cached result.
   */
  cache?: string;
  /** PT14a: the configurations to check; absent, every one. The others are listed under notSelected. */
  configs?: string[];
  /** PS13.10, PT14a: the goals of --goals, as the file states them. */
  goals?: GoalSpec[];
  /** Set by checkFile (PT14a): whether a cache key may read another machine as its interface. */
  narrow?: boolean;
  /** Set by checkFile (PT14a): each machine's attached and detached children, for the keys. */
  spawns?: Spawns;
  /** PT28.1d, PT10h: a tsconfig naming host code to compile against the generated declarations, after the check. */
  host?: string;
  /**
   * PT14, S168: the language server checks stages 0 to 2 on every edit and the rest on save. With 2, the later stages,
   * the configurations and the policies are listed as not run, and a report that would be CLEAN is INCONCLUSIVE.
   */
  through?: 2;
}

const HERE_REQUIRE = createRequire(import.meta.url);

function versionOf(pkg: string): string {
  try { return (HERE_REQUIRE(`${pkg}/package.json`) as { version: string }).version; } catch { /* an exports map may hide package.json */ }
  try {
    // Walk up from the package's entry point to its package.json.
    let dir = dirname(HERE_REQUIRE.resolve(pkg));
    for (let k = 0; k < 6; k++, dir = dirname(dir)) {
      const p = join(dir, 'package.json');
      if (existsSync(p)) { const j = JSON.parse(readFileSync(p, 'utf8')); if (j.name === pkg) return j.version; }
    }
  } catch { /* reported as unknown */ }
  return 'unknown';
}

/** S16: polygraph replays and model-checks with its own vendored SAM build; record both versions. */
export function engineVersions(): Record<string, string> {
  let vendored = 'unknown';
  try {
    const path = HERE_REQUIRE.resolve('@cognitive-fab/polygraph/scripts/vendor/sam-pattern.cjs');
    vendored = /version:\s*([0-9][^\s]*)/.exec(readFileSync(path, 'utf8').slice(0, 2000))?.[1] ?? 'unknown';
  } catch { /* reported as unknown */ }
  return {
    'sam-pattern': versionOf('@cognitive-fab/sam-pattern'),
    polygraph: versionOf('@cognitive-fab/polygraph'),
    'polygraph sam-pattern (vendored)': vendored,
    'poly-ref': versionOf('@poly/ref'),
  };
}

export async function checkFile(file: string, opts: CheckOptions = {}): Promise<CheckReport> {
  const src = opts.text ?? readFileSync(file, 'utf8');
  // The source's absolute path, so a later `poly witness` or `poly fix` finds it from any directory (review D4).
  const report: CheckReport = { file: resolve(file), module: null, sourceDigest: 'sha256:' + createHash('sha256').update(src, 'utf8').digest('hex'), verdict: 'CLEAN', exit: 0, diagnostics: [], machines: [], configurations: [], policies: [], engines: engineVersions() };

  // ── stage 0: parse, type, domains ─────────────────────────────────────
  // S71: a .ts module is read by poly-embed into the same AST; everything after this line is shared.
  const parsed = file.endsWith('.ts') ? readEmbedded(src, file) : parse(src);
  report.diagnostics.push(...parsed.diagnostics);
  if (!parsed.module) return finish(report);
  const original = parsed.module;
  report.module = original.name;
  // PT12 (v1, ruled 2026-10-09): a parameter named after a state field shadows it wherever the action is known (S19).
  // It is a warning beside the verdict, never a diagnostic; after v1 it is PL1002, with std and the corpora renamed.
  const shadows = original.decls.flatMap((m) => (m.kind !== 'Machine' ? [] : m.items.flatMap((a) => (a.kind !== 'Action' ? [] : a.params.filter((p) => m.fields.some((x) => x.name === p.name)).map((p) => ({ machine: m.name, action: a.name, param: p.name, field: p.name }))))));
  if (shadows.length) report.warnings = shadows;
  // S176: the modules `use` names, found in the project or, for a lone file, in its directory and std/.
  const uses = resolveUses(original, file, opts.programFiles, ...(opts.std ? [opts.std] : []));
  usesFiles.set(report, uses.files);
  report.diagnostics.push(...uses.diagnostics);
  // PS15: each channel is expanded, and the program is checked and lowered as expanded; poly-ref is given the source
  // as written, and expands it on its own. The modules m.c of the conversations join the program.
  const expansion = expandChannels(original, uses.program);
  report.diagnostics.push(...expansion.diagnostics);
  // PS16: each credential's Grant, the module m.c, checked like a channel's conversation.
  const credentials = expandCredentials(original, uses.program);
  report.diagnostics.push(...credentials.diagnostics);
  expansion.extra.push(...credentials.extra);
  // PS18: each route's Route, the module m.r, and each budget's Budget, the module m.b, checked like a credential's Grant.
  const routes = expandRoutes(original, uses.program);
  report.diagnostics.push(...routes.diagnostics);
  expansion.extra.push(...routes.extra);
  // PS11.4, PS18.0: the std.routing a build's routes and budgets were made from, recorded with the build's type
  // modules, so load binds its file and replay reads the module the build instantiated.
  const routingLib = uses.program.find((m) => m.name === 'std.routing');
  const libs: Record<string, { file: string; digest: string }> = {};
  if (routes.extra.length && routingLib && uses.files.get('std.routing')) libs['std.routing'] = { file: uses.files.get('std.routing')!, digest: digest(routingLib) };
  // V4, AC27 (PT10e): a credential's Grant is std.credentials instantiated, so its build records that module too.
  const credentialsLib = uses.program.find((m) => m.name === 'std.credentials');
  if (credentials.extra.length && credentialsLib && uses.files.get('std.credentials')) libs['std.credentials'] = { file: uses.files.get('std.credentials')!, digest: digest(credentialsLib) };
  // V4: a channel's conversation is std.channels.<kind> instantiated, so replay reads that module as well.
  for (const lib of uses.program.filter((m) => m.name.startsWith('std.channels.') && original.decls.some((d) => d.kind === 'Channel' && `std.channels.${d.channelKind}` === m.name))) {
    const file = uses.files.get(lib.name);
    if (file) libs[lib.name] = { file, digest: digest(lib) };
  }
  if (Object.keys(libs).length) routingLibs.set(report, libs);
  const module = expansion.module;
  const program = [...uses.program.filter((m) => m !== original), module, ...expansion.extra];
  // PT12.3a (S591): the modules the report's machines come from, so each machine's properties are read from its source.
  programOf.set(report, program);
  // PT10e: the profiles of the providers the program's credentials name, under the same std as its modules.
  const providers = resolveProviders(program, opts.std ?? STD);
  // PT10r: the price tables and calibration maps the routes name, beside the source.
  const routing = resolveRouting(original, file);
  // PT24 (ruled 2026-10-11): a calibration map that sends a whole interval of raw values to 0, or seems to declare the identity
  // with too few points, is a warning beside the verdict; the map is used as it is.
  const calibrations = original.decls.flatMap((d) => (d.kind !== 'Route' ? [] : d.tiers.flatMap((t) => { const m = t.calibration === null ? undefined : routing.maps[t.calibration]; const why = m ? calibrationWarning(m.map) : null; return why ? [{ kind: 'calibration' as const, route: d.name, tier: t.name, map: t.calibration!, why }] : []; })));
  if (calibrations.length) report.warnings = [...(report.warnings ?? []), ...calibrations];
  opts = { ...opts, isStd: pinnedStd(file, opts.std ?? STD), uses: program, refModule: original, refProgram: uses.program, channels: expansion.plans, providers, routing, sourceDir: dirname(resolve(file)) };
  const checked = checkModule(module, { program, providers, routing, policyTags: false });
  report.diagnostics.push(...checked.diagnostics);
  // Review B-F1: a used module the checker refuses refuses this check too, with its own errors, each at its own line;
  // poly-ref would otherwise explore machines the compiler rejects, and a configuration over them could read CLEAN.
  // Polywatch: each points at this file's use that reaches the module (the first use, for one reached through another),
  // since the report names this file, and its message names the module's own line.
  const useDecls = module.decls.filter((d): d is A.UseDecl => d.kind === 'Use');
  for (const m of program) {
    if (m === module) continue;
    // S598 (PT10r): a used module is checked with its own price tables and maps, read beside its own source.
    const own = uses.files.get(m.name);
    const errors = checkModule(m, { program, providers, ...(own ? { routing: resolveRouting(m, own) } : {}), policyTags: false }).diagnostics.filter((d) => d.severity === 'error');
    const use = useDecls.find((d) => d.path.join('.') === m.name || d.path.slice(0, -1).join('.') === m.name) ?? useDecls[0];
    const at = { module: module.name, ...(use ? { node: use.id, line: use.span?.line, col: use.span?.col } : {}) };
    report.diagnostics.push(...errors.map((d) => ({ ...d, at, message: `in module ${m.name}${d.at.line !== undefined ? `, line ${d.at.line}` : ''}, which this program uses: ${d.message}` })));
  }
  report.effectKinds = [...checked.machines.values()].flatMap((f) => [...f.effects.values()].map((e) => ({ kind: effectKind(e), signature: effectSignature(e), effect: `${f.machine.name}.${e.name}`, line: e.span?.line, col: e.span?.col })));
  const refused = report.diagnostics.some((d) => d.severity === 'error');
  const engines = report.engines;
  // PT14a: --config names configurations the module declares; the others are listed as not run, not folded.
  const declared = module.decls.filter((d): d is A.Configuration => d.kind === 'Configuration').map((d) => d.name);
  const unknownConfigs = (opts.configs ?? []).filter((c) => !declared.includes(c));
  if (unknownConfigs.length) throw new CheckUsageError(`module ${module.name} declares no configuration ${unknownConfigs.join(', ')} (it declares ${declared.join(', ') || 'none'})`);
  if (opts.configs) {
    const left = declared.filter((c) => !opts.configs!.includes(c));
    if (left.length) report.notSelected = left;
    const goalsLeft = (opts.goals ?? []).filter((g) => left.includes(g.configuration)).map((g) => ({ configuration: g.configuration, name: g.name }));
    if (goalsLeft.length) report.goalsNotRun = goalsLeft;
  }
  // PS13.10, PT14a: each goal parsed and type-checked in its configuration, as stage 0 checks the source.
  let goals = new Map<string, TypedGoal[]>();
  if (opts.goals?.length) {
    if (file.endsWith('.ts')) throw new CheckUsageError('goals are added to a .poly source; an embedded module has none');
    const unknownGoals = opts.goals.filter((g) => !declared.includes(g.configuration));
    if (unknownGoals.length) throw new CheckUsageError(`goal ${unknownGoals[0].name} names the configuration ${unknownGoals[0].configuration}, which module ${module.name} does not declare`);
    if (!refused) goals = typedGoals(src, original, opts.goals, (copy) => {
      const ex = expandChannels(copy, uses.program);
      const cr = expandCredentials(copy, uses.program);
      const ro = expandRoutes(copy, uses.program);
      const prog = [...uses.program.filter((m) => m !== original), ex.module, ...ex.extra, ...cr.extra, ...ro.extra];
      return [...ex.diagnostics, ...cr.diagnostics, ...ro.diagnostics, ...checkModule(ex.module, { program: prog, providers, routing, policyTags: false }).diagnostics];
    });
  }
  // PT14a: what the cache keys read: whether another machine may be read as its interface, and each machine's children.
  if (opts.cache) opts = { ...opts, narrow: narrowable([...program, ...uses.program], expansion.extra.length), spawns: spawnsOf(checked) };

  for (const machine of checked.machines.keys()) {
    const mc: MachineCheck = { machine, stages: [], notRun: [], vacuous: [], diagnostics: [], verdict: 'CLEAN' };
    report.machines.push(mc);
    mc.stages.push({ stage: 'parse-type', status: 'ran', engine: '@poly/lang, @poly/core', verdict: refused ? 'REFUSED' : 'CLEAN' });
    if (refused) {
      notRun(mc, ['lower', 'validate', 'translation-validation', 'model-check', 'deadlock', ...laterStages(module, checked, machine)], 'the program was refused at stage 0');
      continue;
    }
    // PS15.0: an interface (a channel kind's Peer) has actions only: no state, no handler, so no step to lower or explore.
    const decl = checked.machines.get(machine)!.machine;
    if (!decl.fields.length && decl.items.every((i) => i.kind === 'Action')) {
      mc.stages[0].note = 'an interface (PS15.0): actions only, with no state and no handler, so it has no step to lower or explore';
      continue;
    }
    try {
      await checkMachineStages(module, checked, machine, mc, opts, engines);
    } catch (e) {
      const err = e as Error & { nondeterministic?: boolean };
      // No silent clean in the JSON form either: the machine that stopped and every machine and configuration
      // after it list what did not run, and none of them folds to CLEAN (polywatch, rated at M2's start).
      const reason = `the check stopped with an error in ${machine}`;
      const done = new Set(mc.stages.map((st) => st.stage));
      notRun(mc, (['lower', 'validate', 'translation-validation', 'model-check', 'deadlock', ...laterStages(module, checked, machine)] as StageName[]).filter((st) => !done.has(st)), reason);
      const cut = [mc];
      for (const rest of [...checked.machines.keys()].slice([...checked.machines.keys()].indexOf(machine) + 1)) {
        const other: MachineCheck = { machine: rest, stages: [], notRun: [], vacuous: [], diagnostics: [], verdict: 'CLEAN' };
        notRun(other, ['lower', 'validate', 'translation-validation', 'model-check', 'deadlock', ...laterStages(module, checked, rest)], reason);
        report.machines.push(other);
        cut.push(other);
      }
      for (const d of module.decls) if (d.kind === 'Configuration') report.configurations.push({ configuration: d.name, stages: [{ stage: 'configuration', status: 'not-run', engine: '', reason }], notRun: [], vacuous: [], diagnostics: [], verdict: 'INCONCLUSIVE' });
      finish(report, original);
      for (const m of cut) m.verdict = fold([m.verdict, 'INCONCLUSIVE']);
      report.error = `${machine}: ${err.message}`;
      report.verdict = err.nondeterministic ? 'NONDETERMINISM' : 'ERROR';
      report.exit = err.nondeterministic ? EXIT_CODES.NONDETERMINISM : EXIT_CODES.ERROR;
      return report;
    }
  }
  // PS15: each channel's conversation, the machine Conversation of the module m.c, reported as c.Conversation.
  for (const x of expansion.extra) {
    const channel = x.name.slice(module.name.length + 1);
    const checkedX = checkModule(x, { program, providers, policyTags: false });
    for (const machine of checkedX.machines.keys()) {
      const mc: MachineCheck = { machine: `${channel}.${machine}`, stages: [], notRun: [], vacuous: [], diagnostics: [], verdict: 'CLEAN' };
      report.machines.push(mc);
      mc.stages.push({ stage: 'parse-type', status: 'ran', engine: '@poly/lang, @poly/core', verdict: refused ? 'REFUSED' : 'CLEAN' });
      if (refused) { notRun(mc, ['lower', 'validate', 'translation-validation', 'model-check', 'deadlock', ...laterStages(x, checkedX, machine)], 'the program was refused at stage 0'); continue; }
      try {
        await checkMachineStages(x, checkedX, machine, mc, { ...opts, isStd: true, refMachine: `${channel}.${machine}` }, engines);
      } catch (e) {
        notRun(mc, (['lower', 'validate', 'translation-validation', 'model-check', 'deadlock'] as StageName[]).filter((st) => !mc.stages.some((s) => s.stage === st)), `the check stopped with an error in ${mc.machine}`);
        finish(report, original);
        report.error = `${mc.machine}: ${(e as Error).message}`;
        report.verdict = 'ERROR';
        report.exit = EXIT_CODES.ERROR;
        return report;
      }
    }
  }
  // ── stage 4b: configurations (PS13) ─────────────────────────────────────
  // PT14, S168: stages 0 to 2 only, as the language server asks on an edit: no configuration and no policy is checked,
  // and a report that would read CLEAN is INCONCLUSIVE, so it never reads as the whole check (PA0.4).
  if (opts.through === 2) {
    // Polywatch on step 7: each configuration and policy is listed as not run, and nothing whose later stages did not
    // run reads CLEAN: not the machines, not the configurations, not the report.
    const reason = 'stages 3 and later run on save or on request (PT14)';
    for (const d of module.decls) {
      if (d.kind === 'Configuration') report.configurations.push({ configuration: d.name, stages: [{ stage: 'configuration', status: 'not-run', engine: '', reason }], notRun: [], vacuous: [], diagnostics: [], verdict: 'INCONCLUSIVE' });
      if (d.kind === 'Policy') report.policies.push({ scope: d.scope, policies: [d.name], stages: [{ stage: 'policy-types', status: 'not-run', engine: '', reason }], notRun: [], vacuous: [], diagnostics: [], verdict: 'INCONCLUSIVE', reads: [] });
    }
    finish(report, original);
    for (const m of [...report.machines, ...report.configurations, ...report.policies]) if (m.verdict === 'CLEAN') m.verdict = 'INCONCLUSIVE';
    if (report.verdict === 'CLEAN') { report.verdict = 'INCONCLUSIVE'; report.exit = EXIT_CODES.INCONCLUSIVE; }
    return report;
  }
  const configs = configurationReports(module, refused, opts.uses, original, uses.program, opts.refFault, { ...(opts.configs ? { configs: opts.configs } : {}), goals, ...(opts.cache ? { cache: opts.cache, keyOpts: opts } : {}) });
  report.configurations.push(...configs.configurations);
  // PT14a: a machine that a configuration left out by --config runs keeps its never findings; that configuration might
  // have confirmed them.
  const skipped = new Set(module.decls.filter((d): d is A.Configuration => d.kind === 'Configuration' && !!report.notSelected?.includes(d.name)).flatMap((d) => [...closure(d.instances.map((i) => i.machine[i.machine.length - 1]), spawnsOf(checked))]));
  ruleOut(report, module, skipped);
  // ── stage 5: policies (PT8) ─────────────────────────────────────────────
  if (module.decls.some((d) => d.kind === 'Policy')) {
    if (refused) {
      for (const d of module.decls) if (d.kind === 'Policy') report.policies.push({ scope: d.scope, policies: [d.name], stages: [{ stage: 'policy-types', status: 'not-run', engine: '', reason: 'the program was refused at stage 0' }], notRun: [], vacuous: [], diagnostics: [], verdict: 'INCONCLUSIVE', reads: [] });
    } else {
      // S185: a channel's std module, which its policies' effect.channel.messageKind reads, is in the program too.
      // Polywatch on step 9: a single file's policy program is its resolved program, its expansion included, with the
      // module as written first, whose channel declarations the expansion removed.
      const base = opts.program ?? [...(original !== module ? [original] : []), ...(opts.uses ?? [module])];
      const stdModules: Module[] = [];
      for (const pf of opts.programFiles ?? []) {
        if (!pf.module.decls.some((d) => d.kind === 'Channel')) continue;
        for (const x of resolveUses(pf.module, pf.file, opts.programFiles, ...(opts.std ? [opts.std] : [])).program) if (!base.some((y) => y.name === x.name) && !stdModules.some((y) => y.name === x.name)) stdModules.push(x);
      }
      try { report.policies.push(...await policyReports(module, [...base, ...stdModules], resolve(opts.root ?? process.cwd()), { std: opts.std ?? STD, ...(opts.policyFault ? { policyFault: opts.policyFault } : {}) })); } catch (e) {
        finish(report, original);
        report.error = `policies: ${(e as Error).message}`;
        report.verdict = 'ERROR';
        report.exit = EXIT_CODES.ERROR;
        return report;
      }
    }
  }
  if (configs.error) {
    // As for a machine's stages: a throw is an ERROR report, never a rejected check (review finding).
    finish(report, original);
    report.error = configs.error;
    report.verdict = 'ERROR';
    report.exit = EXIT_CODES.ERROR;
    return report;
  }
  return finish(report, original);
}

/**
 * A copy of a lowered ES module named by its content. polyrun imports property modules by path, and Node
 * caches an import by URL for the life of the process, so a second check of the same machine in one
 * process would read the first check's properties. A content-addressed name changes when the file does.
 */
function byContent(dir: string, file: string): string {
  const text = readFileSync(join(dir, file), 'utf8');
  const copy = join(dir, `${file.replace(/\.mjs$/, '')}.${createHash('sha256').update(text).digest('hex').slice(0, 16)}.mjs`);
  if (!existsSync(copy)) writeFileSync(copy, text);
  return copy;
}

/** Stages 2c, 3 and 4, where the machine has them: listed as not run when an earlier stage stops (review finding P7). */
function laterStages(module: Module, checked: ReturnType<typeof checkModule>, machine: string): StageName[] {
  const f = checked.machines.get(machine)!;
  const mapper = f.effects.size > 0 || f.decisions.size > 0 || f.timerKeys.size > 0 || f.children.size > 0 || kernelIntents(f.machine).length > 0;
  const live = f.machine.items.some((i) => i.kind === 'Liveness');
  return [...(live ? ['liveness' as const] : []), ...(mapper ? ['effects' as const] : []), ...(f.decisions.size ? ['decisions' as const] : []), ...(f.children.size ? ['composition' as const] : [])];
}

function notRun(mc: MachineCheck, stages: StageName[], reason: string): void {
  for (const stage of stages) mc.stages.push({ stage, status: 'not-run', engine: '', reason });
}

async function checkMachineStages(module: Module, checked: ReturnType<typeof checkModule>, machine: string, mc: MachineCheck, opts: CheckOptions, engines: Record<string, string>): Promise<void> {
  // ── lower ─────────────────────────────────────────────────────────────
  let t0 = performance.now();
  const { lowered, diagnostics } = lowerMachine(module, checked, machine, { ...(opts.isolation ? { isolation: opts.isolation } : {}), program: opts.uses, ...(opts.channels?.length ? { channels: opts.channels } : {}), ...(opts.providers ? { providers: opts.providers } : {}), ...(opts.routing ? { routing: opts.routing } : {}) });
  if (!lowered) {
    mc.diagnostics.push(...diagnostics);
    mc.stages.push({ stage: 'lower', status: 'ran', engine: '@poly/lower', verdict: 'REFUSED', ms: performance.now() - t0 });
    notRun(mc, ['validate', 'translation-validation', 'model-check', 'deadlock', ...laterStages(module, checked, machine)], 'the lowering refused the machine');
    return;
  }
  const dir = join(resolve(opts.root ?? process.cwd()), '.poly', 'build', `${module.name}.${machine}`);
  // A file left by an earlier build (effects.cjs, effect-invariants.mjs) would be read as this program's (review finding P2).
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  // Review A-F6: a descriptor an earlier source of this machine left (a workflow renamed or removed) goes, so polyflow,
  // which loads the whole directory, never runs a workflow the source no longer has over the machine's new files.
  const library = resolve(dir, '..', 'workflows');
  const current = new Set(Object.keys(lowered.files).filter((f) => f.startsWith('../workflows/')).map((f) => f.split('/')[2]));
  if (existsSync(library)) {
    for (const name of readdirSync(library)) {
      if (current.has(name)) continue;
      let machineOf: unknown;
      try { machineOf = (JSON.parse(readFileSync(join(library, name, 'polyflow.workflow.json'), 'utf8')) as { machine?: unknown }).machine; } catch { continue; }
      if (machineOf === `../../${module.name}.${machine}/next.cjs`) rmSync(join(library, name), { recursive: true, force: true });
    }
  }
  for (const [f, text] of Object.entries(lowered.files)) {
    // PT10: a workflow's descriptor sits in its own directory under .poly/build/workflows/, written afresh. Review
    // A-F1: the directory is one under the library, whatever the name says, or nothing is removed or written.
    if (f.startsWith('../workflows/')) {
      const wdir = resolve(dirname(join(dir, f)));
      if (dirname(wdir) !== library) throw new Error(`a workflow's descriptor would be written outside .poly/build/workflows: ${f}`);
      rmSync(wdir, { recursive: true, force: true });
      mkdirSync(wdir, { recursive: true });
    }
    // PS15: a channel's descriptor sits in .poly/build/channels/, beside the machines' directories; PT10e: a
    // credential's in .poly/build/credentials/; PS17: a source's in .poly/build/sources/, a module's flow in .poly/build/flow/.
    if (f.startsWith('../channels/') || f.startsWith('../credentials/') || f.startsWith('../sources/') || f.startsWith('../flow/') || f.startsWith('../routes/') || f.startsWith('../budgets/')) mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  mc.buildDir = dir;
  mc.artefactDigests = Object.fromEntries(Object.entries(lowered.files).map(([f, text]) => [f, 'sha256:' + createHash('sha256').update(text, 'utf8').digest('hex')]));
  mc.stages.push({ stage: 'lower', status: 'ran', engine: '@poly/lower', verdict: 'CLEAN', ms: performance.now() - t0 });

  // ── PT14a: the result cache, for every stage from validate() on ──────────
  // The lowering above always runs and writes .poly/build, so the files a host copies and admit digests are this check's.
  // A stage that throws (an error, a nondeterminism) leaves nothing in the cache.
  const key = opts.cache && opts.through !== 2 ? machineKey(module, machine, lowered.files, opts) : null;
  if (key) {
    const hit = readEntry<CachedMachine>(opts.cache!, 'machine', key);
    if (hit) { restoreMachine(mc, hit, key); return; }
    const from = mc.stages.length;
    await stagesAfterLowering(module, checked, machine, mc, opts, engines, dir, lowered);
    writeEntry(opts.cache!, 'machine', key, storedMachine(mc, from));
    mc.cache = { key, hit: false };
    return;
  }
  await stagesAfterLowering(module, checked, machine, mc, opts, engines, dir, lowered);
}

/** A machine's result from validate() on, as the cache holds it (PT14a): before any configuration rules a finding out. */
interface CachedMachine {
  stages: StageRecord[];
  notRun: MachineCheck['notRun'];
  vacuous: VacuousRecord[];
  diagnostics: Diagnostic[];
  instance?: InstanceRecord;
  retrySafe?: RetrySafeEntry[];
  effectClasses?: EffectClassEntry[];
  declassify?: MachineCheck['declassify'];
  /** The model-check stage's own findings, as indices into diagnostics, for ruleOut (STAGE2). */
  stage2: number[];
}

/**
 * PT14a: the key of a machine's stages from validate() on. It holds the lowered artefacts' digests, the machine and its
 * children in full, every other declaration (another machine as its interface, a configuration without its properties,
 * everything in full when anything is expanded), and the options the stages read. A key that cannot be computed (a
 * value canonical JSON refuses) is no key: the stages run and nothing is stored.
 */
function machineKey(module: Module, machine: string, files: Record<string, string>, opts: CheckOptions): string | null {
  try {
    const full = closure([machine], opts.spawns ?? new Map());
    // Every artefact carries the module digest as its version stamp (PT28.1), which an edit to another machine changes.
    // The key reads each artefact with that stamp replaced by a placeholder: no stage reads the stamp's value, and
    // translation validation only compares one artefact's stamp with another's, which the replacement keeps.
    const stamp = (JSON.parse(files['contract.json'] ?? '{}') as { machineVersion?: string }).machineVersion;
    const artefacts = Object.fromEntries(Object.entries(files).map(([f, text]) => [f, sha256Hex(stamp ? text.split(stamp).join('<module digest>') : text)]));
    return cacheKey('machine', {
      module: module.name,
      machine,
      refMachine: opts.refMachine ?? null,
      artefacts,
      program: programView([...(opts.refProgram ?? []), ...(opts.refModule ? [opts.refModule] : []), ...(opts.uses ?? []), module], module.name, { narrow: opts.narrow === true, full }),
      options: keyOptions(opts),
    });
  } catch { return null; }
}

/** The options a result depends on, for its key (PT14a). The source's directory only when a route or budget may read it. */
function keyOptions(opts: CheckOptions): Record<string, unknown> {
  return { isolation: opts.isolation ?? null, refFault: opts.refFault ?? null, isStd: opts.isStd === true, std: opts.std ?? null, providers: opts.providers ?? null, routing: opts.routing ?? null, sourceDir: opts.narrow ? null : (opts.sourceDir ?? null), ...(opts.policyFault ? { policyFault: opts.policyFault } : {}) };
}

/** What the cache stores of a machine: everything its stages from validate() on recorded, as JSON (PT14a). */
function storedMachine(mc: MachineCheck, from: number): CachedMachine {
  const own = STAGE2.get(mc) ?? [];
  const value: CachedMachine = {
    stages: mc.stages.slice(from), notRun: mc.notRun, vacuous: mc.vacuous, diagnostics: mc.diagnostics,
    ...(mc.instance ? { instance: mc.instance } : {}), ...(mc.retrySafe ? { retrySafe: mc.retrySafe } : {}), ...(mc.effectClasses ? { effectClasses: mc.effectClasses } : {}), ...(mc.declassify ? { declassify: mc.declassify } : {}),
    stage2: own.map((d) => mc.diagnostics.indexOf(d)).filter((i) => i >= 0),
  };
  return JSON.parse(JSON.stringify(value)) as CachedMachine;
}

/** A cached machine read back (PT14a); each stage it restores says so in its note. */
function restoreMachine(mc: MachineCheck, e: CachedMachine, key: string): void {
  const said = `from the cache, key ${key.slice(0, 19)}`;
  mc.stages.push(...e.stages.map((s) => ({ ...s, note: s.note ? `${s.note}; ${said}` : said })));
  mc.notRun.push(...e.notRun);
  mc.vacuous.push(...e.vacuous);
  mc.diagnostics.push(...e.diagnostics);
  if (e.instance) mc.instance = e.instance;
  if (e.retrySafe) mc.retrySafe = e.retrySafe;
  if (e.effectClasses) mc.effectClasses = e.effectClasses;
  if (e.declassify) mc.declassify = e.declassify;
  STAGE2.set(mc, e.stage2.map((i) => mc.diagnostics[i]).filter(Boolean));
  mc.cache = { key, hit: true };
}

/** Every stage of a machine from strict validate() on, over the artefacts the lowering wrote to dir. */
async function stagesAfterLowering(module: Module, checked: ReturnType<typeof checkModule>, machine: string, mc: MachineCheck, opts: CheckOptions, engines: Record<string, string>, dir: string, lowered: NonNullable<ReturnType<typeof lowerMachine>['lowered']>): Promise<void> {
  // ── stage 1: strict validate() ────────────────────────────────────────
  let t0 = performance.now();
  // Finding 5: the lowered module is loaded with sam-pattern resolved from poly's own install, so any --root works.
  let mod: { instance: (o: object) => { validate: () => string[] } };
  try {
    mod = loadLoweredModule(join(dir, 'next.cjs'));
  } catch (e) {
    throw new Error(`the lowered module does not load: ${(e as Error).message}`);
  }
  let problems: string[];
  try { problems = mod.instance({}).validate(); } catch (e) { problems = [(e as Error).message]; }
  if (problems.length) {
    // S20: a lowered module that fails strict validation is a toolchain fault, PL2001, never the author's.
    mc.diagnostics.push(diag('PL2001', { module: module.name, machine }, `the lowered module fails strict validate(): ${problems.join('; ')} (addressed to the toolchain, not the author)`, { engine: `sam-pattern@${engines['sam-pattern']}` }));
    mc.stages.push({ stage: 'validate', status: 'ran', engine: `sam-pattern@${engines['sam-pattern']}`, verdict: 'REFUSED', ms: performance.now() - t0 });
    notRun(mc, ['translation-validation', 'model-check', 'deadlock', ...laterStages(module, checked, machine)], 'strict validate() refused the lowered module (PL2001)');
    return;
  }
  mc.stages.push({ stage: 'validate', status: 'ran', engine: `sam-pattern@${engines['sam-pattern']}`, verdict: 'CLEAN', ms: performance.now() - t0 });

  // ── stage 1b: translation validation (PS9.3) ──────────────────────────
  t0 = performance.now();
  // PS15: poly-ref is given the source as written (and c.Conversation for a channel's conversation), never the expansion.
  const refProgram = opts.refProgram ?? opts.uses;
  const tv = await translationValidate(opts.refModule ?? module, opts.refMachine ?? machine, dir, { ...(opts.isolation ? { isolation: opts.isolation } : {}), program: refProgram, std: opts.std ?? STD, ...(opts.isStd ? { isStd: true } : {}), ...(opts.sourceDir ? { sourceDir: opts.sourceDir } : {}), ...(opts.refFault ? { fault: opts.refFault } : {}) });
  const ref: MachineReport = tv.report;
  mc.instance = instanceRecord(ref, engines, refOnlyProperties(module, machine));
  // PS23, PT33.6, PT33.12: the retry-safe lines of the irreversible effects and the class of the effects that reach outside.
  mc.retrySafe = ref.retrySafe;
  mc.effectClasses = ref.effectClasses;
  // PS17.0, PT10j (S461): the Grant of a credential with a holder that a source names is one instance per owner of the
  // source's items, each an instance of this one machine; the instance line says so, as text, with no artefact of its own.
  if (machine === 'Grant' && opts.refModule && module.name.startsWith(`${opts.refModule.name}.`)) {
    const c = module.name.slice(opts.refModule.name.length + 1);
    const decls = opts.refModule.decls;
    if (decls.some((d) => d.kind === 'Credential' && d.name === c && d.holder !== null) && decls.some((d) => d.kind === 'Source' && d.credential === c)) mc.instance.domains.push('one instance per owner (S461)');
  }
  if (tv.mismatches.length) {
    mc.diagnostics.push(...tv.mismatches.slice(0, 20));
    mc.stages.push({ stage: 'translation-validation', status: 'ran', engine: 'poly-ref', verdict: 'REFUSED', ms: performance.now() - t0, note: `${tv.mismatches.length} mismatches over ${tv.transitions} transitions` });
    notRun(mc, ['model-check', 'deadlock', ...laterStages(module, checked, machine)], 'translation validation refused the lowering (PL2501)');
    return;
  }
  mc.stages.push({ stage: 'translation-validation', status: 'ran', engine: 'poly-ref', verdict: 'CLEAN', ms: performance.now() - t0, note: `${tv.transitions} transitions and ${tv.propertyChecks} property evaluations agree` });

  mc.vacuous = vacuousRecords(ref.vacuous);

  // ── stage 2: polygraph model check ────────────────────────────────────
  t0 = performance.now();
  const outside = new Set(ref.graph.edges.filter((e) => e.outcome.kind !== 'state').map((e) => keyOf({ ctor: '', payload: e.outcome.state })));
  // S5: polygraph cannot stop at a state outside the instance. Its cap is poly-ref's count, plus the
  // out-of-instance states, plus one; the cap hit that follows is expected and already reported (PL3901, PL3102).
  const maxStates = outside.size ? ref.states + outside.size + 1 : Math.max(ref.states + 1, 2);
  const inv = await importArtefact(join(dir, 'invariants.mjs'));
  const contract = JSON.parse(readFileSync(join(dir, 'contract.json'), 'utf8'));
  const pg = polygraphCheck({ specModule: mod, contract, invariants: inv, maxStates });
  const stage2: Diagnostic[] = [];
  if (pg.error) throw new Error(`polygraph could not check the lowered module: ${pg.error}`);
  if (pg.nondeterministic) {
    mc.stages.push({ stage: 'model-check', status: 'ran', engine: `polygraph@${engines.polygraph}`, verdict: 'REFUSED', ms: performance.now() - t0, note: 'nondeterminism: two explorations differ' });
    throw Object.assign(new Error('polygraph found the lowered module nondeterministic (double pass)'), { nondeterministic: true });
  }
  if (!outside.size && pg.statesExplored !== ref.states) {
    stage2.push(diag('PL2501', { module: module.name, machine }, `polygraph explored ${pg.statesExplored} states of the lowered module and poly-ref ${ref.states}; with no state outside the instance they must agree`, { engine: `polygraph@${engines.polygraph}` }));
  }
  const at = { module: module.name, machine };
  // A flat key of the lowered module names a field of the source (PS9.1b).
  const fieldOf = (key: string) => lowered.layout.fields.find((l) => l.flat.includes(key))?.field ?? key;
  // Review finding 7: every polygraph finding is confirmed through poly-ref. It counts only if its
  // witness stays inside the checked instance (PS4.2); if the witness leaves the instance first, it is
  // a bound hit; if poly-ref disagrees inside the instance, the lowering is at fault (PL2501).
  for (const v of pg.violations) {
    const d = fromPolygraph(v, at, engines.polygraph, fieldOf);
    if (d.code === 'PL3001' || d.code === 'PL3002' || d.code === 'PL3003') {
      const named = v.kind === 'state' ? v.path[v.path.length - 1] : v.path[v.path.length - 2];
      if (named) d.stateDigest = stateDigestOf(ref, named.state);
    }
    if (v.kind !== 'state' && v.kind !== 'transition' && v.kind !== 'rejection') { stage2.push(d); continue; }
    const c = confirmWitness(ref, { kind: v.kind, property: v.invariant, path: v.path });
    if (c.status === 'confirmed') stage2.push(d);
    else if (c.status === 'outside') {
      stage2.push(diag('PL3901', at, `${v.invariant} is violated only on a path that leaves the checked instance at step ${c.step} (PS4.2a): a bound hit, not a finding`, { engine: d.engine, witness: d.witness }));
    } else {
      stage2.push(diag('PL2501', at, `polygraph reports ${v.invariant} violated, and poly-ref disagrees: ${c.reason} (addressed to the toolchain, not the author)`, { engine: d.engine, witness: d.witness }));
    }
  }
  const merged = mergeFindings(stage2, ref.findings, new Set(mc.instance.refOnly.map((r) => r.property)));
  // PS5.2a, PS4.4: a never's finding is reported with poly-ref's witness, the one judged for its environment: a
  // constrained one where any exists (review D-F1), else one marked environment: unconstrained, for a configuration to
  // confirm or rule out. polygraph's agreement on the property stays in its confirmation above.
  for (const [k, d] of merged.entries()) {
    if (d.code !== 'PL3002' || !d.property || !ref.model.nevers.has(d.property)) continue;
    const r = ref.findings.find((f) => f.code === 'PL3002' && f.property === d.property);
    if (r && d !== r) merged[k] = r;
  }
  STAGE2.set(mc, merged);
  mc.diagnostics.push(...merged);
  mc.stages.push({ stage: 'model-check', status: 'ran', engine: `polygraph@${engines.polygraph}`, verdict: verdictOf(merged), ms: performance.now() - t0, note: `${pg.statesExplored} states explored${pg.capHit ? `, cap ${maxStates} hit` : ''}` });

  // ── stage 2b: deadlock (PS5.6) ────────────────────────────────────────
  t0 = performance.now();
  const dead = ref.findings.filter((f) => f.code === 'PL3201');
  mc.diagnostics.push(...dead);
  mc.stages.push({ stage: 'deadlock', status: 'ran', engine: 'poly-ref', verdict: verdictOf(dead), ms: performance.now() - t0, note: ref.model.service ? 'service: exempt (PS1.7)' : `${ref.states} states` });

  // ── stage 2d: the flow rule (PS17.3, PS17.5, S301), poly-ref's, when the program declares a source ──
  if (ref.flowStates !== undefined) {
    const flow = ref.flowFindings ?? [];
    mc.diagnostics.push(...flow);
    mc.stages.push({ stage: 'flow', status: 'ran', engine: 'poly-ref', verdict: verdictOf(flow), ms: 0, note: `${ref.flowStates} states with their taints (PS17.3)` });
    if (ref.declassify) mc.declassify = ref.declassify;
  }

  // ── stage 2c: liveness (PS6) ──────────────────────────────────────────
  if (ref.model.liveness.length) {
    t0 = performance.now();
    const live = ref.findings.filter((f) => f.code === 'PL3301');
    mc.diagnostics.push(...live);
    mc.stages.push({ stage: 'liveness', status: 'ran', engine: 'poly-ref', verdict: verdictOf(live), ms: performance.now() - t0, note: `${ref.model.liveness.length} propert${ref.model.liveness.length === 1 ? 'y' : 'ies'} under weak fairness (PS6.4)` });
  }

  // PT14, S168: on an edit the language server stops here; the later stages run on save.
  if (opts.through === 2) {
    notRun(mc, laterStages(module, checked, machine).filter((st) => !mc.stages.some((s) => s.stage === st)), 'stages 3 and later run on save or on request (PT14)');
    return;
  }

  // ── stage 3: effects (PS5.4, S33) ─────────────────────────────────────
  if (lowered.files['effects.cjs']) await effectsStage(module, machine, mc, dir, contract, ref, engines);
  // S175: a workflow's machine is checked by these stages like any other. polyflow's admission no longer runs here: a
  // workflow runs on poly-runtime, each work order through the gate (S164, S173).

  // ── stage 3b: decisions (PD1.4d, S75) ─────────────────────────────────
  if (ref.model.decisions.size) {
    t0 = performance.now();
    const ungated = ref.findings.filter((f) => f.code === 'PL6201' || f.code === 'PL6203');
    mc.diagnostics.push(...ungated);
    mc.stages.push({ stage: 'decisions', status: 'ran', engine: 'poly-ref', verdict: verdictOf(ungated), ms: performance.now() - t0, note: `${ref.model.decisions.size} decision${ref.model.decisions.size === 1 ? '' : 's'}, each answer at each interval of its confidence and margin (PD1.4b); the completion step alone (S75)` });
  }

  // ── stage 4: attached children (PS7) ──────────────────────────────────
  if (checked.machines.get(machine)!.children.size) await compositionStage(module, checked, machine, mc, dir, opts, engines);
}

/**
 * Stage 4. poly-ref explores the joint machine of the parent and its attached children (PS7) and checks
 * the compose invariants and the doctrine classes (S47). polyrun's check-product explores the same joint
 * machine from the lowered artefacts; each of its findings is replayed through poly-ref's cascade and must
 * agree (PL2501 otherwise), and with no cap hit the two must count the same joint states. check-product
 * needs a compose invariant, so with none the stage is poly-ref's alone and says so (as S38 does). The
 * joint semantics rests on K1 to K3 (PS7.4) and K9 (S45), which the instance line lists.
 */
async function compositionStage(module: Module, checked: ReturnType<typeof checkModule>, machine: string, mc: MachineCheck, dir: string, opts: CheckOptions, engines: Record<string, string>): Promise<void> {
  const t0 = performance.now();
  const at = { module: module.name, machine };
  const engine = `polyrun@${engines.polygraph}`;
  const joint = checkJoint(opts.refModule ?? module, opts.refMachine ?? machine);
  // Review B3: K11 stays when the machine's actions take claims (PD5.5).
  mc.instance!.kernelAssumptions = ['K1', 'K2', 'K3', 'K7', 'K9', ...['K11', 'K17', 'K18'].filter((k) => mc.instance!.kernelAssumptions.includes(k))];
  mc.instance!.jointStates = joint.states;
  mc.vacuous.push(...vacuousRecords(joint.vacuous));
  const out: Diagnostic[] = [];
  const facts = checked.machines.get(machine)!;
  const hasCompose = facts.machine.items.some((i) => i.kind === 'Property' && i.form === 'compose');
  // S60: check-product runs the parent's mapper, and polyrun has no createInstance intent. A send it validates and
  // lets leave the joint machine (M3-2, polygraph 8.3.2).
  const missing = missingIntents(facts.machine);
  if (!hasCompose || missing.length) {
    out.push(...joint.findings);
    mc.diagnostics.push(...out);
    mc.instance!.compositionByRefOnly = true;
    mc.stages.push({ stage: 'composition', status: 'ran', engine: 'poly-ref', verdict: verdictOf(out), ms: performance.now() - t0, note: `${joint.states} joint states; ${missing.length ? missingText(missing) : 'no compose invariant'}, so polyrun check-product did not run` });
    return;
  }
  // Each child machine is lowered where the engines read it (S28: <module>.<Machine>).
  const root = join(resolve(opts.root ?? process.cwd()), '.poly', 'build');
  const ids = [...new Set([...facts.children.values()].map((c) => c.machine))];
  // S600 (PT7): a child is lowered for the product check with the same inputs as its own stages lower it.
  const childOpts = { ...(opts.isolation ? { isolation: opts.isolation } : {}), program: opts.uses, ...(opts.channels?.length ? { channels: opts.channels } : {}), ...(opts.providers ? { providers: opts.providers } : {}), ...(opts.routing ? { routing: opts.routing } : {}) };
  const refusedChild = ids.find((id) => !lowerMachine(module, checked, id.split('.').pop()!, childOpts).lowered);
  if (refusedChild) {
    // The child's own stages report its refusal; the joint check cannot run without its artefacts (review finding P5).
    mc.diagnostics.push(...joint.findings);
    mc.stages.push({ stage: 'composition', status: 'not-run', engine: '', reason: `the child machine ${refusedChild} was refused at lowering, so polyrun check-product cannot run; poly-ref's joint findings are listed` });
    return;
  }
  const children = ids.map((id) => {
    const name = id.split('.').pop()!;
    // Review D-F1: a child is lowered as its own stages lowered it, sandbox policy included.
    const { lowered } = lowerMachine(module, checked, name, childOpts);
    const cdir = join(root, id);
    rmSync(cdir, { recursive: true, force: true });
    mkdirSync(cdir, { recursive: true });
    for (const [f, text] of Object.entries(lowered!.files)) { mkdirSync(dirname(join(cdir, f)), { recursive: true }); writeFileSync(join(cdir, f), text); }
    return { machineId: id, module: join(cdir, 'next.cjs'), contract: join(cdir, 'contract.json') };
  });
  const r = await checkProduct({
    parent: { machineId: `${module.name}.${machine}`, module: join(dir, 'next.cjs'), contract: join(dir, 'contract.json'), mapper: join(dir, 'effects.cjs'), manifest: join(dir, 'effects.manifest.json') },
    children,
    invariants: byContent(dir, 'invariants.compose.mjs'),
    maxStates: joint.states + 1,
  });
  if (r.nondeterministic) throw Object.assign(new Error('polyrun check-product found the lowered machines nondeterministic (double pass)'), { nondeterministic: true });
  if (!r.capHit && !joint.capHit && r.statesExplored !== joint.states) {
    out.push(diag('PL2501', at, `polyrun check-product explored ${r.statesExplored} joint states and poly-ref ${joint.states}; with no cap hit they must agree (addressed to the toolchain, not the author)`, { engine }));
  }
  const confirmed = new Set<string>();
  for (const v of r.violations) {
    const replay = replayProduct(joint, facts.machine, v.path.slice(1).map((s) => s.stimulus!));
    if (typeof replay === 'string') { out.push(diag('PL2501', at, `polyrun check-product reports ${v.invariant}, and poly-ref cannot follow its path: ${replay} (addressed to the toolchain, not the author)`, { engine })); continue; }
    const code = productCode(v);
    if (code === 'PL2501') { out.push(diag('PL2501', at, `polyrun check-product reports ${v.invariant}${v.detail ? `: ${v.detail}` : ''}, which a poly program cannot reach unless its lowering lost something (S47; addressed to the toolchain, not the author)`, { engine })); continue; }
    const agrees = code === 'PL5001' ? replay.violates.has(v.invariant) : replay.doctrine.has(code);
    if (!agrees) { out.push(diag('PL2501', at, `polyrun check-product reports ${v.invariant}, and poly-ref's cascade does not (addressed to the toolchain, not the author)`, { engine })); continue; }
    confirmed.add(code === 'PL5001' ? `PL5001:${v.invariant}` : code);
  }
  for (const f of joint.findings) {
    const key = f.code === 'PL5001' ? `PL5001:${f.property}` : f.code;
    out.push(confirmed.has(key) ? { ...f, engine: `${f.engine}, ${engine}` } : f);
  }
  mc.diagnostics.push(...out);
  mc.stages.push({ stage: 'composition', status: 'ran', engine: `${engine}, poly-ref`, verdict: verdictOf(out), ms: performance.now() - t0, note: `${joint.states} joint states (polyrun ${r.statesExplored})`, notes: r.notes.length ? r.notes.map((n) => `polyrun: ${n}`) : undefined });

  /** The poly code of a check-product finding (S47). */
  function productCode(v: { invariant: string; kind: string; detail?: string }): string {
    if (v.kind === 'state' || v.kind === 'transition') return 'PL5001';
    if (v.kind === 'poison') return /exceeded depth/.test(v.detail ?? '') ? 'PL5201' : /no child with key/.test(v.detail ?? '') ? 'PL5104' : 'PL2501';
    if (v.invariant.startsWith('childkey-collision')) return 'PL5101';
    if (v.invariant.startsWith('unhandled-delivery')) return 'PL5102';
    return 'PL2501';
  }
}

/** Replays check-product's stimuli through poly-ref's cascade: the compose invariants violated at the end, and the doctrine the last step raises. */
function replayProduct(report: ReturnType<typeof checkJoint>, machine: A.Machine, stimuli: { target: string; action: string; data: unknown }[]): { violates: Set<string>; doctrine: Set<string> } | string {
  const g = report.graph;
  let j: Joint = g.states[0];
  let doctrine = new Set<string>();
  const stable = (v: unknown): string => (v === null || typeof v !== 'object' ? JSON.stringify(v) : Array.isArray(v) ? `[${v.map(stable).join(',')}]` : `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`);
  const childMachines = new Map([...g.states.flatMap((s) => s.children.map(([, c]) => [c.machine.id, c.machine] as const))]);
  for (const st of stimuli) {
    const target = st.target === 'parent' ? j.parent : j.children.find(([k]) => k === st.target)?.[1];
    if (!target) return `no instance ${st.target}`;
    const stim = stimuliAt(j).find((x) => x.target === st.target && x.action === st.action && stable(flattenData(x.data, x.action, target.machine)) === stable(st.data));
    if (!stim) return `${st.target}.${st.action} ${stable(st.data)} is not offered in that joint state`;
    const step = jointStep(j, stim, childMachines);
    doctrine = new Set(step.doctrine.map((d) => d.code));
    j = step.joint;
  }
  // PS7.3: each compose invariant, evaluated by poly-ref on the joint state polyrun's path reaches.
  const violates = new Set<string>();
  for (const p of machine.items) {
    if (p.kind !== 'Property' || p.form !== 'compose') continue;
    const env = { M: j.parent.machine, state: j.parent.state, data: {}, locals: new Map(), joint: { parent: j.parent.state, children: new Map(j.children.map(([k, c]) => [k, c.state])) } };
    if (evaluate(p.expr, env) !== true) violates.add(p.name);
  }
  return { violates, doctrine };
}

/**
 * Stage 3. polyrun's `check-effects` explores the lowered module with its effects mapper and evaluates the
 * path properties; every finding it reports is confirmed through poly-ref (review finding 7, extended to
 * polyrun in M1). poly-ref decides the same questions exactly, over every path of I with cycles, so its
 * findings stand where polyrun's simple-path exploration cannot see them. A disagreement inside the
 * instance is the toolchain's (PL2501).
 */
async function effectsStage(module: Module, machine: string, mc: MachineCheck, dir: string, contract: unknown, ref: MachineReport, engines: Record<string, string>): Promise<void> {
  const t0 = performance.now();
  const at = { module: module.name, machine };
  const engine = `polyrun@${engines.polygraph}`;
  const fromRef = ref.findings.filter((f) => f.code === 'PL4001' || f.code === 'PL4002');
  const hasPath = existsSync(join(dir, 'effect-invariants.mjs'));
  const missing = missingIntents(module.decls.find((d): d is A.Machine => d.kind === 'Machine' && d.name === machine));
  if (hasPath && missing.length) {
    // S60: check-effects would read the mapper's createInstance intents as an undeclared kind.
    mc.diagnostics.push(...fromRef);
    mc.stages.push({ stage: 'effects', status: 'ran', engine: 'poly-ref', verdict: verdictOf(fromRef), ms: performance.now() - t0, note: `${missingText(missing)}, so polyrun check-effects did not run; path properties and PL4002 decided by poly-ref alone` });
    mc.instance!.effectsByRefOnly = true;
    return;
  }
  if (!hasPath) {
    // S38: check-effects needs at least one path property, so PL4002 is poly-ref's alone.
    mc.diagnostics.push(...fromRef);
    mc.stages.push({ stage: 'effects', status: 'ran', engine: 'poly-ref', verdict: verdictOf(fromRef), ms: performance.now() - t0, note: 'no path property, so polyrun check-effects did not run; PL4002 decided by poly-ref alone (S38)' });
    mc.instance!.effectsByRefOnly = true;
    return;
  }
  const r = await checkEffects({
    module: join(dir, 'next.cjs'), mapper: join(dir, 'effects.cjs'), manifest: join(dir, 'effects.manifest.json'), invariants: byContent(dir, 'effect-invariants.mjs'),
    contract,
    // A simple path visits each state at most once, so the reachable states bound its length.
    maxDepth: Math.max(ref.states, 1),
  });
  const out: Diagnostic[] = [];
  const notes: string[] = [];
  // What polyrun confirmed, finding by finding: PL4001 by property, PL4002 by the action of its step.
  const agreed = new Set<string>();
  const pathNames = new Set(ref.model.pathProperties.map((p) => p.name));
  for (const v of r.violations) {
    if (v.invariant === 'cycle-edge-emits') {
      const more = (r.violationCounts[v.invariant] ?? 1) - 1;
      notes.push(`polyrun reports cycle-edge-emits at ${v.counterexample.join(', ')}${more > 0 ? ` (and ${more} more)` : ''}, emitting ${v.emitted.map((x) => x.kind).join(', ')}: a note, not a poly property; path properties are decided over every path, cycles included, by poly-ref (S39)`);
      continue;
    }
    const kind = v.invariant === 'identity-accept-emits' ? 'identity' : pathNames.has(v.invariant) && !v.detail ? 'path' : null;
    if (!kind) {
      out.push(diag('PL2501', at, `polyrun check-effects reports ${v.invariant}${v.detail ? `: ${v.detail}` : ''} at ${v.counterexample.join(', ')} (addressed to the toolchain, not the author)`, { engine }));
      continue;
    }
    const c = confirmEffectsWitness(ref, { kind, property: v.invariant, steps: v.counterexample });
    const code = kind === 'path' ? 'PL4001' : 'PL4002';
    // S599: a step that only sends is no emission by S63; both engines agree, and the agreement is a note.
    if (c.status === 'sends-only') { notes.push(`polyrun reports identity-accept-emits at ${v.counterexample.join(', ')}, a step whose only intents are sends: not counted (S63), confirmed by poly-ref`); continue; }
    if (c.status === 'disagrees') { out.push(diag('PL2501', at, `polyrun reports ${v.invariant} at ${v.counterexample.join(', ')}, and poly-ref disagrees: ${c.reason} (addressed to the toolchain, not the author)`, { engine })); continue; }
    if (c.status === 'outside') { out.push(diag('PL3901', at, `${v.invariant} is reported only on a path that leaves the checked instance at step ${c.step} (PS4.2a): a bound hit, not a finding`, { engine })); continue; }
    const lastStep = v.counterexample[v.counterexample.length - 1] ?? '';
    agreed.add(`${code}:${kind === 'path' ? v.invariant : lastStep.slice(0, lastStep.indexOf('('))}`);
  }
  // poly-ref's finding carries the shortest witness; polyrun's confirmed one says the engine agrees.
  for (const f of fromRef) {
    if (agreed.has(`${f.code}:${f.property}`)) { out.push({ ...f, engine: `${f.engine}, ${engine}` }); continue; }
    // polyrun keeps one example per finding kind, so another action's identity-accept-emits may stand
    // behind the one it printed; only no report at all, from an unbounded run, is a disagreement.
    const polyrunIdle = r.violations.some((v) => v.invariant === 'identity-accept-emits');
    if (f.code === 'PL4002' && !polyrunIdle && !r.bounded) out.push(diag('PL2501', at, `poly-ref finds ${f.property} emitting without a state change, and polyrun check-effects, which visits every reachable state, does not (addressed to the toolchain, not the author)`, { engine }));
    else if (f.code === 'PL4002') out.push({ ...f, message: `${f.message} (poly-ref: polyrun check-effects prints one identity-accept-emits example, for another action)` });
    // polyrun extends a path only by a step that changes the state, and only along simple paths, so a
    // violation that needs a repeated or a state-preserving step is poly-ref's to find.
    else out.push({ ...f, message: `${f.message} (poly-ref alone: polyrun check-effects explores simple paths and does not extend a path by a step that leaves the state unchanged)` });
  }
  mc.diagnostics.push(...out);
  const coverage = r.bounded ? 'bounded' : r.cyclesPruned ? `simple paths, ${r.cyclesPruned} cycle edges pruned` : 'exhaustive';
  mc.stages.push({ stage: 'effects', status: 'ran', engine: `${engine}, poly-ref`, verdict: verdictOf(out), ms: performance.now() - t0, note: `${r.pathsExplored} paths, ${r.statesSeen} states, ${coverage}`, notes });
}

/**
 * Stage 4b (architecture §5, PT7a). poly-ref explores the configuration's global states with every input and
 * every arrival order within its bounds (PS13) and checks its invariants, sends to none and stuck states. No
 * engine checks configurations, so the stage is poly-ref's alone (PA0.1). Liveness is listed as not run (M1-2).
 * A bound hit is INCONCLUSIVE, never CLEAN (PS13.5).
 */
function configurationStage(module: Module, decl: A.Configuration, refused: boolean, program?: Module[], original: Module = module, refProgram: Module[] | undefined = program, fault?: RefFault, goals: TypedGoal[] = []): ConfigCheck {
  const cc: ConfigCheck = { configuration: decl.name, stages: [], notRun: [], vacuous: [], diagnostics: [], verdict: 'CLEAN' };
  if (refused) {
    cc.stages.push({ stage: 'configuration', status: 'not-run', engine: '', reason: 'the program was refused at stage 0' });
    return cc;
  }
  const t0 = performance.now();
  // PS15: poly-ref reads the source as written, and generates a channel's configuration on its own.
  const r = checkConfiguration(original, decl.name, { program: refProgram, ...(fault ? { fault } : {}), ...(goals.length ? { goals } : {}) });
  cc.diagnostics.push(...r.findings);
  // PS13.10: a goal is reached or not; one not reached is PL5410, INCONCLUSIVE, and unknown when a bound cut the exploration.
  const bounded = r.capHit || r.findings.some((f) => f.code === 'PL5301' || f.code === 'PL5302' || f.code === 'PL3901');
  const unreached: Diagnostic[] = [];
  if (goals.length) {
    cc.goals = goals.map((g) => {
      const o = r.goals.find((x) => x.name === g.name)!;
      if (!o.reached) unreached.push(diag('PL5410', { module: module.name, node: decl.id }, bounded
        ? `goal ${g.name} is not reached in the global states explored, and the exploration hit a bound, so whether a path reaches it is unknown (PS13.10)`
        : `goal ${g.name} is reached by no path of ${decl.name}${g.path ? ` (${g.path})` : ''}: the paths the check covers do not include it (PS13.10)`, { property: g.name }));
      return { name: g.name, ...(g.path ? { path: g.path } : {}), reached: o.reached, ...(o.witness ? { witness: o.witness } : {}) };
    });
    cc.diagnostics.push(...unreached);
  }
  cc.vacuous = vacuousRecords(r.vacuous);
  cc.nevers = r.nevers;
  cc.neverInstances = r.neverInstances;
  const groups = new Map<string, { machine: string; n: number }>();
  for (const i of r.instances) {
    const key = i.group ?? i.name;
    groups.set(key, { machine: i.machine.name, n: (groups.get(key)?.n ?? 0) + 1 });
  }
  cc.instance = {
    instances: [...groups].map(([k, g]) => (r.instances.some((i) => i.group === k) ? `${k}[0..${g.n - 1}]: ${g.machine}` : `${k}: ${g.machine}`)),
    states: r.states,
    transitions: r.transitions,
    bounds: [`transit ≤ ${decl.bounds?.transit}`, ...(decl.bounds?.instances != null ? [`instances ≤ ${decl.bounds.instances}`] : [])],
    // PS13.7 rests on one step per message at its receiver (K4, K8), atomic single-writer steps (K1, K2) and the profile (K7).
    kernelAssumptions: ['K1', 'K2', 'K4', 'K7', 'K8'],
  };
  const missing = [...new Set(r.instances.flatMap((i) => missingIntents(module.decls.find((d): d is A.Machine => d.kind === 'Machine' && d.name === i.machine.name))))].sort().reverse();
  cc.stages.push({
    stage: 'configuration', status: 'ran', engine: 'poly-ref', verdict: verdictOf([...r.findings, ...unreached]), ms: performance.now() - t0,
    note: `${r.states} global states, ${r.transitions} global steps${r.liveness.length ? `; liveness under delivery fairness per message value (PS13.2b, PS14.2)` : ''}${r.flowStates !== undefined ? `; the flow rule over ${r.flowStates} global states with their taints (PS17.3)` : ''}`,
    notes: missing.length ? [`${missingText(missing)}: the configuration is checked from the semantics, and its machines do not run under polyrun until it has`] : undefined,
  });
  return cc;
}

/**
 * PS5.2a (S178): a machine's never finding whose witness is environment: unconstrained is ruled out when at least one
 * configuration of the module includes the machine, and every one that does checked the never on that machine's
 * instances to the end (no bound hit, no stage not run) and found it violated nowhere. It is then not counted, and is
 * listed under the machine's ruledOut. A configuration that finds it violated confirms it, and the finding stays.
 */
function ruleOut(report: CheckReport, module: Module, skipped: Set<string> = new Set()): void {
  for (const mc of report.machines) {
    const id = `${module.name}.${mc.machine}`;
    // PT14a: a configuration --config left out runs this machine, so its findings stay.
    if (skipped.has(mc.machine)) continue;
    for (const d of [...mc.diagnostics]) {
      if (d.code !== 'PL3002' || d.witness?.environment !== 'unconstrained' || !d.property) continue;
      const including = report.configurations.filter((c) => c.nevers?.some((n) => n.machine === id && n.property === d.property));
      if (!including.length) continue;
      const complete = (c: ConfigCheck) => c.stages.every((s) => s.status === 'ran') && !c.diagnostics.some((x) => x.severity === 'inconclusive' || x.severity === 'error');
      const clear = including.every((c) => complete(c) && c.nevers!.every((n) => n.machine !== id || n.property !== d.property || !n.violated));
      if (!clear) continue;
      mc.diagnostics.splice(mc.diagnostics.indexOf(d), 1);
      (mc.ruledOut ??= []).push({ property: d.property, configurations: including.map((c) => c.configuration), witness: d.witness });
      const own = STAGE2.get(mc);
      const stage = mc.stages.find((s) => s.stage === 'model-check');
      // Review D-F7: over what is left, so a second finding ruled out is not counted again.
      if (own && stage) stage.verdict = verdictOf(own.filter((x) => mc.diagnostics.includes(x)));
    }
  }
}

/** PT14a: what configurationReports is asked beyond the module: the configurations chosen, their goals, the cache. */
export interface ConfigurationAsk {
  configs?: string[];
  goals?: Map<string, TypedGoal[]>;
  cache?: string;
  /** The check's options, which the cache keys read. */
  keyOpts?: CheckOptions;
}

/** Each machine's attached and detached children, by name (PT14a). */
function spawnsOf(checked: ReturnType<typeof checkModule>): Spawns {
  return new Map([...checked.machines].map(([n, f]) => [n, [...[...f.children.values()].map((c) => c.machine), ...f.detached.values()]]));
}

/**
 * PT14a: the key of a configuration's result: the configuration in full, every machine its instances run or can spawn
 * in full, the rest of the module as for a machine, the options, and its goals.
 */
function configurationKey(module: Module, decl: A.Configuration, goals: TypedGoal[], opts: CheckOptions, extra: { program?: Module[]; original: Module; refProgram?: Module[] }): string | null {
  try {
    const full = closure(decl.instances.map((i) => i.machine[i.machine.length - 1]), opts.spawns ?? new Map());
    return cacheKey('configuration', {
      module: module.name,
      configuration: decl.name,
      program: programView([...(extra.refProgram ?? []), extra.original, ...(extra.program ?? []), module], module.name, { narrow: opts.narrow === true, full, configuration: decl.name }),
      options: keyOptions(opts),
      goals: goals.map((g) => ({ name: g.name, path: g.path ?? null, expr: digest(g.expr) })),
    });
  } catch { return null; }
}

/** Stage 4b for every configuration of a module; the first explorer throw stops the stage and is reported. */
export function configurationReports(module: Module, refused: boolean, program?: Module[], original: Module = module, refProgram: Module[] | undefined = program, fault?: RefFault, ask: ConfigurationAsk = {}): { configurations: ConfigCheck[]; error?: string } {
  const configurations: ConfigCheck[] = [];
  for (const d of module.decls) {
    if (d.kind !== 'Configuration') continue;
    if (ask.configs && !ask.configs.includes(d.name)) continue;
    const goals = ask.goals?.get(d.name) ?? [];
    try {
      const key = ask.cache && !refused ? configurationKey(module, d, goals, ask.keyOpts ?? {}, { program, original, refProgram }) : null;
      const hit = key ? readEntry<ConfigCheck>(ask.cache!, 'configuration', key) : null;
      if (hit && key) {
        const said = `from the cache, key ${key.slice(0, 19)}`;
        hit.stages = hit.stages.map((s) => ({ ...s, note: s.note ? `${s.note}; ${said}` : said }));
        configurations.push({ ...hit, cache: { key, hit: true } });
        continue;
      }
      const cc = configurationStage(module, d, refused, program, original, refProgram, fault, goals);
      if (key) {
        writeEntry(ask.cache!, 'configuration', key, JSON.parse(JSON.stringify(cc)));
        cc.cache = { key, hit: false };
      }
      configurations.push(cc);
    } catch (e) {
      return { configurations, error: `configuration ${d.name}: ${(e as Error).message}` };
    }
  }
  return { configurations };
}

/** The kernel intents for other instances a machine's handlers use: sendTo (S58) and createInstance (S60). */
function kernelIntents(decl: A.Machine | undefined): string[] {
  const found = new Set<string>();
  const walk = (body: A.Stmt[]): void => {
    for (const s of body) {
      if (s.kind === 'Intent' && s.op === 'send') found.add('sendTo');
      if (s.kind === 'Intent' && s.op === 'spawn' && s.modifier === 'detached') found.add('createInstance');
      if (s.kind === 'If') { walk(s.then); walk(s.else ?? []); }
      if (s.kind === 'Match') for (const a of s.arms) walk(a.body);
      if (s.kind === 'For') walk(s.body);
    }
  };
  for (const i of decl?.items ?? []) if (i.kind === 'Handler') walk(i.body);
  return [...found].sort().reverse();
}
/** Those polyrun does not have: none since polygraph 8.4.0, whose createInstance is E13 (S60); sendTo since 8.3.2 (M3-2, S89). */
const missingIntents = (decl: A.Machine | undefined): string[] => kernelIntents(decl).filter((n) => n !== 'sendTo' && n !== 'createInstance');
const missingText = (names: string[]) => `polyrun has no ${names.join(' or ')} intent yet (S60)`;

function fromPolygraph(v: PolygraphViolation, at: { module: string; machine: string }, version: string, fieldOf: (flatKey: string) => string): Diagnostic {
  const engine = `polygraph@${version}`;
  const trace = v.path.slice(1).map((step, i) => ({ pre: v.path[i].state, action: String(step.action), data: step.data, post: step.state, ...(step.rejected ? { verdict: `rejected(${step.reason})` } : {}) }));
  const witness = { id: '', length: trace.length, trace };
  const name = v.invariant;
  // Review finding 8: each diagnostic says which property or field it is about, as data.
  if (v.kind === 'state') {
    const auto = /^(domain|shape|bound):(.*)$/.exec(name);
    if (auto && auto[1] === 'bound') return diag('PL3901', at, `${auto[2]} leaves its check domain (polygraph)`, { engine, witness, field: fieldOf(auto[2]) });
    if (auto) return diag('PL3102', at, `${name} is violated: a value leaves its declared type`, { engine, witness, field: fieldOf(auto[2]) });
    return diag('PL3001', at, `invariant ${name} is violated in a reachable state`, { engine, witness, property: name });
  }
  if (v.kind === 'transition') return diag('PL3002', at, `step property ${name} is violated`, { engine, witness, property: name });
  if (v.kind === 'rejection') return diag('PL3003', at, `reject property ${name} is violated`, { engine, witness, property: name });
  return diag('PL2501', at, `polygraph: ${name}: ${v.detail ?? ''}`, { engine, witness });
}

const mergeKey = (d: Diagnostic) => `${d.code}:${d.property ?? d.field ?? '*'}`;

/**
 * Stage 2's findings: polygraph's (already confirmed through poly-ref), then poly-ref's for anything
 * polygraph did not report. poly-ref is authoritative inside Reach(I), which polygraph's cap may
 * truncate (S5). Results merge on (code, property or field), never on message text (finding 8).
 */
export function mergeFindings(fromPolygraph: Diagnostic[], fromRef: Diagnostic[], refOnly: Set<string> = new Set()): Diagnostic[] {
  const out = [...fromPolygraph];
  const have = new Set(out.map(mergeKey));
  for (const f of fromRef) {
    if (f.code === 'PL3201' || f.code === 'PL3301' || f.code === 'PL4001' || f.code === 'PL4002' || f.code === 'PL6201' || f.code === 'PL6203') continue; // stages 2b and 2c report deadlocks and liveness, stage 3 path properties
    if (have.has(mergeKey(f))) continue;
    // Finding 6: an escape or bound is kept per field, and poly-ref's exploration cap (no field) on its own.
    if (f.code === 'PL3003' && f.property && refOnly.has(f.property)) {
      out.push({ ...f, message: `${f.message} (poly-ref alone: the property names an action with no handler, which polygraph never takes, S35)` });
      have.add(mergeKey(f));
      continue;
    }
    const capped = f.code === 'PL3001' || f.code === 'PL3002' || f.code === 'PL3003';
    out.push(capped ? { ...f, message: `${f.message} (poly-ref; polygraph's exploration was capped at the bound)` } : f);
    have.add(mergeKey(f));
  }
  return out;
}

/**
 * S35: the reject properties that name an action with no handler. Such an action is not in the lowered
 * module, so polygraph never takes its step and cannot check the property on it; poly-ref, which explores
 * every action, decides it alone, and the verdict record says so.
 */
export function refOnlyProperties(module: Module, machine: string): { property: string; actions: string[] }[] {
  const decl = module.decls.find((d): d is A.Machine => d.kind === 'Machine' && d.name === machine);
  if (!decl) return [];
  const handled = new Set(decl.items.filter((i): i is A.Handler => i.kind === 'Handler').map((h) => h.action));
  const handlerless = new Set(decl.items.filter((i): i is A.Action => i.kind === 'Action' && !handled.has(i.name)).map((a) => a.name));
  const out: { property: string; actions: string[] }[] = [];
  for (const p of decl.items) {
    if (p.kind !== 'Property' || p.form !== 'reject') continue;
    const named = new Set<string>();
    const walk = (n: unknown): void => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) { n.forEach(walk); return; }
      const node = n as { kind?: string; name?: string };
      if (node.kind === 'Name' && node.name && handlerless.has(node.name)) named.add(node.name);
      for (const [k, v] of Object.entries(n)) if (k !== 'span') walk(v);
    };
    walk(p.expr);
    if (named.size) out.push({ property: p.name, actions: [...named].sort() });
  }
  return out;
}

function instanceRecord(ref: MachineReport, engines: Record<string, string>, refOnly: { property: string; actions: string[] }[] = []): InstanceRecord {
  const bounds = [...new Set(ref.findings.filter((f) => f.code === 'PL3901').map((f) => f.field ?? 'exploration cap'))];
  return {
    // PD5.1.3c: the principal representatives the verdict holds for, when the machine has any.
    domains: [...ref.instance.fields.map((f) => `${f.name} ∈ ${f.domain}`), ...ref.instance.params.map((p) => `${p.name} ∈ ${p.domain}`), ...(ref.instance.principals ? [`${ref.instance.principals} principal representatives (PD5.1.3c)`] : []), ...(ref.instance.contents ? [`${ref.instance.contents} content representatives and none (PS4.1f)`] : []), ...(ref.instance.keys ? [`${ref.instance.keys} key representatives and none (PS4.1g)`] : [])],
    states: ref.states,
    transitions: ref.transitions,
    bounds,
    // M0 checks one machine's relation: K7 (profile fidelity) is the kernel assumption its guarantee uses (PS10); K11
    // when the machine's actions take claims, which only the verifier vouches for (PD5.5, S110).
    kernelAssumptions: [...(ref.model.actions.some((a) => a.claims) ? ['K7', 'K11'] : ['K7']), ...ref.assumptions],
    engines,
    refOnly,
  };
}

/** S190: the files of the modules a report's check used, so that finish can record those whose types a build used. */
const usesFiles = new WeakMap<CheckReport, Map<string, string>>();
/** PS18.0, PT10e: the std modules a report's routes, budgets and credentials were instantiated from. */
const routingLibs = new WeakMap<CheckReport, Record<string, { file: string; digest: string }>>();
/**
 * PT12.3a (S591): every property of each machine, configuration and scope of the report, by name, kind and outcome.
 * A machine of a channel's conversation or a credential's Grant is found in the expanded program, by its last name.
 */
function attachProperties(report: CheckReport, module: Module): void {
  const program = programOf.get(report) ?? [module];
  const decls = (m: Module) => m.decls.filter((d): d is A.Machine => d.kind === 'Machine');
  const machineNamed = (name: string): A.Machine | undefined => {
    const own = decls(module).find((d) => d.name === name);
    if (own) return own;
    const last = name.slice(name.lastIndexOf('.') + 1);
    const home = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : null;
    const exact = home ? program.filter((m) => m.name === home) : [];
    const modules = home ? (exact.length ? exact : program.filter((m) => m.name.endsWith('.' + home))) : program;
    return modules.flatMap(decls).find((d) => d.name === last);
  };
  for (const m of report.machines) m.properties = machineProperties(machineNamed(m.machine), m);
  const configs = module.decls.filter((d): d is A.Configuration => d.kind === 'Configuration');
  for (const c of report.configurations) c.properties = configurationProperties(configs.find((d) => d.name === c.configuration), c, (path) => machineNamed(path.join('.')));
  const policies = module.decls.filter((d): d is A.Policy => d.kind === 'Policy');
  for (const p of report.policies) p.properties = scopeProperties(policies.filter((d) => d.scope === p.scope), p);
}

/** PT12.3a (S591): the program a report checked, expanded, where its machines' declarations are found. */
const programOf = new WeakMap<CheckReport, Module[]>();

function finish(report: CheckReport, module?: Module): CheckReport {
  // S190: the modules whose enums a machine's build uses, from each contract, with the file each was read from.
  for (const m of report.machines) {
    if (!m.buildDir || !existsSync(join(m.buildDir, 'contract.json'))) continue;
    const tm = (JSON.parse(readFileSync(join(m.buildDir, 'contract.json'), 'utf8')) as { typeModules?: Record<string, string> }).typeModules ?? {};
    for (const [mod, d] of Object.entries(tm)) {
      const file = usesFiles.get(report)?.get(mod);
      if (file) (report.typeModules ??= {})[mod] = { file, digest: d };
    }
  }
  const lib = routingLibs.get(report);
  if (lib && report.machines.some((m) => m.buildDir)) for (const [name, x] of Object.entries(lib)) (report.typeModules ??= {})[name] = x;
  // S69, S86: a witness id is the digest of { moduleDigest, subject, property, trace }, the subject being the
  // machine or configuration it is about, so the same trace in another version of the module, or in another
  // machine with the same defect, is another witness.
  if (module) {
    attachProperties(report, module);
    report.moduleDigest = digest(module);
    const scoped = [
      ...report.diagnostics.map((d) => ({ d, subject: d.at.machine ?? null })),
      ...report.machines.flatMap((m) => m.diagnostics.map((d) => ({ d, subject: m.machine }))),
      ...report.configurations.flatMap((c) => c.diagnostics.map((d) => ({ d, subject: c.configuration }))),
      ...report.policies.flatMap((p) => p.diagnostics.map((d) => ({ d, subject: `policy:${p.scope}` }))),
    ];
    for (const { d, subject } of scoped) {
      // Ruling after the M2 review: a witness no exported test can judge yet is marked, and its export refused.
      if (d.witness && !exportable(d.code, report.configurations.some((c) => c.configuration === subject && c.diagnostics.includes(d)))) d.testExport = 'no test export until M4';
      if (d.witness) d.witness.id = 'sha256:' + sha256Hex(canonicalize({ moduleDigest: report.moduleDigest, subject, property: d.property ?? d.code, trace: d.witness.trace }));
    }
    // S70: fixes are computed on the module this report checked; their ids carry its digest (S69). Since M3-3 an
    // embedded module is offered the same fixes, which applyFix splices into its text.
    attachFixes([
      ...report.diagnostics.map((d) => ({ d, machine: d.at.machine ?? null })),
      ...report.machines.flatMap((m) => m.diagnostics.map((d) => ({ d, machine: m.machine }))),
      ...report.configurations.flatMap((c) => c.diagnostics.map((d) => ({ d, machine: null }))),
    ], module, report.moduleDigest);
  }
  // Engine diagnostics carry no source position. One that names a node (a property, a handler) points at
  // that node's line; any other points at the machine's declaration (display only, PT12.1).
  const spans = new Map<string, { line: number; col: number }>();
  const index = (x: unknown): void => {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) { x.forEach(index); return; }
    const n = x as { id?: string; span?: { line: number; col: number } };
    if (n.id && n.span) spans.set(n.id, n.span);
    for (const [k, v] of Object.entries(x)) if (k !== 'span') index(v);
  };
  if (module) index(module.decls);
  for (const m of report.machines) {
    const decl = module?.decls.find((d) => d.kind === 'Machine' && d.name === m.machine);
    for (const d of m.diagnostics) {
      if (d.at.line !== undefined) continue;
      // polygraph names a property but no node: the property's declaration is the place.
      const prop = d.property ? decl?.kind === 'Machine' ? decl.items.find((i) => i.kind === 'Property' && i.name === d.property) : undefined : undefined;
      const span = (d.at.node && spans.get(d.at.node)) || prop?.span || decl?.span;
      // Diagnostics of one stage can share their `at` object, so each gets its own copy.
      if (span) d.at = { ...d.at, line: span.line, col: span.col };
    }
  }
  for (const c of report.configurations) {
    const decl = module?.decls.find((d): d is A.Configuration => d.kind === 'Configuration' && d.name === c.configuration);
    for (const d of c.diagnostics) {
      if (d.at.line !== undefined) continue;
      const span = (d.at.node && spans.get(d.at.node)) || decl?.span;
      if (span) d.at = { ...d.at, line: span.line, col: span.col };
    }
  }
  // A property not run keeps the verdict from CLEAN: INCONCLUSIVE at best, FINDINGS if a safety check failed (M1-2).
  for (const m of report.machines) m.verdict = fold([verdictOf(m.diagnostics), ...m.stages.filter((s) => s.verdict).map((s) => s.verdict!), ...(m.notRun.length || m.vacuous.length ? ['INCONCLUSIVE' as Verdict] : [])]);
  // Review A-F7 (M8b): a configuration whose check did not run (the program refused at stage 0) is INCONCLUSIVE, as
  // a policy scope is; its one stage carries no verdict, so the fold above would read CLEAN.
  for (const c of report.configurations) c.verdict = fold([verdictOf(c.diagnostics), ...c.stages.filter((s) => s.verdict).map((s) => s.verdict!), ...(c.notRun.length || c.vacuous.length || c.stages.some((s) => s.status === 'not-run') ? ['INCONCLUSIVE' as Verdict] : [])]);
  // PT8: a policy scope folds like a machine: its diagnostics, its stages, and anything not run or vacuous.
  for (const p of report.policies) {
    if (p.verdict === 'INCONCLUSIVE' && p.stages.every((s) => s.status === 'not-run')) continue;
    p.verdict = fold([verdictOf(p.diagnostics), ...p.stages.filter((s) => s.verdict).map((s) => s.verdict!), ...(p.notRun.length || p.vacuous.length || p.stages.some((s) => s.status === 'not-run') ? ['INCONCLUSIVE' as Verdict] : [])]);
  }
  const v = fold([verdictOf(report.diagnostics), ...report.machines.map((m) => m.verdict), ...report.configurations.map((c) => c.verdict), ...report.policies.map((p) => p.verdict)]);
  report.verdict = v;
  report.exit = EXIT_CODES[v];
  return report;
}


// ── project mode (PT1.2, decision M1-6) ────────────────────────────────────

export interface ProjectReport {
  project: string;
  name: string;
  files: CheckReport[];
  /** PT34.2, S586: the risk warnings of a project that opts in (PT12.3a); absent in one that has not. */
  warnings?: RiskWarning[];
  /** PT28.1d, PT10h: the host check, when --host named a tsconfig; null otherwise. */
  host?: HostCheck | null;
  /**
   * S72: the handler lint (PT6.5), or not run, and why. S142: it runs over the files poly.json names and every file
   * they reach through relative imports, read once; admission certifies these digests.
   */
  handlers: {
    status: 'ran'; files: number; diagnostics: Diagnostic[];
    roots: string[]; digests: Record<string, string>; packages: string[]; packageFiles: Record<string, string>; packageUnresolved: string[]; lockfile: { path: string; digest: string } | null;
  } | { status: 'not-run'; reason: string } | null;
  verdict: CheckReport['verdict'];
  exit: number;
}

/**
 * `poly check <dir>`: every module the manifest names, each through the whole
 * pipeline. The build goes under the project directory unless --root says
 * otherwise (PT1.5). The project verdict is the fold of the files' verdicts;
 * an error or a nondeterminism in any file decides it.
 */
/**
 * S41: polyrun keys handlers by kind across the whole deployment, so effects of one kind must agree across
 * the project's modules. A disagreement is reported in the later file and refuses it.
 */
export function projectKindConflicts(reports: CheckReport[]): void {
  const first = new Map<string, { report: CheckReport; k: NonNullable<CheckReport['effectKinds']>[number] }>();
  for (const report of reports) {
    for (const k of report.effectKinds ?? []) {
      const seen = first.get(k.kind);
      if (!seen) { first.set(k.kind, { report, k }); continue; }
      if (seen.report === report || seen.k.signature === k.signature) continue;
      report.diagnostics.push(diag('PL1002', { module: report.module ?? undefined, line: k.line, col: k.col }, `effect ${k.effect} has kind "${k.kind}", which ${seen.report.module}.${seen.k.effect} declares with a different payload, completions or class (S41)`));
      refold(report);
    }
  }
}

/** Folds a report again after a project-level diagnostic; an ERROR or a NONDETERMINISM stands (review finding P4). */
function refold(report: CheckReport): void {
  if (report.verdict === 'ERROR' || report.verdict === 'NONDETERMINISM') return;
  // PT12.3 (finding 30): parse-type reads REFUSED when the file's report holds an error, and the project's own errors
  // (PL1002, PL6803) arrive after the file's stages ran; read the stage again so it never stays CLEAN beside them.
  if (report.diagnostics.some((d) => d.severity === 'error')) for (const m of report.machines) for (const s of m.stages) if (s.stage === 'parse-type' && s.status === 'ran') s.verdict = 'REFUSED';
  finish(report);
}

export async function checkProject(dir: string, opts: CheckOptions = {}): Promise<ProjectReport> {
  const { manifest, files, handlers: handlerFiles } = loadProject(dir);
  const reports: CheckReport[] = [];
  // PT8: policies govern the whole project, so every module is read first and given to each file's policy stage.
  const program: Module[] = [];
  const programFiles: { file: string; module: Module }[] = [];
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    const m = (f.endsWith('.ts') ? readEmbedded(text, f) : parse(text)).module;
    if (m) { program.push(m); programFiles.push({ file: f, module: m }); }
  }
  // PT34.2, S586: an exposure id that is not a MIT subdomain refuses the project, as an error of its manifest (PL6507).
  const risky = optsIn(manifest, program);
  if (manifest.exposure) { let c: Catalogs | null = null; checkExposure(manifest, () => (c ??= loadCatalogs(opts.std ?? STD)), join(dir, 'poly.json')); }
  for (const f of files) reports.push(await checkFile(f, { root: opts.root ?? dir, program, programFiles, ...(manifest.isolation ? { isolation: manifest.isolation } : {}), ...(opts.std ? { std: opts.std } : {}), ...(opts.cache ? { cache: opts.cache } : {}) }));
  // PT8.2: a scope's policies lower to one document, so they live in one module.
  const scopes = new Map<string, CheckReport>();
  for (const report of reports) {
    for (const p of report.policies) {
      const prev = scopes.get(p.scope);
      if (prev && prev !== report) { report.diagnostics.push(diag('PL1002', { module: report.module ?? undefined, line: 1, col: 1 }, `scope "${p.scope}" also has policies in ${prev.file}; a scope's policies lower to one document, so they are declared in one module (PT8.2)`)); refold(report); }
      else scopes.set(p.scope, report);
    }
  }
  projectKindConflicts(reports);
  // PT1.3, PT1.5: a module is named once in a project; two modules of one name would share their build
  // directory and their machine ids (review finding P3).
  const named = new Map<string, CheckReport>();
  for (const report of reports) {
    if (!report.module) continue;
    const prev = named.get(report.module);
    if (!prev) { named.set(report.module, report); continue; }
    report.diagnostics.push(diag('PL1002', { module: report.module, line: 1, col: 1 }, `module ${report.module} is also declared in ${prev.file}; a project names each module once (PT1.3)`));
    refold(report);
  }
  // Review A-F4, A-F5: a project's workflows are one polyflow library (.poly/build/workflows), which names a workflow by
  // its directory and refuses one effect kind mapped two ways: a name is used once in a project, and a kind maps one way.
  const workflowNamed = new Map<string, string>();
  const kindMapped = new Map<string, { w: string; spec: string }>();
  for (const m of program) {
    const report = reports.find((r) => r.module === m.name);
    if (!report) continue;
    for (const d of m.decls) {
      if (d.kind !== 'Workflow') continue;
      const prev = workflowNamed.get(d.name);
      if (prev && prev !== m.name) { report.diagnostics.push(diag('PL1002', { module: m.name, node: d.id, line: d.span?.line, col: d.span?.col }, `workflow ${d.name} is also declared in module ${prev}; polyflow names a workflow by its directory, so a project names each workflow once (PT10)`)); refold(report); }
      else workflowNamed.set(d.name, m.name);
      for (const t of d.tools) {
        const spec = JSON.stringify([t.tool, t.target, t.why]);
        const first = kindMapped.get(t.effect);
        if (!first) { kindMapped.set(t.effect, { w: `${m.name}.${d.name}`, spec }); continue; }
        if (first.spec !== spec && !first.w.startsWith(`${m.name}.`)) { report.diagnostics.push(diag('PL6803', { module: m.name, node: t.id, line: t.span?.line, col: t.span?.col }, `workflow ${d.name}: "${t.effect}" is mapped to another tool, target or reason than in workflow ${first.w}, and polyflow refuses a library that maps one kind two ways (S166)`)); refold(report); }
      }
    }
  }
  // S72, PT6.5: the handler lint. A violation is not admitted (REFUSED); a project with effects and no handlers
  // field lists the lint as not run, never as clean.
  const hasEffects = reports.some((r) => (r.effectKinds ?? []).length > 0);
  let handlers: ProjectReport['handlers'] = null;
  if (handlerFiles) {
    const c = handlerClosure(dir, handlerFiles);
    handlers = { status: 'ran', files: c.bytes.size, diagnostics: c.diagnostics, roots: c.roots, digests: c.digests, packages: c.packages, packageFiles: c.packageFiles, packageUnresolved: c.packageUnresolved, lockfile: c.lockfile };
  }
  else if (hasEffects) handlers = { status: 'not-run', reason: 'the project has effects, and poly.json names no handlers (S72)' };
  const lintVerdict: Verdict[] = handlers?.status === 'ran' ? [verdictOf(handlers.diagnostics)] : [];
  // PT28.1d, S312: the host check runs after the check wrote the declarations; one that cannot run is not clean.
  const host = opts.host ? await checkHost(opts.host) : null;
  const hostVerdict: Verdict[] = host ? [host.status === 'ran' ? verdictOf(host.diagnostics) : 'INCONCLUSIVE'] : [];
  const special = reports.find((r) => r.verdict === 'ERROR') ?? reports.find((r) => r.verdict === 'NONDETERMINISM');
  const verdict = special ? special.verdict : fold([...reports.map((r) => r.verdict as Verdict), ...lintVerdict, ...hostVerdict]);
  // PT34.2: beside the verdict, never in it.
  const warnings = risky ? riskWarnings(manifest, program) : [];
  return { project: dir, name: manifest.name, files: reports, handlers, host, verdict, exit: special ? special.exit : EXIT_CODES[verdict as Verdict], ...(warnings.length ? { warnings } : {}) };
}
