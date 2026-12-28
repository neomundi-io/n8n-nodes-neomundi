/**
 * `P0-1` — le MANIFESTE DE MISSION, et il est entierement cote client.
 *
 * ## 🔴 Pourquoi cet objet existe, et pourquoi il ne touche pas le serveur
 *
 * Mesure de l'audit `MESURE-AGENTIQUE-AUDIT-20261228` : il n'existe **aucune
 * clef de groupement cote serveur**. Chaque surface de verification est clefee
 * par UN SEUL identifiant -- `rgc/verify/{request_id}`,
 * `rgc/contracts/{request_id}`, `audit/verify/{audit_trail_id}` -- et il
 * n'existe aucune route de liste. `audit.trace_id` ne peut pas en tenir lieu :
 * le SDK le documente `trace-{request_id[:8]}`, « non unique par
 * construction ». Et le serveur **ne conserve pas** le `client_trace_id`.
 *
 * Donc l'index d'une mission ne peut vivre que chez le consommateur. Ce module
 * est cet index, et **rien d'autre** :
 *
 *   - il n'ouvre aucune connexion et ne facture rien ;
 *   - il ne modifie ni le moteur, ni le backend, ni le contrat de l'API ;
 *   - il n'introduit aucune dependance : `core/` n'en a aucune, et ce fichier
 *     ne rompt pas cet invariant. Le hachage est **injecte**, jamais importe.
 *
 * ## 🔴 CE QUE CE MODULE REFUSE DE CROIRE
 *
 * > **Un recu signe n'est pas une preuve que la mission a reussi.**
 *
 * `succeeded` vaut **toujours** `null`, et le type l'interdit autrement --
 * exactement comme `effectMeasured` dans `action.ts`. Un manifeste dit quelles
 * observations ont ete prises, lesquelles sont attestees, et ce qui manque. Il
 * ne dit jamais que la mission a abouti : cela appartient au registre metier,
 * et le dire ici contredirait la regle 1 de l'instrument (« NeoMundi ne dit
 * jamais qu'une reponse etait vraie »).
 *
 * ## 🟢 CE QU'IL AGREGE, ET D'OU CELA VIENT
 *
 * Rien n'est recalcule : le manifeste **groupe** ce que les briques existantes
 * produisent deja.
 *
 *   - `recordDecision` (`core/stream.ts`) -> la decision du consommateur ;
 *   - `recordAction` (`core/action.ts`) -> ce qu'il a FAIT, et si c'est atteste ;
 *   - le `request_id` du corps de reponse -> la seule clef de correlation fiable.
 *
 * ⚠ Les trois voies ecartees par `action.ts` le restent ici, pour la meme
 * raison : `request.metadata` n'est jamais lu cote serveur,
 * `measurement_context_id` est une portee d'isolation, et la parole du workflow
 * ne vaut pas attestation.
 */

import { ACTION_CONTRACT, ACTION_EXECUTED, ACTION_STATUSES } from './action';
import type { ConsumerAction } from './action';
import { DECISION_CONTRACT } from './stream';
import type { ConsumerDecision } from './stream';

/** Le contrat du manifeste, versionne a part des trois autres. */
export const MISSION_CONTRACT = 'neomundi.consumer.mission/1.0' as const;

/** Le domaine FERME des natures d'etape. */
export const STEP_MODEL_CALL = 'model_call' as const;
export const STEP_TOOL_CALL = 'tool_call' as const;
export const STEP_DECISION = 'decision' as const;
export const STEP_ACTION = 'action' as const;

export type StepKind =
  | typeof STEP_MODEL_CALL
  | typeof STEP_TOOL_CALL
  | typeof STEP_DECISION
  | typeof STEP_ACTION;

export const STEP_KINDS: readonly StepKind[] = [
  STEP_MODEL_CALL,
  STEP_TOOL_CALL,
  STEP_DECISION,
  STEP_ACTION,
];

/** Ce que le workflow declare pour une etape. Rien n'est cru sans controle. */
export interface StepClaim {
  readonly kind: StepKind;
  /** Le nom de l'etape, dans les mots du workflow. Jamais interprete. */
  readonly name: string;
  /** L'instant observe par l'appelant. */
  readonly at?: string | null;
  /**
   * L'identifiant d'observation NeoMundi, quand il y en a un.
   *
   * 🟢 C'est la seule clef de correlation fiable : elle se lit dans le CORPS
   * de la reponse, pas dans l'en-tete `X-Request-ID`.
   */
  readonly requestId?: string | null;
  readonly tokenCount?: number | null;
  /** L'agent et la session, DECLARES. Jamais inferes. */
  readonly agent?: string | null;
  readonly session?: string | null;
  /** La decision et l'action produites par les briques existantes. */
  readonly decision?: ConsumerDecision | null;
  readonly action?: ConsumerAction | null;
  /** Le detail d'un echec, dans les mots de la cible. */
  readonly detail?: string | null;
}

/** Une etape retenue. Elle ne porte que ce qui a ete controle. */
export interface MissionStep {
  readonly index: number;
  readonly tokenCount?: number | null;
  readonly kind: StepKind;
  readonly name: string;
  readonly at: string | null;
  readonly requestId: string | null;
  /** L'etape porte-t-elle une observation relisible ? */
  readonly measured: boolean;
  /** L'etape est-elle attestee par une observation, et non par une parole ? */
  readonly attested: boolean;
  /** Le statut RETENU de l'action, quand il y en a une. */
  readonly actionStatus: string | null;
  /** Le statut PRETENDU, conserve quand il a ete degrade. */
  readonly actionClaimedStatus: string | null;
  readonly actionDowngradedBecause: string | null;
  readonly decisionOutcome: string | null;
  readonly agent: string | null;
  readonly session: string | null;
  readonly detail: string | null;
}

export interface MissionCounts {
  readonly steps: number;
  /** Etapes portant un `request_id` relisible. */
  readonly measured: number;
  /** Etapes dont l'action est attestee par une observation. */
  readonly attested: number;
  /** 🔴 Actions DECLAREES executees mais NON attestees, donc degradees. */
  readonly declaredNotAttested: number;
  readonly byKind: Readonly<Record<StepKind, number>>;
  /** Recus distincts : c'est le nombre d'observations FACTUREES de la mission. */
  readonly receipts: number;
}

export interface MissionManifest {
  readonly missionContract: typeof MISSION_CONTRACT;
  /** Declare par le workflow. 🔴 Jamais invente, jamais derive d'un hasard. */
  readonly missionId: string;
  readonly agent: string | null;
  readonly session: string | null;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly steps: readonly MissionStep[];
  /** Les `request_id` distincts, dans l'ordre de premiere apparition. */
  readonly receipts: readonly string[];
  /**
   * Les `measurement_version` DECLAREES par l'appelant pour cette mission.
   *
   * 🔴 C'est la clef de comparabilite, et elle n'est pas decorative : deux
   * resultats produits sous deux versions differentes ne sont PAS comparables
   * pour une meme entree. `comparePasses` refuse de comparer des passes qui
   * n'en declarent pas la meme.
   */
  readonly measurementVersions: readonly string[];
  readonly counts: MissionCounts;
  /** Ce qui manque pour que la mission soit comparable a une autre. */
  readonly whatIsMissing: readonly string[];
  /** 🔴 TOUJOURS `null`, et le type l'interdit autrement. */
  readonly succeeded: null;
  readonly succeededMeans: string;
}

const PHRASE_SANS_REUSSITE =
  'ce manifeste ne dit PAS que la mission a reussi. Il dit quelles ' +
  'observations ont ete prises, lesquelles sont attestees par un ' +
  'identifiant relisible, et ce qui manque. La reussite metier appartient ' +
  'au registre de l application, jamais a une mesure. Un recu signe atteste ' +
  'qu une mesure a eu lieu, pas qu une action a abouti.';

function texte(valeur: string | null | undefined): string | null {
  const v = (valeur ?? '').trim();
  return v.length > 0 ? v : null;
}

/**
 * Retenir une etape, en controlant ce qui est declare.
 *
 * 🔴 Le garde qui compte, et il est repris de `recordAction` plutot que
 * redefini : une action `executed` **sans attestation** est comptee comme
 * declaree-non-attestee, et le manifeste le dit. `recordAction` l'a deja
 * degradee en `attempted` ; ce module ne refait pas ce travail, il le
 * **restitue**.
 */
function retenirEtape(claim: StepClaim, index: number): MissionStep {
  const action = claim.action ?? null;
  const decision = claim.decision ?? null;
  const requestId = texte(claim.requestId);

  const tokenCount = claim.tokenCount ?? null;
  if (tokenCount !== null && (!Number.isSafeInteger(tokenCount) || tokenCount < 0)) {
    throw new Error('tokenCount must be a non-negative integer or null');
  }
  if (!STEP_KINDS.includes(claim.kind) || !texte(claim.name)) {
    throw new Error('Each mission step requires a known kind and a name');
  }
  if (action && (action.actionContract !== ACTION_CONTRACT ||
      !ACTION_STATUSES.includes(action.status) || typeof action.attested !== 'boolean' ||
      action.attested !== Boolean(texte(action.attestedByRequestId)) ||
      (action.status === ACTION_EXECUTED && (!action.attested || action.join?.valid !== true)))) {
    throw new Error('Expected the action object returned by Record Consumer Action');
  }
  const attested = action ? action.attested : false;

  return {
    index,
    kind: claim.kind,
    tokenCount,
    name: claim.name,
    at: texte(claim.at),
    requestId,
    measured: requestId !== null,
    attested,
    actionStatus: action ? action.status : null,
    actionClaimedStatus: action ? action.claimedStatus : null,
    actionDowngradedBecause: action ? action.downgradedBecause : null,
    decisionOutcome:
      decision && decision.decisionContract === DECISION_CONTRACT ? decision.outcome : null,
    agent: texte(claim.agent),
    session: texte(claim.session),
    detail: texte(claim.detail),
  };
}

/**
 * Construire le manifeste d'une mission.
 *
 * 🟢 Aucun appel reseau, aucun cout, aucune ecriture. Le manifeste est une
 * LECTURE de ce que les briques existantes ont deja produit.
 */
export function buildMission(
  missionId: string,
  claims: readonly StepClaim[],
  options: {
    readonly agent?: string | null;
    readonly session?: string | null;
    readonly startedAt?: string | null;
    readonly endedAt?: string | null;
    readonly measurementVersions?: readonly string[] | null;
  } = {},
): MissionManifest {
  const identifiant = texte(missionId);
  if (identifiant === null) {
    // 🔴 Un manifeste sans identifiant declare serait un groupe anonyme :
    // impossible a rejoindre plus tard, et impossible a citer. On refuse
    // plutot que d en fabriquer un.
    throw new Error(
      'buildMission: missionId est obligatoire et doit etre declare par le ' +
        'workflow. Aucun identifiant n est invente ici.',
    );
  }

  const steps = claims.map(retenirEtape);

  const receipts: string[] = [];
  for (const step of steps) {
    if (step.requestId !== null && !receipts.includes(step.requestId)) {
      receipts.push(step.requestId);
    }
  }

  const byKind = {
    [STEP_MODEL_CALL]: 0,
    [STEP_TOOL_CALL]: 0,
    [STEP_DECISION]: 0,
    [STEP_ACTION]: 0,
  } as Record<StepKind, number>;
  for (const step of steps) {
    byKind[step.kind] += 1;
  }

  const declaredNotAttested = steps.filter(
    (s) => s.actionClaimedStatus === ACTION_EXECUTED && !s.attested,
  ).length;

  const manque: string[] = [];
  if (steps.length === 0) manque.push('steps');
  if (receipts.length === 0) manque.push('receipts');
  if (!texte(options.agent ?? null)) manque.push('agent');
  if (!texte(options.session ?? null)) manque.push('session');
  if (!texte(options.startedAt ?? null) || !texte(options.endedAt ?? null)) {
    manque.push('startedAt/endedAt');
  }
  if ((options.measurementVersions ?? []).filter((v) => (v ?? '').trim()).length === 0) {
    manque.push('measurementVersions');
  }
  if (steps.some((s) => s.kind === STEP_ACTION) && declaredNotAttested > 0) {
    manque.push('attestation');
  }

  return {
    missionContract: MISSION_CONTRACT,
    missionId: identifiant,
    agent: texte(options.agent ?? null),
    session: texte(options.session ?? null),
    startedAt: texte(options.startedAt ?? null),
    endedAt: texte(options.endedAt ?? null),
    steps,
    receipts,
    measurementVersions: Array.from(
      new Set((options.measurementVersions ?? []).map((v) => (v ?? '').trim()).filter(Boolean)),
    ).sort(),
    counts: {
      steps: steps.length,
      measured: steps.filter((s) => s.measured).length,
      attested: steps.filter((s) => s.attested).length,
      declaredNotAttested,
      byKind,
      receipts: receipts.length,
    },
    whatIsMissing: manque,
    succeeded: null,
    succeededMeans: PHRASE_SANS_REUSSITE,
  };
}

/**
 * Les lignes canoniques a hacher, une par ligne, dans un ordre deterministe.
 *
 * 🔴 Le hachage lui-meme n'est PAS fait ici, et c'est delibere : `core/` n'a
 * aucune dependance, pas meme un module natif de Node, et ce fichier ne rompt
 * pas cet invariant. L'appelant fournit sa fonction d'empreinte.
 *
 * ⚠ Aucune horloge n'est lue : les instants sont ceux que l'appelant a
 * declares. Deux constructions du meme manifeste rendent donc les memes
 * lignes, ce qui est la condition pour qu'une empreinte veuille dire quelque
 * chose.
 */
export function canonicalLines(manifest: MissionManifest): readonly string[] {
  const lignes: string[] = [
    `contract\t${manifest.missionContract}`,
    `mission\t${manifest.missionId}`,
    `agent\t${manifest.agent ?? ''}`,
    `session\t${manifest.session ?? ''}`,
    `startedAt\t${manifest.startedAt ?? ''}`,
    `endedAt\t${manifest.endedAt ?? ''}`,
  ];
  for (const step of manifest.steps) {
    lignes.push(
      [
        `step\t${step.index}`,
        step.kind,
        step.name,
        step.at ?? '',
        step.requestId ?? '',
        step.measured ? 'measured' : 'not_measured',
        step.attested ? 'attested' : 'not_attested',
        step.actionStatus ?? '',
        step.decisionOutcome ?? '',
      ].join('\t'),
    );
    if (step.tokenCount != null) {
      lignes.push(`tokenCount\t${step.index}\t${step.tokenCount}`);
    }
  }
  for (const receipt of manifest.receipts) {
    lignes.push(`receipt\t${receipt}`);
  }
  for (const version of manifest.measurementVersions) {
    lignes.push(`measurementVersion\t${version}`);
  }
  // 🔴 La phrase de non-reussite est DANS l empreinte : la retirer d un
  // manifeste publie changerait l empreinte, donc se verrait.
  lignes.push(`succeeded\tnull`);
  return lignes;
}

/**
 * Le manifeste, plus son empreinte, avec la fonction fournie par l'appelant.
 *
 * ⚠ `algorithm` est ce que l'appelant DECLARE avoir utilise. Ce module ne le
 * verifie pas : il ne peut pas, et pretendre le contraire serait pire que de
 * le dire.
 */
export function sealMission(
  manifest: MissionManifest,
  digest: (contenu: string) => string,
  algorithm = 'sha256',
): {
  readonly manifest: MissionManifest;
  readonly integrity: {
    readonly algorithm: string;
    readonly lines: number;
    readonly digest: string;
    readonly digestMeans: string;
  };
} {
  const lignes = canonicalLines(manifest);
  const contenu = lignes.join('\n') + '\n';
  return {
    manifest,
    integrity: {
      algorithm,
      lines: lignes.length,
      digest: digest(contenu),
      digestMeans:
        'empreinte des lignes canoniques de ce manifeste. Elle atteste que ' +
        'la LISTE des observations et des etapes n a pas change. Elle ' +
        'n atteste NI le contenu des observations -- que le serveur signe de ' +
        'son cote -- NI la reussite de la mission.',
    },
  };
}
