# NeoMundi pour n8n

**Français** · [English](https://github.com/neomundi-io/n8n-nodes-neomundi/blob/main/README.md)

Votre workflow appelle un modèle. Pouvez-vous retrouver combien de jetons le fournisseur a comptés pour cet appel ? Le nœud NeoMundi distingue un décompte fourni, une estimation et une donnée manquante. Commencez par un contrôle local, sans clé API.

## NeoMundi Agentic Metrology

La [version 0.2.2 du connecteur sur npm](https://www.npmjs.com/package/n8n-nodes-neomundi/v/0.2.2) précise le motif du refus lorsque le fournisseur déclare zéro jeton de sortie. Même si le total est positif, le nœud ne peut pas valider le décompte. Campaign 001 utilise le [build 0.2.0 de référence](https://github.com/neomundi-io/n8n-nodes-neomundi/tree/n8n-v0.2.0-review.2). [Voir la campagne](https://station.neomundi.org/agentic-mission-001.html).

**Importez le workflow, lancez-le sans clé API et retrouvez l’étape qui passe de 151 à 152 jetons.**

Téléchargez le [workflow de comparaison](examples/02_mission_passes.json) avec **Download raw file**. Dans n8n, choisissez **Import from File**, puis **Execute workflow**. Ouvrez le nœud **Compare** et repérez le changement de `tokenCount` sur l’étape `classify`. Les deux passages utilisent des données fictives et ne consomment aucun crédit.

Pour proposer un suivi premium à un client, reliez **Measure Model Interaction** à la réponse du fournisseur dans son workflow. Configurez la clé API NeoMundi dans les identifiants n8n et activez **Submit** sur les appels retenus. Les mesures transmises consomment des crédits. Le livrable pour le client est une comparaison par étape des jetons déclarés par le fournisseur, avec les identifiants des mesures disponibles. Pour convertir les jetons en euros, il faut aussi connaître le tarif applicable.

**Build Mission Manifest** reçoit un item avec `missionId`, `measurementVersions` et les `steps` dans leur ordre d’exécution. Reportez sur chaque étape modèle les champs `tokenCount` et `requestId` de la mesure. Pour les actions et décisions, utilisez les objets issus des opérations NeoMundi correspondantes. **Compare Mission Passes** reçoit un item contenant `passes: [manifesteA, manifesteB]`. Utilisez le même identifiant de mission, des étapes alignées et la même version de mesure connue. Un décompte absent reste inconnu. La sortie indique les changements observés et laisse le succès métier indéterminé.

## Ajouter NeoMundi sur n8n Cloud

NeoMundi est un nœud communautaire vérifié sur n8n Cloud. Activez **Verified Community Nodes** dans le panneau d’administration, puis recherchez **NeoMundi** dans la liste des nœuds du canevas.

## Installer sur n8n auto-hébergé

1. Avec un compte propriétaire ou administrateur, ouvrez **Settings → Community nodes → Install**.
2. Saisissez [`n8n-nodes-neomundi`](https://www.npmjs.com/package/n8n-nodes-neomundi). Lisez l’avertissement sur le code communautaire et choisissez **Install**.
3. Recherchez **NeoMundi** dans la liste des nœuds.

Le premier essai de comptage des jetons a été testé avec la version **0.1.1** sur n8n **2.50.5** auto-hébergé.

## Premier essai sans clé

1. Ouvrez le [workflow d’exemple](examples/00_local_token_usage.json) et cliquez sur **Download raw file**.
2. Dans l’éditeur n8n, choisissez **⋯ → Import from File**, sélectionnez le fichier puis **Execute workflow**.
3. Ouvrez la sortie de **NeoMundi**. Vous devez lire `tokenCount: 5` et `status: not_submitted_local_only`.

L’exemple simule deux jetons en entrée et trois en sortie. **Submit** reste désactivé. Le workflow ne contacte ni le modèle ni l’API NeoMundi.

## Contrôler une réponse réelle

Reliez **Measure Model Interaction** à la réponse d’origine du fournisseur. Un nœud **AI Agent** peut ne renvoyer que le texte final. Gardez **Token Count Source** sur **Automatic** et **Submit** désactivé.

Le [second exemple](examples/01_http_request_provider_usage.json) interroge un serveur Ollama local sur `127.0.0.1:11434` avec `llama3.2:3b`. Vérifiez que le serveur et le modèle sont accessibles depuis le processus n8n, notamment si n8n tourne dans un conteneur. L’exemple chronomètre la requête HTTP et transmet la durée et la réponse au nœud.

Pour explorer ces cas, revenez au premier exemple, fixez **Latency (Ms)** à `120` et remplacez le contenu de **JSON Output** dans **Edit Fields**.

| Entrée | État attendu |
| --- | --- |
| `{"usage":{"prompt_tokens":2,"completion_tokens":3,"total_tokens":5}}` | `not_submitted_local_only` |
| `{"usage":{"prompt_tokens":2,"completion_tokens":0,"total_tokens":2}}` | `not_submitted_invalid_token_count` |
| `{"output":"Paris"}` | `not_submitted_no_token_count` |
| `{"tokenUsageEstimate":{"totalTokens":5}}` | `not_submitted_unverified_token_count` |

## Envoyer une mesure

Créez un identifiant **NeoMundi API** dans **Credentials**, saisissez votre [clé API](https://controltower.neomundi.io/welcome) et contrôlez la destination avant d’enregistrer. L’adresse par défaut est `https://api.neomundi.io`. Le test de connexion interroge `/v1/govern/esi-config` en lecture seule. Gardez les clés dans **Credentials**, hors des workflows exportés.

- **Measure Model Interaction** lit le décompte du fournisseur. Laissez **Provider API Key** vide. Activez **Submit** uniquement pour les données que vous souhaitez transmettre. Une mesure envoyée consomme des crédits. Le contrat signé se demande séparément.
- **Observe Governed Generation** est expérimental. **Run Generation** désactivé permet de prévisualiser la requête. Une génération via NeoMundi exige une **Provider API Key** et peut entraîner une facturation des deux services. Un arrêt anticipé empêche la mesure finale.
- **Record Consumer Action** est expérimental. Il contrôle localement l’action déclarée par le workflow. Une action exécutée exige un identifiant d’observation qui l’atteste.

## Utiliser le nœud avec un agent

Ajouter NeoMundi aux outils d’un agent ne rend pas visible sa consommation interne. Laissez **Submit** et **Run Generation** désactivés pour les essais locaux. Si vous associez des identifiants, gardez la maîtrise de la destination, des options de facturation et des clés.

## Développement

Avec Node.js 24, exécutez `npm ci`, `npm run lint`, `npm test`, `npm run build` puis `npm run test:package`. Ce dernier test installe l’archive compilée dans un dossier temporaire et utilise des données fictives.

[Limites de la mesure (EN)](LIMITATIONS.md) · [Licence MIT](LICENSE) · [Signaler un problème](https://github.com/neomundi-io/n8n-nodes-neomundi/issues)
