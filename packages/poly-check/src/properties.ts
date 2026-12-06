// PT12.3a, S591: every property a verdict checked, listed by name, kind and outcome, so that a CLEAN says what it
// covers. The listing reads the report's own records (findings, vacuous, notRun, ruledOut, stages) and changes no
// verdict (amendment 2): a property no stage checks is shown not-run, as the standing rule shows a check not run.
import type * as A from '@poly/core';

export type PropertyKind = 'invariant' | 'step' | 'reject' | 'path' | 'compose' | 'never' | 'liveness' | 'policy-never';
export type PropertyOutcome = 'held' | 'finding' | 'vacuous' | 'not-run' | 'ruled-out';
export interface PropertyEntry { name: string; kind: PropertyKind; outcome: PropertyOutcome; code?: string; reason?: string }

interface Unit {
  diagnostics: { code: string; severity: string; property?: string }[];
  vacuous: { property: string }[];
  notRun: { property: string; reason: string }[];
  stages: { stage: string; status: 'ran' | 'not-run'; verdict?: string; reason?: string }[];
  ruledOut?: { property: string }[];
  /** PS5.2a, PS15.5: the instance never statements a configuration checked on its global steps, its expansion's included. */
  nevers?: { instance: string; property: string }[];
}

/** The stage of a machine that checks each kind (PT12.2's stages). */
const MACHINE_STAGE: Record<string, string> = { invariant: 'model-check', step: 'model-check', reject: 'model-check', never: 'model-check', path: 'effects', compose: 'composition', liveness: 'liveness' };

/** One property's outcome from the unit's records, in the order PT12.3a states them. */
function outcomeOf(unit: Unit, name: string, stage: string, absent: string): Pick<PropertyEntry, 'outcome' | 'code' | 'reason'> {
  if (unit.ruledOut?.some((r) => r.property === name)) return { outcome: 'ruled-out' };
  const finding = unit.diagnostics.find((d) => d.severity === 'finding' && d.property === name);
  if (finding) return { outcome: 'finding', code: finding.code };
  const listed = unit.notRun.find((n) => n.property === name);
  if (listed) return { outcome: 'not-run', reason: listed.reason };
  if (unit.vacuous.some((v) => v.property === name)) return { outcome: 'vacuous' };
  const s = unit.stages.find((x) => x.stage === stage);
  if (!s) return { outcome: 'not-run', reason: absent };
  if (s.status === 'not-run') return { outcome: 'not-run', reason: s.reason ?? `the ${stage} stage did not run` };
  // A stage that stopped at its bound did not run to the end (PL3901): no violation was found, and none is claimed.
  if (s.verdict === 'INCONCLUSIVE') return { outcome: 'not-run', reason: `the ${stage} stage did not run to the end` };
  // No silent clean (review of S591): a stage that ended REFUSED or ERROR checked nothing to the end either.
  if (s.verdict === 'REFUSED' || s.verdict === 'ERROR') return { outcome: 'not-run', reason: `the ${stage} stage ended ${s.verdict}` };
  return { outcome: 'held' };
}

/** A machine's properties, in the order of its source. */
export function machineProperties(decl: A.Machine | undefined, unit: Unit): PropertyEntry[] {
  if (!decl) return [];
  const out: PropertyEntry[] = [];
  for (const it of decl.items) {
    if (it.kind !== 'Property' && it.kind !== 'NeverEmit' && it.kind !== 'Liveness') continue;
    const kind: PropertyKind = it.kind === 'NeverEmit' ? 'never' : it.kind === 'Liveness' ? 'liveness' : it.form;
    const absent = kind === 'compose' ? 'the machine has no attached child' : `no ${MACHINE_STAGE[kind]} stage checked it`;
    out.push({ name: it.name, kind, ...outcomeOf(unit, it.name, MACHINE_STAGE[kind], absent) });
  }
  return out;
}

/** A configuration's own properties in the order of its source, then each instance's never statements (PT12.3a). */
export function configurationProperties(decl: A.Configuration | undefined, unit: Unit, machineNamed: (path: string[]) => A.Machine | undefined): PropertyEntry[] {
  const out: PropertyEntry[] = [];
  // The never statements the configuration checked, as its exploration names them: a channel's configuration and the
  // conversations PS15.5 adds to a declared one included, and those left to another configuration not (review of S591).
  const instanceNevers = (): PropertyEntry[] => [...new Set((unit.nevers ?? []).map((n) => `${n.instance}.${n.property}`))]
    .map((name) => ({ name, kind: 'never' as const, ...outcomeOf(unit, name, 'configuration', 'no configuration stage checked it') }));
  if (!decl) return unit.nevers ? instanceNevers() : [];
  for (const p of decl.properties) {
    const kind: PropertyKind = p.kind === 'Liveness' ? 'liveness' : p.form;
    out.push({ name: p.name, kind, ...outcomeOf(unit, p.name, 'configuration', 'no configuration stage checked it') });
  }
  if (unit.nevers) return [...out, ...instanceNevers()];
  for (const inst of decl.instances) {
    const m = machineNamed(inst.machine);
    if (!m) continue;
    const names = inst.count === null ? [inst.name] : Array.from({ length: inst.count }, (_, i) => `${inst.name}[${i}]`);
    for (const n of names) for (const it of m.items) {
      if (it.kind !== 'NeverEmit') continue;
      const name = `${n}.${it.name}`;
      out.push({ name, kind: 'never', ...outcomeOf(unit, name, 'configuration', 'no configuration stage checked it') });
    }
  }
  return out;
}

/** A scope's policy never statements, in the order of the source that declares the scope's policies. */
export function scopeProperties(policies: A.Policy[], unit: Unit): PropertyEntry[] {
  const out: PropertyEntry[] = [];
  for (const p of policies) for (const it of p.items) {
    if (it.kind !== 'Never') continue;
    const name = `${p.name}.${it.name}`;
    out.push({ name, kind: 'policy-never', ...outcomeOf(unit, name, 'never', 'no never stage checked it') });
  }
  return out;
}

/** PT12.3a: the line printed for a property, under its unit's stage line. */
export const propertyLine = (p: PropertyEntry): string => `  property  ${p.name}  ${p.kind}  ${p.outcome}${p.outcome === 'finding' ? ` ${p.code}` : ''}${p.outcome === 'not-run' ? `, ${p.reason}` : ''}`;
