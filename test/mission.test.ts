import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import {
  ACTION_EXECUTED,
  recordAction,
} from '../core/action';
import type { ConsumerDecision } from '../core/stream';
import { DECISION_CONTRACT } from '../core/stream';
import {
  MISSION_CONTRACT,
  STEP_ACTION,
  STEP_MODEL_CALL,
  STEP_TOOL_CALL,
  buildMission,
  canonicalLines,
  sealMission,
} from '../core/mission';
import { COMPARISON_CONTRACT, comparePasses } from '../core/compare';

const decisionSatisfaite: ConsumerDecision = {
  decisionContract: DECISION_CONTRACT,
  outcome: 'satisfied',
  satisfiedBy: { sequence: 1, requestId: 'req-1' },
} as unknown as ConsumerDecision;

function missionDeReference(overrides: { attestation?: string | null } = {}) {
  const action = recordAction(decisionSatisfaite, {
    kind: 'issue_refund',
    status: ACTION_EXECUTED,
    attestedByRequestId: overrides.attestation === undefined ? 'req-2' : overrides.attestation,
  });
  return buildMission(
    'mission-demo-1',
    [
      { kind: STEP_MODEL_CALL, name: 'classify_intent', requestId: 'req-1', at: '2026-12-28T09:00:00Z' },
      { kind: STEP_TOOL_CALL, name: 'lookup_customer', at: '2026-12-28T09:00:01Z' },
      { kind: STEP_ACTION, name: 'issue_refund', requestId: 'req-2', action, at: '2026-12-28T09:00:02Z' },
    ],
    {
      agent: 'billing-agent',
      session: 'conversation-1',
      startedAt: '2026-12-28T09:00:00Z',
      endedAt: '2026-12-28T09:00:03Z',
      measurementVersions: ['3.8.0'],
    },
  );
}

// ------------------------------------------------------------- manifeste ---

test('le manifeste groupe les recus distincts, dans l ordre de premiere apparition', () => {
  const m = missionDeReference();
  assert.equal(m.missionContract, MISSION_CONTRACT);
  assert.deepEqual([...m.receipts], ['req-1', 'req-2']);
  assert.equal(m.counts.receipts, 2);
  assert.equal(m.counts.steps, 3);
  assert.equal(m.counts.measured, 2);
});

test('🔴 succeeded vaut TOUJOURS null, et la phrase le dit', () => {
  const m = missionDeReference();
  assert.equal(m.succeeded, null);
  assert.match(m.succeededMeans, /ne dit PAS que la mission a reussi/);
  assert.match(m.succeededMeans, /recu signe atteste/);
});

test('une action executee ET attestee est comptee comme attestee', () => {
  const m = missionDeReference();
  assert.equal(m.counts.attested, 1);
  assert.equal(m.counts.declaredNotAttested, 0);
});

test('🔴 une action declaree executee SANS attestation est comptee comme telle', () => {
  const m = missionDeReference({ attestation: null });
  assert.equal(m.counts.attested, 0);
  assert.equal(m.counts.declaredNotAttested, 1);
  const etape = m.steps.find((s) => s.kind === STEP_ACTION);
  // recordAction a deja degrade : le manifeste RESTITUE, il ne refait pas.
  assert.equal(etape?.actionStatus, 'attempted');
  assert.equal(etape?.actionClaimedStatus, ACTION_EXECUTED);
  assert.match(String(etape?.actionDowngradedBecause), /sans attestation|SANS attestation/i);
  assert.ok(m.whatIsMissing.includes('attestation'));
});

test('un identifiant de mission vide est refuse, et rien n est invente', () => {
  assert.throws(() => buildMission('   ', []), /missionId est obligatoire/);
});

test('whatIsMissing nomme ce qui manque pour comparer', () => {
  const nu = buildMission('m', []);
  for (const attendu of ['steps', 'receipts', 'agent', 'session', 'startedAt/endedAt', 'measurementVersions']) {
    assert.ok(nu.whatIsMissing.includes(attendu), `manque ${attendu}`);
  }
});

test('les versions de mesure sont dedupliquees, triees, et les vides ecartees', () => {
  const m = buildMission('m', [], { measurementVersions: ['3.8.0', ' ', '3.8.0', '3.5.0'] });
  assert.deepEqual([...m.measurementVersions], ['3.5.0', '3.8.0']);
});

// ------------------------------------------------------------- empreinte ---

test('les lignes canoniques sont deterministes et portent la non-reussite', () => {
  const a = canonicalLines(missionDeReference());
  const b = canonicalLines(missionDeReference());
  assert.deepEqual([...a], [...b]);
  assert.ok(a.includes('succeeded\tnull'));
});

test('🔴 le hachage est INJECTE : core/ ne depend de rien', () => {
  const sha = (contenu: string) => createHash('sha256').update(contenu).digest('hex');
  const scelle = sealMission(missionDeReference(), sha);
  assert.equal(scelle.integrity.algorithm, 'sha256');
  assert.match(scelle.integrity.digest, /^[0-9a-f]{64}$/);
  assert.equal(scelle.integrity.lines, canonicalLines(missionDeReference()).length);
  assert.match(scelle.integrity.digestMeans, /n atteste NI le contenu/);
});

test('une etape de plus change l empreinte', () => {
  const sha = (contenu: string) => createHash('sha256').update(contenu).digest('hex');
  const une = sealMission(missionDeReference(), sha).integrity.digest;
  const autre = sealMission(
    buildMission('mission-demo-1', [{ kind: STEP_MODEL_CALL, name: 'x', requestId: 'req-9' }], {
      measurementVersions: ['3.8.0'],
    }),
    sha,
  ).integrity.digest;
  assert.notEqual(une, autre);
});

// ------------------------------------------------------------ comparateur --

test('deux passes identiques se comparent, et aucun changement est un RESULTAT', () => {
  const c = comparePasses([missionDeReference(), missionDeReference()]);
  assert.equal(c.comparisonContract, COMPARISON_CONTRACT);
  assert.equal(c.comparable, true);
  assert.deepEqual([...c.changes], []);
  assert.deepEqual([...c.countsChanged], []);
  assert.deepEqual([...c.measurementVersions], ['3.8.0']);
});

test('une attestation perdue entre deux passes est nommee, champ par champ', () => {
  const c = comparePasses([missionDeReference(), missionDeReference({ attestation: null })]);
  assert.equal(c.comparable, true);
  const champs = c.changes.map((ch) => ch.field);
  assert.ok(champs.includes('attested'));
  assert.ok(champs.includes('actionStatus'));
  assert.ok(c.countsChanged.some((l) => l.startsWith('attested:')));
  assert.ok(c.countsChanged.some((l) => l.startsWith('declaredNotAttested:')));
});

test('🔴 une seule passe n est pas une comparaison', () => {
  const c = comparePasses([missionDeReference()]);
  assert.equal(c.comparable, false);
  assert.equal(c.refusedBecause, 'fewer_than_two_passes');
});

test('🔴 deux measurement_version differentes : la comparaison est REFUSEE', () => {
  const a = buildMission('m', [{ kind: STEP_MODEL_CALL, name: 'x' }], {
    measurementVersions: ['3.8.0'],
  });
  const b = buildMission('m', [{ kind: STEP_MODEL_CALL, name: 'x' }], {
    measurementVersions: ['3.5.0'],
  });
  const c = comparePasses([a, b]);
  assert.equal(c.comparable, false);
  assert.equal(c.refusedBecause, 'measurement_versions_differ');
  assert.match(String(c.reason), /ne sont pas comparables/);
  assert.deepEqual([...c.changes], []);
});

test('🔴 deux missions differentes ne se comparent pas', () => {
  const a = buildMission('m-1', [{ kind: STEP_MODEL_CALL, name: 'x' }], { measurementVersions: ['3.8.0'] });
  const b = buildMission('m-2', [{ kind: STEP_MODEL_CALL, name: 'x' }], { measurementVersions: ['3.8.0'] });
  assert.equal(comparePasses([a, b]).refusedBecause, 'mission_ids_differ');
});

test('🔴 des etapes qui ne s alignent pas sont refusees, pas comparees par position', () => {
  const a = buildMission('m', [{ kind: STEP_MODEL_CALL, name: 'un' }], { measurementVersions: ['3.8.0'] });
  const b = buildMission('m', [{ kind: STEP_MODEL_CALL, name: 'deux' }], { measurementVersions: ['3.8.0'] });
  assert.equal(comparePasses([a, b]).refusedBecause, 'steps_do_not_align');
});

test('🔴 aucune passe n est declaree meilleure', () => {
  const c = comparePasses([missionDeReference(), missionDeReference({ attestation: null })]);
  assert.equal(c.betterPass, null);
  assert.match(c.betterPassMeans, /appartient au consommateur/);
});

test('aucun manifeste ni comparaison ne porte de cle ni de contenu de prompt', () => {
  const blob = JSON.stringify([missionDeReference(), comparePasses([missionDeReference(), missionDeReference()])]);
  assert.ok(!blob.includes('ct_live_'));
  assert.ok(!blob.includes('fks_'));
});
