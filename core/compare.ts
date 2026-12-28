/**
 * `P0-2` — comparer DEUX PASSES de la meme mission, et refuser de comparer
 * ce qui ne l'est pas.
 *
 * ## 🟢 Ce module ne reinvente rien
 *
 * Il generalise ce que `compare-passes.mjs` de
 * `neomundi-use-cases/evidence/n8n-neomundi-reservations` faisait deja, et qui
 * a reellement tourne le 2026-12-18 : deux passes (`live`, `live-repeat-1`),
 * matrices identiques, `alertChanges` vide. Ce qui change est l'UNITE : ce
 * script comparait des *cas* dans un dossier de cas d'usage ; ce module compare
 * des *missions*, et il est reutilisable.
 *
 * ## 🔴 CE QUE CE MODULE REFUSE
 *
 * > **Deux passes produites sous deux `measurement_version` differentes ne sont
 * > PAS comparables pour une meme entree.**
 *
 * C'est la regle du SDK, pas une prudence locale. `comparePasses` refuse alors
 * de rendre un verdict, et **nomme** la raison plutot que de comparer quand
 * meme en ajoutant une note en bas de page que personne ne lit.
 *
 * Il refuse aussi, pour les memes raisons de fond :
 *
 *   - moins de deux passes -- il n'y a rien a comparer ;
 *   - deux passes d'identifiants de mission differents -- ce serait comparer
 *     deux missions, pas deux executions de la meme ;
 *   - des passes dont les etapes ne s'alignent pas par (index, kind, name) --
 *     aligner par position seule ferait comparer une etape avec une autre.
 *
 * ## ⚠ CE QU'IL NE CALCULE PAS, ET NE DOIT PAS CALCULER
 *
 * Aucune tendance, aucune ligne de base, aucun seuil de regression. Un seuil
 * est un JUGEMENT, et le jugement appartient au consommateur -- c'est la meme
 * frontiere que `action.ts` tient sur l'effet. Ce module dit **ce qui a
 * change** entre deux passes ; decider si c'est grave n'est pas son travail.
 *
 * 🔴 Et il ne dit jamais qu'une passe a « mieux reussi » qu'une autre : la
 * reussite metier n'est pas mesuree, ici pas plus qu'ailleurs.
 */

import type { MissionManifest, MissionStep, StepKind } from './mission';
import { MISSION_CONTRACT } from './mission';

/** Le contrat de la comparaison, versionne a part. */
export const COMPARISON_CONTRACT = 'neomundi.consumer.comparison/1.0' as const;

/** Pourquoi une comparaison est refusee. Domaine ferme, chaque nom est lu. */
export type ComparisonRefusal =
  | 'fewer_than_two_passes'
  | 'unknown_mission_contract'
  | 'mission_ids_differ'
  | 'measurement_version_missing'
  | 'measurement_versions_differ'
  | 'steps_do_not_align';

/** Ce qui a change pour une etape, d'une passe a l'autre. */
export interface StepChange {
  readonly index: number;
  readonly kind: StepKind;
  readonly name: string;
  /** Le champ qui a change, et ses valeurs par passe, dans l'ordre donne. */
  readonly field: 'measured' | 'attested' | 'actionStatus' | 'decisionOutcome' | 'tokenCount';
  readonly values: readonly (string | number | boolean | null)[];
}

export interface PassSummary {
  readonly missionId: string;
  readonly steps: number;
  readonly measured: number;
  readonly attested: number;
  readonly declaredNotAttested: number;
  readonly receipts: number;
}

export interface PassComparison {
  readonly comparisonContract: typeof COMPARISON_CONTRACT;
  readonly comparable: boolean;
  readonly refusedBecause: ComparisonRefusal | null;
  /** La raison, en une phrase lisible, quand il y en a une. */
  readonly reason: string | null;
  readonly passes: readonly PassSummary[];
  /** Les `measurement_version` communes aux passes comparees. */
  readonly measurementVersions: readonly string[];
  /**
   * Les changements, etape par etape. 🟢 Vide signifie « rien n'a change »,
   * ce qui est un resultat, pas une absence de resultat.
   */
  readonly changes: readonly StepChange[];
  /** Les totaux qui ont change entre la premiere et la derniere passe. */
  readonly countsChanged: readonly string[];
  /** 🔴 TOUJOURS `null`, et le type l'interdit autrement. */
  readonly betterPass: null;
  readonly betterPassMeans: string;
}

const PHRASE_SANS_VERDICT =
  'aucune passe n est declaree meilleure qu une autre. Ce module dit ce qui ' +
  'a CHANGE entre deux executions. Decider si un changement est une ' +
  'amelioration, une regression ou du bruit est un jugement, et le jugement ' +
  'appartient au consommateur -- pas a l instrument.';

function resumer(manifest: MissionManifest): PassSummary {
  return {
    missionId: manifest.missionId,
    steps: manifest.counts.steps,
    measured: manifest.counts.measured,
    attested: manifest.counts.attested,
    declaredNotAttested: manifest.counts.declaredNotAttested,
    receipts: manifest.counts.receipts,
  };
}

function refuser(
  passes: readonly MissionManifest[],
  cause: ComparisonRefusal,
  raison: string,
): PassComparison {
  return {
    comparisonContract: COMPARISON_CONTRACT,
    comparable: false,
    refusedBecause: cause,
    reason: raison,
    passes: passes.map(resumer),
    measurementVersions: [],
    changes: [],
    countsChanged: [],
    betterPass: null,
    betterPassMeans: PHRASE_SANS_VERDICT,
  };
}

function cle(step: MissionStep): string {
  return `${step.index}|${step.kind}|${step.name}`;
}

/**
 * Comparer plusieurs passes de la MEME mission.
 *
 * 🟢 Aucun appel reseau, aucun cout. C'est une lecture de manifestes deja
 * construits.
 */
export function comparePasses(passes: readonly MissionManifest[]): PassComparison {
  if (passes.length < 2) {
    return refuser(
      passes,
      'fewer_than_two_passes',
      `${passes.length} passe(s) fournie(s) : il n y a rien a comparer. Une ` +
        'passe seule est une mesure, pas une comparaison.',
    );
  }

  const inconnues = passes.filter((p) => p.missionContract !== MISSION_CONTRACT);
  if (inconnues.length > 0) {
    return refuser(
      passes,
      'unknown_mission_contract',
      `${inconnues.length} passe(s) ne portent pas ${MISSION_CONTRACT} : leur ` +
        'forme n est pas celle que ce module sait lire.',
    );
  }

  const identifiants = Array.from(new Set(passes.map((p) => p.missionId)));
  if (identifiants.length > 1) {
    return refuser(
      passes,
      'mission_ids_differ',
      `les passes portent ${identifiants.length} identifiants de mission ` +
        `differents (${identifiants.join(', ')}) : ce serait comparer deux ` +
        'missions, pas deux executions de la meme.',
    );
  }

  // 🔴 La comparabilite, et c est la regle du SDK : deux resultats produits
  // sous deux versions de mesure differentes ne sont pas comparables.
  if (passes.some((p) => !p.measurementVersions.length)) {
    return refuser(passes, 'measurement_version_missing', 'A measurement version is required for every pass.');
  }
  const versions = Array.from(new Set(passes.flatMap((p) => p.measurementVersions))).sort();
  if (versions.length > 1) {
    return refuser(
      passes,
      'measurement_versions_differ',
      `les passes declarent ${versions.length} measurement_version differentes ` +
        `(${versions.join(', ')}). Deux resultats produits sous deux versions ` +
        'differentes ne sont pas comparables pour une meme entree : la ' +
        'comparaison est refusee plutot que rendue avec une reserve.',
    );
  }

  // Alignement par (index, kind, name), jamais par position seule.
  const cles = passes.map((p) => p.steps.map(cle).join('\n'));
  if (new Set(cles).size > 1) {
    return refuser(
      passes,
      'steps_do_not_align',
      'les etapes des passes ne s alignent pas sur (index, kind, name) : ' +
        'aligner par position seule ferait comparer une etape avec une autre.',
    );
  }

  const changes: StepChange[] = [];
  const reference = passes[0].steps;
  for (let i = 0; i < reference.length; i += 1) {
    const colonne = passes.map((p) => p.steps[i]);
    const champs: readonly StepChange['field'][] = [
      'measured',
      'attested',
      'actionStatus',
      'decisionOutcome',
      'tokenCount',
    ];
    for (const field of champs) {
      const valeurs = colonne.map((s) => s[field] ?? null);
      if (new Set(valeurs).size > 1) {
        changes.push({
          index: reference[i].index,
          kind: reference[i].kind,
          name: reference[i].name,
          field,
          values: valeurs,
        });
      }
    }
  }

  const premiere = resumer(passes[0]);
  const derniere = resumer(passes[passes.length - 1]);
  const countsChanged: string[] = [];
  for (const champ of ['steps', 'measured', 'attested', 'declaredNotAttested', 'receipts'] as const) {
    if (premiere[champ] !== derniere[champ]) {
      countsChanged.push(`${champ}: ${premiere[champ]} -> ${derniere[champ]}`);
    }
  }

  return {
    comparisonContract: COMPARISON_CONTRACT,
    comparable: true,
    refusedBecause: null,
    reason: null,
    passes: passes.map(resumer),
    measurementVersions: versions,
    changes,
    countsChanged,
    betterPass: null,
    betterPassMeans: PHRASE_SANS_VERDICT,
  };
}
