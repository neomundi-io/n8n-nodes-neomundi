import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { buildMission, type MissionManifest, type StepClaim } from '../../core/mission';
import { comparePasses } from '../../core/compare';
import { recordAction } from '../../core/action';
import { decide } from '../../core/decide';
import { REFUSALS, refused, submitted, type Outcome } from '../../core/outcome';
import { submitObservation, TransportError } from '../../core/submit';
import {
	consumeStream,
	STOP_NEVER,
	STOP_WHEN_VALUES,
	type StopWhen,
	type StreamRequestBody,
} from '../../core/stream';

/**
 * The NeoMundi node.
 *
 * ðŸ”´ WHAT THIS NODE DOES NOT DO
 *
 * It does not instrument n8n. A community node is a node in a workflow; it
 * cannot wrap another node's model call, and nothing here pretends to. The
 * node reads the usage the upstream AI node already carries, decides
 * whether that count is traceable to the provider, and submits a
 * measurement only when it is.
 *
 * Every item produces an outcome. A refusal is a normal result, it is
 * reported by name, and it bills nothing.
 */
export class NeoMundi implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'NeoMundi',
		name: 'neoMundi',
		icon: { light: 'file:neomundi.svg', dark: 'file:neomundi.dark.svg' },
		usableAsTool: true,
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"]}}',
		description:
			'Check model usage, reject estimated token counts and optionally submit a measurement to NeoMundi',
		defaults: { name: 'NeoMundi' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		// ðŸ”´ UNE SEULE ENTREE, ET SANS GARDE SUR L INTERRUPTEUR. C EST UN CORRECTIF.
		//
		// La version livree declarait
		// `displayOptions: { show: { submit: [true] } }`. `submit` appartient a
		// l operation `measure` ; `observeStream` ne le porte pas. La
		// credential n etait donc jamais Â« affichee Â» pour elle, et n8n levait
		// `NodeOperationError: Credentials not found`.
		//
		// ðŸ”´ Mesure du 2026-12-03 dans une VRAIE instance n8n : les trois
		// epreuves qui ouvrent un flux echouaient toutes les trois. La capacite
		// etait INUTILISABLE telle que livree.
		//
		// ðŸ”´ ET POURQUOI DEUX ENTREES NE CORRIGENT PAS -- lu dans la source de
		// n8n, `node-execution-context.js:222` :
		//
		//     nodeCredentialDescription =
		//       nodeType.description.credentials.find(c => c.name === type);
		//     if (!NodeHelpers.displayParameter(...)) throw 'Credentials not found';
		//
		// `.find()` rend la PREMIERE entree portant ce nom. Une seconde entree
		// n est donc JAMAIS evaluee -- la premiere tentative de correctif, qui
		// en declarait deux, a echoue pour cette raison exacte, et l instance
		// reelle l a dit une seconde fois.
		//
		// Et `displayOptions.show` ET-e les parametres differents : aucune
		// declaration unique ne peut exprimer Â« requise si `submit` OU si
		// `runStream` Â». Le garde sur l interrupteur est donc RETIRE.
		//
		// âš  CE QUE CELA COUTE, DIT PLUTOT QUE TU : le champ de credential
		// s affiche aussi sur les chemins qui ne le lisent jamais -- l essai a
		// blanc des deux operations. Ces chemins n ouvrent toujours aucun
		// socket et ne facturent rien ; c est l interface qui demande un peu
		// plus tot, pas le comportement qui change.
		//
		// ðŸŸ¢ La condition retenue nomme les operations plutot que rien : une
		// operation future non declaree ici serait refusee, pas servie par
		// defaut.
		credentials: [
			{
				name: 'neoMundiApi',
				// Local checks run without credentials. Both network paths
				// require a credential before making their first request.
				required: false,
				displayOptions: {
					// ðŸ”´ `recordAction` EST DECLAREE ICI, et elle ne lit AUCUNE
					// credential.
					//
					// C'est contre-intuitif, et c'est pourtant obligatoire : n8n fait
					// `.find()` sur la PREMIERE entree portant ce nom, puis leve
					// `Credentials not found` si `displayParameter` est faux pour
					// l'operation courante. Une operation absente de cette liste serait
					// donc INUTILISABLE -- exactement le defaut livre une fois avec
					// `show: { submit: [true] }`, et mesure dans une instance reelle.
					//
					// âš  Le cout, dit plutot que tu : le champ de credential s'affiche
					// sur une operation qui ne l'ouvre jamais. C'est l'interface qui
					// demande un peu trop, pas le comportement qui change --
					// `recordAction` n'ouvre aucun socket et ne facture rien.
					show: { operation: ['measure', 'observeStream', 'recordAction', 'buildMission', 'comparePasses'] },
				},
			},
		],

		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Build Mission Manifest',
						value: 'buildMission',
						description: 'Group ordered steps from the input item into a local mission manifest',
						action: 'Build a mission manifest',
					},
					{
						name: 'Compare Mission Passes',
						value: 'comparePasses',
						description: 'Compare aligned steps across input manifests of the same mission',
						action: 'Compare mission passes',
					},
					{
						name: 'Measure Model Interaction',
						value: 'measure',
						description:
							'Submit one observation for a model call the workflow already made',
						action: 'Measure a model interaction',
					},
					{
						name: 'Observe Governed Generation',
						value: 'observeStream',
						description:
							'Run a generation THROUGH NeoMundi and read its intra-generation signals as they arrive. Experimental.',
						action: 'Observe a governed generation',
					},
					{
						name: 'Record Consumer Action',
						value: 'recordAction',
						description:
							'Record what the workflow DID after a runtime decision, and have it checked against that decision. Opens no socket and bills nothing. A status of Executed is kept only when an attesting NeoMundi observation ID is given -- otherwise it is downgraded to Attempted, because a declared action is not an executed one. Experimental.',
						action: 'Record a consumer action',
					},
				],
				// ðŸ”´ `measure` RESTE le defaut, et c est la garantie de
				// compatibilite : un workflow existant ne porte aucun champ
				// `operation`, `getNodeParameter` rend donc le defaut, et son
				// chemin est celui d avant -- a l octet.
				default: 'measure',
			},
			{
				displayName: 'Token Count Source',
				name: 'mode',
				displayOptions: { show: { operation: ['measure'] } },
				type: 'options',
				default: 'auto',
				description:
					'Where the token count comes from. An estimate is never submitted.',
				options: [
					{
						name: 'Automatic (Read Provider Usage)',
						value: 'auto',
						description:
							'Read usage, response.tokenUsage or tokenUsage from the input item. The tokenUsageEstimate n8n writes is refused.',
					},
					{
						name: 'Declared',
						value: 'declared',
						description:
							'Point at the field holding the provider own count. Recorded as caller-declared.',
					},
				],
			},
			{
				displayName: 'Token Count',
				name: 'declaredTokenCount',
				required: true,
				type: 'number',
				default: 0,
				displayOptions: { show: { operation: ['measure'], mode: ['declared'] } },
				description:
					'The provider own token count for this interaction. Nothing is substituted if it is not a positive integer.',
			},
			{
				displayName: 'Latency (Ms)',
				name: 'latencyMs',
				displayOptions: { show: { operation: ['measure'] } },
				type: 'number',
				default: 0,
				required: true,
				description:
					'Observed duration of the model call, in milliseconds. n8n does not publish this on the item, so it must be wired from the workflow; it is never estimated.',
			},
			{
				displayName: 'Model Name',
				name: 'modelName',
				displayOptions: { show: { operation: ['measure'] } },
				type: 'hidden',
				default: '',
				description:
					'Identifier of the model the workflow called. Left out when empty.',
			},
			{
				displayName: 'Submit',
				name: 'submit',
				required: true,
				displayOptions: { show: { operation: ['measure'] } },
				type: 'boolean',
				default: false,
				description:
					'Whether to send the observation. Each submission is a BILLED measurement. Off by default: it needs no key and opens no socket.',
			},
			{
				displayName: 'Additional Fields',
				name: 'additional',
				displayOptions: { show: { operation: ['measure'] } },
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				options: [
					{
						displayName: 'Measurement Context ID',
						name: 'measurementContextId',
						type: 'string',
						default: '',
						description:
							'Isolates this lane from the account default, so an A/B arm does not share a baseline with the rest. Written into metadata.measurement_context_id, which the API already honours; the API normalises it, and the lane it actually used comes back in signal.measurementContext.',
					},
					{
						displayName: 'Metadata (JSON)',
						name: 'metadata',
						type: 'json',
						default: '',
						description: 'Opaque object forwarded for tracing',
					},
					{
						displayName: 'Prompt',
						name: 'llmPrompt',
						type: 'string',
						default: '',
						description:
							'Prompt text, used for coherence and for the judge context',
					},
					{
						displayName: 'Response',
						name: 'llmResponse',
						type: 'string',
						default: '',
						description:
							'Response text. This is what triggers the server-side semantic checks; without it no signal is measured.',
					},
				],
			},
			// ==========================================================
			// Operation Â« Observe Governed Generation Â» -- EXPERIMENTAL
			//
			// ðŸ”´ CE QUE CETTE OPERATION FAIT DE DIFFERENT, ET QU IL FAUT DIRE
			//
			// `measure` observe un appel que le workflow a DEJA fait. Celle-ci
			// FAIT l appel, a travers NeoMundi, pour pouvoir en lire les
			// signaux pendant qu il se deroule. Elle engage donc DEUX
			// facturations -- celle du fournisseur de modele et celle de
			// NeoMundi -- et c est pourquoi son interrupteur est a l arret par
			// defaut et le dit en clair.
			//
			// ðŸ”´ ET LA LIMITE STRUCTURELLE, DITE ICI PLUTOT QUE DECOUVERTE
			//
			// Un nÅ“ud n8n rend ses elements A LA FIN de son execution. Une
			// bifurcation DANS LE GRAPHE avant la fin de la generation est
			// donc impossible, et aucune version de ce nÅ“ud ne la rendra
			// possible. Ce qui est possible : le nÅ“ud cesse de lire quand une
			// condition DECLAREE PAR L AUTEUR se produit -- une bifurcation
			// dans le chemin d execution du consommateur.
			// ==========================================================
			{
				displayName: 'Prompt',
				name: 'streamPrompt',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				required: true,
				displayOptions: { show: { operation: ['observeStream'] } },
				description: 'The prompt to send through the governed generation',
			},
			{
				displayName: 'Run Generation',
				name: 'runStream',
				required: true,
				type: 'boolean',
				default: false,
				displayOptions: { show: { operation: ['observeStream'] } },
				description:
					'Whether to actually run the generation. OFF by default: when off, nothing is sent, no socket is opened, and NOTHING IS BILLED -- the node reports what it would have requested. Turning it on bills BOTH your model provider and NeoMundi.',
			},
			{
				displayName: 'What the Workflow Did',
				name: 'actionKind',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { operation: ['recordAction'] } },
				placeholder: 'reroute to the fallback model',
				description:
					'Your own words for the action. Never interpreted, only recorded.',
			},
			{
				displayName: 'Action Status',
				name: 'actionStatus',
				required: true,
				type: 'options',
				default: 'attempted',
				displayOptions: { show: { operation: ['recordAction'] } },
				description:
					'What happened to the action. Executed is kept only when an attesting observation ID is supplied; otherwise it is downgraded and the record says why.',
				options: [
					{ name: 'Attempted', value: 'attempted', description: 'Launched, outcome not confirmed' },
					{ name: 'Executed', value: 'executed', description: 'Confirmed -- REQUIRES an attesting observation ID' },
					{ name: 'Failed', value: 'failed', description: 'Attempted and errored' },
					{ name: 'Refused', value: 'refused', description: 'Declined by its target, including by a human' },
					{ name: 'Requested', value: 'requested', description: 'Declared, nothing attempted yet' },
				],
			},
			{
				displayName: 'Attested by Observation ID',
				name: 'attestedByRequestId',
				type: 'hidden',
				default: '',
				displayOptions: { show: { operation: ['recordAction'] } },
				placeholder: '={{ $json.requestId }}',
				description:
					'The request_id of a NeoMundi observation that attests the action ran. This is the only accepted proof, because it is re-readable in the server record rather than asserted by the workflow.',
			},
			{
				displayName: 'Observation Options',
				name: 'actionObservation',
				type: 'collection',
				placeholder: 'Add field',
				default: {},
				displayOptions: { show: { operation: ['recordAction'] } },
				description:
					'Identifiers and declarations that a LATER efficacy qualification would need. Nothing here measures an effect, and leaving them empty is reported rather than guessed.',
				options: [
					{ displayName: 'Arm', name: 'arm', type: 'options', default: 'unassigned', description: 'Declared, never inferred: an arm chosen after the fact is not an arm', options: [ { name: 'Unassigned', value: 'unassigned' }, { name: 'Control', value: 'control' }, { name: 'Experimental', value: 'experimental' } ] },
					{ displayName: 'Comparability', name: 'comparability', type: 'string', default: '', description: 'What makes before and after comparable, one per line' , typeOptions: { rows: 3 } },
					{ displayName: 'Detail', name: 'detail', type: 'string', default: '', description: 'The target own words on a refusal or a failure' },
					{ displayName: 'Executed At', name: 'executedAt', type: 'string', default: '', description: 'When the action ran, as you observed it' },
					{ displayName: 'Observation Window (Ms)', name: 'observationWindowMs', type: 'number', default: 0, description: 'How long after the action the state was read' },
					{ displayName: 'Observed After ID', name: 'observedAfterRequestId', type: 'string', default: '', description: 'The observation ID of the state AFTER the action' },
					{ displayName: 'Observed Before ID', name: 'observedBeforeRequestId', type: 'string', default: '', description: 'The observation ID of the state BEFORE the action' },
				],
			},
			{
				displayName: 'Continuous Measurement (Runtime)',
				name: 'runtimeMeasurement',
				required: true,
				type: 'options',
				default: 'serverDefault',
				displayOptions: { show: { operation: ['observeStream'] } },
				description:
					'Whether NeoMundi emits governance signals DURING the generation instead of only at the end. The resolved state always comes back in `done.runtime` -- including when your request is refused -- so an absence of signals is never ambiguous.',
				options: [
					{
						name: 'Server Default',
						value: 'serverDefault',
						description:
							'Send nothing. The platform flag and your account configuration decide, exactly as today. Existing workflows are unaffected.',
					},
					{
						name: 'On',
						value: 'on',
						description:
							'Request continuous measurement. Honoured if the platform and your account allow it; otherwise REFUSED and declared in `done.runtime.resolved_from`.',
					},
					{
						name: 'Off',
						value: 'off',
						description:
							'No signal will be emitted for this run, whatever the configuration. You can always opt out.',
					},
				],
			},
			{
				displayName: 'Stop Reading When',
				name: 'stopWhen',
				required: true,
				type: 'options',
				default: 'never',
				displayOptions: { show: { operation: ['observeStream'] } },
				description:
					'Your own condition for abandoning the generation early. NeoMundi recommends none of these and applies none of them: the choice is yours, and the result says which one fired.',
				options: [
					{
						name: 'A Signal Went Stale',
						value: 'freshness',
						description:
							'Stop when the signal reports that a measured input aged past its freshness bound',
					},
					{
						name: 'Any Signal at All',
						value: 'any_signal',
						description:
							'Stop on the first signal received. Useful to measure reception latency; it abandons almost every generation.',
					},
					{
						name: 'Coverage Changed',
						value: 'coverage',
						description:
							'Stop when the set of measurable signals changed',
					},
					{
						name: 'Never (Read to the End)',
						value: 'never',
						description:
							'Read every signal and the closing measurement. The only value that produces a complete observation.',
					},
					{
						name: 'Stability Moved',
						value: 'stability',
						description:
							'Stop when the provisional stability value moved beyond the signal resolution',
					},
				],
			},
			{
				displayName: 'Signal Output',
				name: 'signalOutput',
				required: true,
				type: 'options',
				default: 'summary',
				displayOptions: { show: { operation: ['observeStream'] } },
				description: 'How the received signals are handed back to the workflow',
				options: [
					{
						name: 'One Item for the Whole Stream',
						value: 'summary',
						description:
							'A single item carrying the signals, the ending, and the closing measurement',
					},
					{
						name: 'One Item per Signal',
						value: 'perSignal',
						description:
							'One item per signal plus a final item for the stream itself, so a Switch node can route on each signal',
					},
				],
			},
			{
				displayName: 'Generation Options',
				name: 'streamOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { operation: ['observeStream'] } },
				options: [
					{
						displayName: 'Max Tokens',
						name: 'maxTokens',
						type: 'number',
						default: 0,
						description:
							'Left out when zero, so the server default applies rather than one invented here',
					},
					{
						displayName: 'Measurement Context ID',
						name: 'measurementContextId',
						type: 'string',
						default: '',
						description:
							'Isolates this lane, so an A/B arm does not share a baseline with the rest. Written into metadata.measurement_context_id, which the API already honours.',
					},
					{
						displayName: 'Metadata (JSON)',
						name: 'metadata',
						type: 'json',
						default: '',
						description: 'Opaque object forwarded for tracing',
					},
					{
						displayName: 'Model',
						name: 'model',
						type: 'string',
						default: '',
						description: 'Model identifier. Left out when empty.',
					},
					{
						displayName: 'Provider',
						name: 'provider',
						type: 'string',
						default: '',
						description: 'Provider identifier. Left out when empty.',
					},
					{
						displayName: 'System Prompt',
						name: 'systemPrompt',
						type: 'string',
						default: '',
					},
					{
						displayName: 'Temperature',
						name: 'temperature',
						type: 'number',
						default: 0,
						typeOptions: { minValue: 0, maxValue: 2, numberPrecision: 2 },
						description:
							'Left out when zero, so the server default applies. Set it explicitly to pin a value.',
					},
					{
						displayName: 'Timeout (Ms)',
						name: 'timeoutMs',
						type: 'number',
						default: 300000,
						description:
							'How long the node waits on the stream before giving up',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];

		// ðŸ”´ Lu UNE fois, hors de la boucle : l operation est `noDataExpression`,
		// donc elle ne peut pas varier d un element a l autre, et la lire par
		// element suggererait le contraire.
		const operation = this.getNodeParameter('operation', 0, 'measure') as string;

		if (operation === 'buildMission' || operation === 'comparePasses') {
			for (const [i, item] of items.entries()) {
				try {
					const data = item.json;
					let result;
					if (operation === 'buildMission') {
						if (typeof data.missionId !== 'string' || !Array.isArray(data.steps)) {
							throw new NodeOperationError(this.getNode(), 'Expected an item with missionId and an ordered steps array', { itemIndex: i });
						}
						result = { manifest: buildMission(data.missionId, data.steps as unknown as StepClaim[],
							data as Parameters<typeof buildMission>[2]) };
					} else {
						if (!Array.isArray(data.passes)) throw new NodeOperationError(this.getNode(), 'Expected an item with a passes array of manifests', { itemIndex: i });
						result = { comparison: comparePasses(data.passes as unknown as MissionManifest[]) };
					}
					out.push({ json: result as unknown as IDataObject, pairedItem: { item: i } });
				} catch (error) {
					const message = error instanceof Error ? error.message : 'Invalid mission input';
					if (!this.continueOnFail()) throw new NodeOperationError(this.getNode(), message, { itemIndex: i });
					out.push({ json: { error: message }, pairedItem: { item: i } });
				}
			}
			return [out];
		}

		if (operation === 'recordAction') {
			// ðŸŸ¢ Aucune socket, aucune facture : on valide une declaration contre
			// la decision qui la precede. Rien n est appele.
			for (let i = 0; i < items.length; i++) {
				out.push(...recordActionOne(this, i));
			}
			return [out];
		}

		if (operation === 'observeStream') {
			for (let i = 0; i < items.length; i++) {
				try {
					out.push(...(await observeOne(this, i)));
				} catch (err) {
					if (!this.continueOnFail()) {
						throw new NodeOperationError(this.getNode(), err instanceof Error ? err : 'NeoMundi operation failed', { itemIndex: i });
					}
					out.push({
						json: {
							status: 'refused',
							refusal: REFUSALS.TRANSPORT_ERROR,
							// âš  Le message de `StreamError` ne recopie jamais le corps
							// de la requete : la cle du fournisseur n atteint donc pas
							// cet element de workflow.
							detail: (err as Error).message,
						} as unknown as IDataObject,
						pairedItem: { item: i },
					});
				}
			}
			return [out];
		}

		for (let i = 0; i < items.length; i++) {
			let outcome: Outcome;
			try {
				outcome = await measureOne(this, items, i);
			} catch (err) {
				// ðŸ”´ A defect here is reported as an outcome, by name, when the
				// workflow asked to continue -- never silently swallowed.
				if (!this.continueOnFail()) {
					throw new NodeOperationError(this.getNode(), err instanceof Error ? err : 'NeoMundi operation failed', { itemIndex: i });
				}
				outcome = refused(
					REFUSALS.INTERNAL_ERROR,
					`a defect in the NeoMundi node: ${(err as Error).message}`,
				);
			}
			out.push({
				json: outcome as unknown as IDataObject,
				pairedItem: { item: i },
			});
		}

		return [out];
	}
}

async function readCredential(ctx: IExecuteFunctions) {
	const credentials = await ctx.getCredentials('neoMundiApi').catch(() => {
		throw new NodeOperationError(ctx.getNode(), 'Select a working NeoMundi API credential, or turn off Submit and Run Generation.');
	});
	const { apiKey, baseUrl } = credentials;
	if (typeof apiKey !== 'string' || !apiKey.trim() || typeof baseUrl !== 'string' || !baseUrl.trim()) {
		throw new NodeOperationError(ctx.getNode(), 'Set the API Key and Base URL in the NeoMundi API credential.');
	}
	return credentials as { apiKey: string; baseUrl: string; providerApiKey?: string };
}

async function measureOne(
	ctx: IExecuteFunctions,
	items: INodeExecutionData[],
	i: number,
): Promise<Outcome> {
	const mode = ctx.getNodeParameter('mode', i) as 'auto' | 'declared';
	const submit = ctx.getNodeParameter('submit', i) as boolean;
	const additional = ctx.getNodeParameter('additional', i, {}) as Record<string, unknown>;
	// Fall back to the original parameter for saved workflows.
	const modelName = asNonEmptyString(additional.modelName ?? ctx.getNodeParameter('modelName', i, ''));
	const parsedMetadata = parseMetadata(ctx, i, additional.metadata);

	const decision = decide({
		json: items[i].json,
		latencyMs: ctx.getNodeParameter('latencyMs', i, undefined),
		modelName,
		declaredTokenCount:
			mode === 'declared'
				? ctx.getNodeParameter('declaredTokenCount', i, undefined)
				: undefined,
		mode,
		submit,
	});

	if (!decision.ok) return decision.outcome as Outcome;

	// Decided, measurable -- and still not submitted unless asked.
	if (!submit) {
		return refused(
			REFUSALS.LOCAL_ONLY,
			'submit is off: the interaction IS measurable and nothing was sent, ' +
				'so nothing was billed. Turn Submit on to record it.',
			{
				tokenCount: decision.tokenCount,
				tokenSource: decision.tokenSource,
				latencyMs: decision.latencyMs,
				...(modelName === undefined ? {} : { modelName }),
			},
		);
	}

	const creds = await readCredential(ctx);

	const llmPrompt = asNonEmptyString(additional.llmPrompt);
	const llmResponse = asNonEmptyString(additional.llmResponse);
	const metadata = withMeasurementContext(
		parsedMetadata,
		asNonEmptyString(additional.measurementContextId),
	);

	try {
		const res = await submitObservation({
			baseUrl: creds.baseUrl,
			apiKey: creds.apiKey,
			request: {
				metrics: {
					tokenCount: decision.tokenCount as number,
					latencyMs: decision.latencyMs as number,
					...(modelName === undefined ? {} : { modelName }),
					// Characters, per the server field contract -- not tokens.
					...(llmPrompt === undefined ? {} : { promptLength: llmPrompt.length }),
					...(llmResponse === undefined
						? {}
						: { responseLength: llmResponse.length }),
				},
				...(llmPrompt === undefined ? {} : { llmPrompt }),
				...(llmResponse === undefined ? {} : { llmResponse }),
				...(metadata === undefined ? {} : { metadata }),
			},
		});

		if (!res.requestId) {
			// A 2xx without a request_id is not a persisted observation, and
			// must not be reported as one.
			return refused(
				REFUSALS.TRANSPORT_ERROR,
				'the measurement API answered without a request_id, so no persisted observation can be claimed',
				{
					tokenCount: decision.tokenCount,
					tokenSource: decision.tokenSource,
					latencyMs: decision.latencyMs,
				},
			);
		}

		return submitted({
			requestId: res.requestId,
			tokenCount: decision.tokenCount as number,
			tokenSource: decision.tokenSource!,
			latencyMs: decision.latencyMs as number,
			...(modelName === undefined ? {} : { modelName }),
			measurementVersion: res.measurementVersion,
			// ðŸ”´ LA LIGNE QUI MANQUAIT.
			//
			// `submitObservation` analysait deja `governance.decision` et
			// `measurement.status` -- et cet appel les JETAIT. Un workflow
			// apprenait donc QU on avait mesure, jamais CE QU on avait
			// mesure, et ne pouvait brancher sur rien.
			//
			// âš  Et noter la collision de noms, qui a probablement nourri le
			// defaut : `decision` ci-dessus est la variable LOCALE de
			// `decide()`, l eligibilite du COMPTAGE DE JETONS. La decision de
			// GOUVERNANCE est `res.signal.governance.decision`. Les deux mots
			// sont les memes et les deux choses ne le sont pas.
			signal: res.signal,
		});
	} catch (err) {
		if (err instanceof TransportError) {
			return refused(REFUSALS.TRANSPORT_ERROR, err.message, {
				tokenCount: decision.tokenCount,
				tokenSource: decision.tokenSource,
				latencyMs: decision.latencyMs,
			});
		}
		throw new NodeOperationError(ctx.getNode(), 'NeoMundi measurement failed', { itemIndex: i });
	}
}

function asNonEmptyString(v: unknown): string | undefined {
	return typeof v === 'string' && v !== '' ? v : undefined;
}

/**
 * Write the declared lane into the metadata the API already honours.
 *
 * ðŸ”´ NO NEW TRANSPORT, AND NO NEW SERVER FIELD.
 *
 * `POST /v1/govern` resolves its measurement context from, in order, its own
 * dedicated field then `metadata.measurement_context_id` then
 * `metadata.campaign` -- the last two existing precisely "for integrations
 * that already tag their campaigns". This node already forwards `metadata`.
 * So an experimental arm needs one key written into an object that is already
 * on the wire, and nothing else.
 *
 * ðŸ”´ THE AUTHOR'S METADATA IS NEVER DROPPED, AND NEVER SILENTLY OVERRIDDEN.
 *
 * A dedicated field is more explicit than a hand-rolled JSON key, so it wins
 * when both are set -- but only over that ONE key, and every other key the
 * author wrote survives untouched. Spreading the author's object FIRST is
 * what makes that true, and reversing the two lines would silently discard
 * the field the UI pushed the author to fill in.
 *
 * âš  The API NORMALISES what it receives (closed charset, hashed beyond a
 * length cap), so what goes out here is a request, not a fact. The lane
 * actually used comes back in `signal.measurementContext`, read from the
 * response header.
 */
function withMeasurementContext(
	metadata: Record<string, unknown> | undefined,
	contextId: string | undefined,
): Record<string, unknown> | undefined {
	if (contextId === undefined) return metadata;
	return { ...(metadata ?? {}), measurement_context_id: contextId };
}

function parseMetadata(ctx: IExecuteFunctions, itemIndex: number, v: unknown): Record<string, unknown> | undefined {
	if (v === undefined || v === null || v === '') return undefined;
	let value = v;
	if (typeof v === 'string') {
		try {
			value = JSON.parse(v);
		} catch {
			throw new NodeOperationError(ctx.getNode(), 'Metadata (JSON) contains invalid JSON. Enter a JSON object.', { itemIndex });
		}
	}
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		throw new NodeOperationError(ctx.getNode(), 'Metadata (JSON) must be a JSON object.', { itemIndex });
	}
	return value as Record<string, unknown>;
}

/**
 * Observer une generation gouvernee, et rendre ses signaux au workflow.
 *
 * ðŸ”´ CE QUE CETTE FONCTION NE FAIT PAS, ET NE FERA PAS
 *
 * Elle n agit sur rien. Elle ouvre le flux, lit ce qui arrive, et le rend.
 * Quand l auteur a declare une condition d arret et qu elle se produit, elle
 * cesse de lire -- c est le WORKFLOW qui a agi, et le resultat le nomme par
 * `stoppedEarly` / `stoppedOn`. Le signal du serveur, lui, continue de porter
 * `enforcement.applied: false`, qui reste vrai : NeoMundi n a rien applique.
 *
 * ðŸ”´ ET L INTERRUPTEUR EST A L ARRET PAR DEFAUT
 *
 * `runStream` vaut `false` tant que l auteur ne l a pas arme. Dans cet etat la
 * fonction n ouvre AUCUN socket et ne facture rien : elle rend ce qu elle
 * AURAIT demande, pour que l auteur puisse verifier son cablage avant de
 * payer. C est la meme discipline que `submit` sur l autre operation.
 */
async function observeOne(
	ctx: IExecuteFunctions,
	i: number,
): Promise<INodeExecutionData[]> {
	const prompt = (ctx.getNodeParameter('streamPrompt', i, '') as string).trim();
	const run = ctx.getNodeParameter('runStream', i, false) as boolean;
	const stopWhenRaw = ctx.getNodeParameter('stopWhen', i, STOP_NEVER) as string;
	const output = ctx.getNodeParameter('signalOutput', i, 'summary') as string;
	// ðŸ”´ TRI-ETAT, et le defaut est Â« ne rien envoyer Â».
	//
	// Un booleen n8n ne porte que deux etats, et une case par defaut a `false`
	// aurait envoye `runtime: false` -- donc DESACTIVE le canal pour tous les
	// workflows existants. Le `options` reprend le tri-etat du serveur.
	const runtimeChoice = ctx.getNodeParameter(
		'runtimeMeasurement',
		i,
		'serverDefault',
	) as string;
	const runtime =
		runtimeChoice === 'on' ? true : runtimeChoice === 'off' ? false : undefined;
	const opts = ctx.getNodeParameter('streamOptions', i, {}) as Record<string, unknown>;

	// ðŸ”´ Une valeur hors domaine est REFUSEE, jamais rabattue sur `never`.
	//
	// La rabattre ferait lire le flux jusqu au bout alors que l auteur a
	// demande un arret : il croirait sa condition active et elle serait morte.
	// Exactement la derive que `STOP_WHEN_VALUES` existe pour attraper.
	if (!STOP_WHEN_VALUES.includes(stopWhenRaw as StopWhen)) {
		return [
			{
				json: {
					status: 'refused',
					refusal: REFUSALS.INTERNAL_ERROR,
					detail:
						`"${stopWhenRaw}" is not a stop condition this node can honour. ` +
						`Known: ${STOP_WHEN_VALUES.join(', ')}.`,
				} as unknown as IDataObject,
				pairedItem: { item: i },
			},
		];
	}
	const stopWhen = stopWhenRaw as StopWhen;

	if (prompt === '') {
		return [
			{
				json: {
					status: 'refused',
					refusal: REFUSALS.INTERNAL_ERROR,
					detail: 'the prompt is empty, so there is nothing to generate or observe',
				} as unknown as IDataObject,
				pairedItem: { item: i },
			},
		];
	}

	const metadata = withMeasurementContext(
		parseMetadata(ctx, i, opts.metadata),
		asNonEmptyString(opts.measurementContextId),
	);

	// ðŸ”´ Un champ laisse a zero ou vide est OMIS, jamais defaulte ici : le
	// serveur documente ses propres valeurs par defaut, et en inventer une dans
	// le connecteur ferait divorcer ce nÅ“ud et le SDK sur ce qui a ete demande.
	const generation = {
		...(asNonEmptyString(opts.model) === undefined ? {} : { model: opts.model as string }),
		...(asNonEmptyString(opts.provider) === undefined
			? {}
			: { provider: opts.provider as string }),
		...(asNonEmptyString(opts.systemPrompt) === undefined
			? {}
			: { systemPrompt: opts.systemPrompt as string }),
		...(positive(opts.maxTokens) === undefined ? {} : { maxTokens: positive(opts.maxTokens) }),
		...(positive(opts.temperature) === undefined
			? {}
			: { temperature: positive(opts.temperature) }),
		...(metadata === undefined ? {} : { metadata }),
	};

	if (!run) {
		// ðŸŸ¢ L ESSAI A BLANC. Rien n est envoye, rien n est facture, et le
		// cablage est verifiable -- y compris le bras experimental.
		return [
			{
				json: {
					status: 'refused',
					refusal: REFUSALS.LOCAL_ONLY,
					detail:
						'Run Generation is off: no socket was opened and NOTHING WAS BILLED. ' +
						'This is what would have been requested.',
					wouldRequest: {
						promptLength: prompt.length,
						stopWhen,
						signalOutput: output,
						...generation,
					},
				} as unknown as IDataObject,
				pairedItem: { item: i },
			},
		];
	}

	const creds = await readCredential(ctx);

	// ðŸ”´ La cle du fournisseur vient de la CREDENTIAL, jamais d un parametre de
	// nÅ“ud : un parametre est visible dans le workflow, exporte avec lui et
	// journalise avec ses executions. Une cle de fournisseur n a rien a faire
	// la.
	const providerApiKey = (creds.providerApiKey ?? '').trim();
	if (providerApiKey.length < 10) {
		return [
			{
				json: {
					status: 'refused',
					refusal: REFUSALS.INTERNAL_ERROR,
					detail:
						'this operation needs the Provider API Key on the NeoMundi credential: ' +
						'the generation runs through NeoMundi and NeoMundi calls your provider with it',
				} as unknown as IDataObject,
				pairedItem: { item: i },
			},
		];
	}

	const request: StreamRequestBody = {
		prompt,
		providerApiKey,
		...generation,
		// OMIS quand `undefined` : c est ce qui preserve le comportement
		// actuel pour un workflow qui ne touche pas au nouveau parametre.
		...(runtime === undefined ? {} : { runtime }),
	};

	const result = await consumeStream({
		baseUrl: creds.baseUrl,
		apiKey: creds.apiKey,
		request,
		stopWhen,
		timeoutMs: positive(opts.timeoutMs) ?? 300_000,
	});

	// Ce qui est vrai du FLUX, quel que soit le mode de restitution.
	const streamItem = {
		status: 'observed',
		ending: result.ending,
		signalCount: result.signals.length,
		chunksSeen: result.chunksSeen,
		totalMs: result.totalMs,
		// ðŸ”´ Ce que LE WORKFLOW a fait -- et non ce que NeoMundi a fait.
		stoppedEarly: result.stoppedEarly,
		stoppedOn: result.stoppedOn,
		// ðŸ”´ `null` quand le flux n est pas alle au bout, et c est un FAIT a
		// porter : un arret precoce signifie qu AUCUNE observation n a ete
		// persistee pour ce tour. Comparer les moyennes d un bras qui s arrete
		// a celles d un bras complet comparerait deux populations differentes.
		done: result.done,
		requestId: requestIdOf(result.done),
		// ðŸ”´ `RUNTIME-EXT-41` -- la TRACE de la decision, TOUJOURS presente.
		//
		// `decision.outcome` porte trois valeurs la ou `stoppedEarly` n en
		// distinguait que deux : un `false` recouvrait Â« aucune politique
		// declaree Â» ET Â« politique declaree, jamais satisfaite Â». C est le
		// champ sur lequel un `Switch` route -- une valeur, trois branches.
		//
		// Et `neomundiApplied: false` / `effectMeasured: null` rendent la
		// separation STRUCTURELLE : le signal est produit, le consommateur
		// decide, et aucune efficacite n est affirmee.
		decision: result.decision,
	};

	if (output !== 'perSignal') {
		return [
			{
				json: { ...streamItem, signals: result.signals } as unknown as IDataObject,
				pairedItem: { item: i },
			},
		];
	}

	// Un element par signal, PUIS le flux -- dans l ordre de reception, pour
	// qu un Switch puisse router sur chacun sans perdre la chronologie.
	return [
		...result.signals.map((r) => ({
			json: {
				status: 'signal',
				receivedAfterMs: r.receivedAfterMs,
				signal: r.signal,
			} as unknown as IDataObject,
			pairedItem: { item: i },
		})),
		{
			json: streamItem as unknown as IDataObject,
			pairedItem: { item: i },
		},
	];
}

/** Un nombre strictement positif, ou `undefined` -- donc OMIS, jamais zero. */
function positive(v: unknown): number | undefined {
	return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
}

/**
 * Le `request_id` de la cloture, s'il y en a une.
 *
 * ðŸ”´ C'est la jointure avec la preuve : c'est sous cet identifiant que
 * l'observation est persistee, et c'est le meme que portent les signaux
 * intra-generation. Absent quand le flux ne s'est pas clos -- et son absence
 * doit se lire, pas se deviner.
 */
function requestIdOf(done: Record<string, unknown> | null): string | null {
	if (done === null) return null;
	const v = done.request_id;
	return typeof v === 'string' && v !== '' ? v : null;
}

/**
 * `RUNTIME-EXT-51` â€” consigner ce que le workflow a FAIT, et le faire contrÃ´ler.
 *
 * ðŸŸ¢ AUCUNE SOCKET, AUCUNE FACTURE. Cette opÃ©ration ne mesure rien et n'appelle
 * rien : elle confronte une dÃ©claration Ã  la dÃ©cision qui la prÃ©cÃ¨de. Un nÅ“ud
 * NeoMundi qui facturerait en silence serait un piÃ¨ge, alors c'est dit ici.
 *
 * ðŸ”´ ET ELLE NE PREND PAS LE STATUT SUR PAROLE. `recordAction` dÃ©grade un
 * `executed` non attestÃ© en `attempted` : la rÃ¨gle vit dans `core/action.ts`,
 * pas ici, pour que les autres connecteurs en hÃ©ritent sans la recopier.
 *
 * âš  La dÃ©cision est lue sur l'Ã‰LÃ‰MENT ENTRANT (`$json.decision`), lÃ  oÃ¹
 * l'opÃ©ration Â« Observe Governed Generation Â» l'a posÃ©e. Une dÃ©cision absente
 * n'est pas devinÃ©e : la jointure est refusÃ©e et le dit.
 */
function recordActionOne(ctx: IExecuteFunctions, i: number): INodeExecutionData[] {
	const entrant = (ctx.getInputData()[i]?.json ?? {}) as Record<string, unknown>;
	const kind = (ctx.getNodeParameter('actionKind', i, '') as string).trim();

	if (kind === '') {
		// ðŸ”´ Refus EXPLICITE plutÃ´t qu'un enregistrement anonyme : une action
		// sans nom ne se rejoint Ã  rien d'intelligible plus tard.
		return [
			{
				json: {
					status: 'refused',
					refusal: REFUSALS.APPLICATION_ERROR,
					detail:
						'the action needs a name: an unnamed action cannot be joined to ' +
						'anything readable later',
				} as unknown as IDataObject,
				pairedItem: { item: i },
			},
		];
	}

	const opts = ctx.getNodeParameter('actionObservation', i, {}) as Record<string, unknown>;
	const texte = (v: unknown): string | null => {
		const s = typeof v === 'string' ? v.trim() : '';
		return s === '' ? null : s;
	};
	// âš  Une ligne par condition : n8n n'offre pas de liste de chaÃ®nes dans une
	// `collection`, et un sÃ©parateur inventÃ© (virgule, point-virgule) couperait
	// une condition qui en contient un.
	const comparabilite = String(opts.comparability ?? '')
		.split('\n')
		.map((s) => s.trim())
		.filter((s) => s !== '');
	const fenetre = typeof opts.observationWindowMs === 'number' ? opts.observationWindowMs : null;

	const trace = recordAction((entrant.decision ?? null) as never, {
		kind,
		status: ctx.getNodeParameter('actionStatus', i, 'attempted') as never,
		attestedByRequestId: texte(opts.attestedByRequestId ?? ctx.getNodeParameter('attestedByRequestId', i, '')),
		executedAt: texte(opts.executedAt),
		detail: texte(opts.detail),
		observedBeforeRequestId: texte(opts.observedBeforeRequestId),
		observedAfterRequestId: texte(opts.observedAfterRequestId),
		observationWindowMs: fenetre !== null && fenetre > 0 ? fenetre : null,
		arm: (texte(opts.arm) ?? 'unassigned') as never,
		comparability: comparabilite.length > 0 ? comparabilite : null,
	});

	return [
		{
			json: {
				status: 'recorded',
				// ðŸ”´ Le statut RETENU est remontÃ© au premier niveau pour qu'un
				// `Switch` route dessus sans descendre dans la trace -- la mÃªme
				// raison qui a fait remonter `decision.outcome`.
				actionStatus: trace.status,
				actionAttested: trace.attested,
				joinValid: trace.join.valid,
				action: trace,
			} as unknown as IDataObject,
			pairedItem: { item: i },
		},
	];
}
