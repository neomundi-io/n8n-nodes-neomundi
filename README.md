# NeoMundi for n8n

**English** · [Français](https://github.com/neomundi-io/n8n-nodes-neomundi/blob/main/README_FR.md)

Find out which AI calls in your workflow have a token count from the model provider. Check the response locally, inspect missing or estimated usage, then decide which calls to send to NeoMundi.

## NeoMundi Agentic Metrology

[Connector 0.2.2 on npm](https://www.npmjs.com/package/n8n-nodes-neomundi/v/0.2.2) clarifies the refusal message when the provider reports zero completion tokens. Even with a positive total, the node cannot verify the count. Campaign 001 uses the [0.2.0 reference build](https://github.com/neomundi-io/n8n-nodes-neomundi/tree/n8n-v0.2.0-review.2). [View the campaign](https://station.neomundi.org/agentic-mission-001.html?lang=en).

**Import the workflow, run it without an API key, and find the step that goes from 151 to 152 tokens.**

Download the [comparison workflow](examples/02_mission_passes.json) using **Download raw file**. In n8n, choose **Import from File**, then **Execute workflow**. Open the **Compare** node and find the change in `tokenCount` for the `classify` step. Both passes use synthetic data and consume no credits.

To offer premium monitoring to a client, connect **Measure Model Interaction** to the provider response in their workflow. Store the NeoMundi API key in n8n credentials and enable **Submit** for the selected calls. Submitted measurements use credits. Give the client a step-by-step comparison of provider-reported token counts with the available measurement IDs. Converting tokens into money also requires the applicable provider rates.

**Build Mission Manifest** accepts one item with `missionId`, `measurementVersions` and ordered `steps`. Map the upstream model measurement’s `tokenCount` and `requestId` to its step. Supply action and decision objects from the corresponding NeoMundi operations. **Compare Mission Passes** accepts one item containing `passes: [manifestA, manifestB]`. Compare passes with matching mission IDs, aligned steps and the same known measurement version. Missing counts remain unknown. The output lists changes and leaves business success undetermined.

## Add NeoMundi on n8n Cloud

NeoMundi is a verified community node on n8n Cloud. Enable **Verified Community Nodes** in the admin panel, then search for **NeoMundi** in the canvas node picker.

## Install on self-hosted n8n

Open **Settings → Community nodes → Install** as the instance owner or an administrator. Enter [`n8n-nodes-neomundi`](https://www.npmjs.com/package/n8n-nodes-neomundi), review the community code notice and choose **Install**. Search for **NeoMundi** in the node picker.

The first-run token counting example was tested with version **0.1.1** on self-hosted n8n **2.50.5**.

## First run without a key

1. Download the [sample workflow](https://github.com/neomundi-io/n8n-nodes-neomundi/blob/main/examples/00_local_token_usage.json) using **Download raw file**.
2. In the editor, choose **⋯ → Import from File**, select the file and click **Execute workflow**.
3. Open **NeoMundi** and check for `tokenCount: 5` and `status: not_submitted_local_only`.

The sample uses two input tokens and three output tokens from synthetic data. **Submit** is off. This workflow makes no model or NeoMundi API requests.

## Check a real model response

The [HTTP Request workflow](https://github.com/neomundi-io/n8n-nodes-neomundi/blob/main/examples/01_http_request_provider_usage.json) calls a local Ollama server at `127.0.0.1:11434` with `llama3.2:3b`. The server and model must be available from the n8n process. If n8n runs inside a container, verify the endpoint first. This example starts a timer before the HTTP call and passes the resulting duration and provider response to **Measure Model Interaction**.

Keep **Token Count Source** on **Automatic** and **Submit** off. To test the following inputs, return to the offline sample. Set **Latency (Ms)** to a fixed value of 120 in NeoMundi before replacing the JSON in Edit Fields.

| Input in JSON Output | Expected status |
| --- | --- |
| `{"usage":{"prompt_tokens":2,"completion_tokens":3,"total_tokens":5}}` | `not_submitted_local_only` |
| `{"usage":{"prompt_tokens":2,"completion_tokens":0,"total_tokens":2}}` | `not_submitted_invalid_token_count` |
| `{"output":"Paris"}` | `not_submitted_no_token_count` |
| `{"tokenUsageEstimate":{"totalTokens":5}}` | `not_submitted_unverified_token_count` |

An AI Agent may expose only the final text. Connect the node to the original provider response when you need the usage data. See [measurement limits](https://github.com/neomundi-io/n8n-nodes-neomundi/blob/main/LIMITATIONS.md).

## Credentials

Create a **NeoMundi API** credential and enter your [API key](https://controltower.neomundi.io/welcome). Verify the destination before saving. The default is `https://api.neomundi.io`. Testing the connection uses a read-only request to `/v1/govern/esi-config`. Store keys in credentials and keep them out of exported workflows.

- **Measure Model Interaction** reads the provider's usage. Leave **Provider API Key** empty. Enable **Submit** only for data you intend to transmit. A submitted measurement uses NeoMundi credits. Obtaining a signed contract is a separate step.
- **Observe Governed Generation** is experimental. It requires a **Provider API Key** when you run a generation through NeoMundi. Leave **Run Generation** off to preview the request. Running it can incur provider and NeoMundi charges. Early stops prevent a closing measurement.
- **Record Consumer Action** is experimental. It checks a workflow's reported action locally. An executed action requires an attesting observation ID.

## Using the node as a tool

The node can appear in the AI tool picker. Adding it to an agent does not expose the agent's hidden token usage. Keep **Submit** and **Run Generation** at their default off values for local checks. If you connect credentials, review which operations and input fields the agent can control. Avoid delegating the destination, billing switches or credentials to a model.

## Development

Use Node.js 24 for the test suite. Run `npm ci`, `npm run lint`, `npm test`, `npm run build` and `npm run test:package`. The package test installs the compiled archive in a temporary directory and exercises it with synthetic data.

[MIT license](LICENSE) · [Report a problem](https://github.com/neomundi-io/n8n-nodes-neomundi/issues)
