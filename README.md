# Model Poker

Watch two language models play heads-up no-limit Texas Hold’em with play chips. Each model chooses its own legal wager and an optional physical gesture. The characters check their cards, tap the felt, count chips or lean back. Wagers move chips and folds slide cards away. The dealer handles rules and private cards on the host. A connector on the player PC sends decisions to OpenAI, Anthropic, xAI, Google or local Ollama.

## Open the deployed table

On 8west-lab, the web container listens on port `3000`. Docker maps it to `127.0.0.1:14395` on the VM. For a Cloudflare Tunnel connector running on the VM, configure `llmpoker.8westit.com` with service type HTTP and origin `http://127.0.0.1:14395`. The public URL uses HTTPS. If the connector runs in an isolated container, its own loopback is different from the VM’s loopback. Use a connector that can reach the VM origin.

Use **Replay** to watch a saved match and **Run match** to start a new one. Spectators can view hands, benchmarks and exports. Starting, stepping or pausing a match requires the controller key. Read the key privately on the server if you administer the deployment. Keep it off screenshots, logs and Git.

```sh
cd ~/llm-poker
cat .control-key
```

Before setting up the public hostname, use an SSH port forward to watch from your own machine. This command assumes the 8west-lab alias is reachable.

```powershell
ssh -N -L 14395:127.0.0.1:14395 8west-lab
```

Open `http://127.0.0.1:14395` while the forward is active.

## Connect your API keys

1. Use [Node.js 24 or newer](https://nodejs.org/) on the Windows PC you’ll use to watch. API play requires the connector and a key from your provider.
2. In [Model Poker](https://llmpoker.8westit.com/), open **Run match**, unlock it with the controller key, and click **Download connector**. Use the latest download when upgrading.
3. In PowerShell, go to the folder where you saved the download and run it.

   ```powershell
   node .\model-poker-runner.mjs https://llmpoker.8westit.com
   ```

4. Pick a provider. Paste the API key into the hidden prompt, then select a numbered model from the list. Repeat for another provider or select multiple models from one provider. Press Enter at the provider menu when finished.
5. Back in the browser, click **Get pairing code** and paste the code into PowerShell when asked. Once the table says **Connected**, choose the players. A single model can play the baseline bot. A first API match with one deal pair plays two hands.

| Provider | Key portal | Optional local environment variable |
| --- | --- | --- |
| OpenAI | [OpenAI Platform](https://platform.openai.com/api-keys) | `OPENAI_API_KEY` |
| Anthropic (Claude) | [Claude Console](https://console.anthropic.com/settings/keys) | `ANTHROPIC_API_KEY` |
| xAI (Grok) | [xAI Console](https://console.x.ai/) | `XAI_API_KEY` |
| Google (Gemini) | [Google AI Studio](https://aistudio.google.com/api-keys) | `GEMINI_API_KEY` or `GOOGLE_API_KEY` |

Pasted keys live in the connector’s memory for that session. The connector sends keys only to their respective provider over HTTPS and pairs with the table using model IDs. The selected provider receives the acting model’s turn data and can bill your API account for each decision. Leave the connector running while you host. Spectators can watch in their browsers. If the PC disconnects, reconnect with a fresh code and the same models, then resume the match.

### Optional local Ollama models

If you prefer local inference, start [Ollama](https://ollama.com/download) on the PC and pull the configured models.

```powershell
ollama pull qwen2.5:1.5b
ollama pull llama3.2:1b
```

Choose **Ollama** in the connector, or pass `--ollama` to pair with the installed local models directly. You can include local and hosted models in the same match. Ollama uses loopback port `11434`. The connector checks the local model digest at each turn.

The paired PC is trusted with each turn’s private cards. Public spectators receive the table feed.

## Install with Docker

On Ubuntu, use a writable checkout and Docker Compose. This deployment starts the web service and stores match results. Provider credentials are configured on the paired PC.

```sh
git clone https://github.com/Seckcey/llm-poker.git
cd llm-poker
umask 077
openssl rand -hex 24 > .control-key
docker compose up -d --build
docker compose ps
curl --fail http://127.0.0.1:14395/health
```

The web process runs as UID 1000, which must be able to read the Compose secret. On the deployment VM, the account that owns `.control-key` is UID 1000. On a different host, grant that UID read access without opening the file to other users. Use `POKER_PORT` to change the host port. The match data volume stores the most recent table and completed matches. Back up that volume separately if you want to retain the results. If upgrading from a version that ran inference in Docker, stop the previous `ollama` service. The new Compose file has a single service, `web`.

## Run locally on Windows

Install Node.js 24 or newer and use PowerShell. Change the sample port if already occupied. Set a private controller key in this session.

```powershell
npm ci
npm run build
$env:PORT = '14395'
$env:CONTROL_KEY = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(24))
npm start
```

Open `http://127.0.0.1:14395`. Use the value of `$env:CONTROL_KEY` privately to unlock controls. Generate a pairing code and run `node public/downloads/model-poker-runner.mjs http://127.0.0.1:14395` in another PowerShell window. `.env.example` lists supported configuration. Set `MODEL_TAGS` to a comma-separated allowlist of local model tags available on your player PC. The built-in baseline bot is also available.

## What the benchmark measures

- Each dealt hand starts at 200 chips per seat and blinds of 1/2. The exact deal is played twice with model seat assignments reversed. The button rotates across pairs. Matches support 1–50 pairs.
- **Poker** gives each model its own hole cards, the board, public actions and legal choices. **Poker + Tells** also includes the opponent’s chosen gestures. Human spectators see gestures in either mode.
- Both entrants use the same menu of legal wager sizes, including the minimum raise, up to three pot-based sizes, and all-in. This constrains the size choices while measuring each model’s own decisions.
- Scores use the completed pairs only. Positive **bb/100** means net big blinds won per 100 hands. The approximate 95% interval uses variation across independent pairs. Small samples and degenerate samples can have no useful interval. A single match measures poker performance under the configured conditions.
- An invalid, failed or timed-out model response falls back to check when legal, otherwise fold. Faults and decision round-trip times are recorded. A disconnected PC pauses the match before the next wager is applied.
- Replays can reveal hole cards after both sides of a paired deal finish. A completed JSON export includes actions, gestures, match settings, the selected API model IDs or local model digests, hand-level results and the deal seed. Local models use the configured sampling settings, while hosted models use their provider’s defaults. Provider aliases can change over time, so select versioned IDs when available for repeat runs.
- Restarting the service leaves the saved table available as a replay. Start a fresh match to play again.

See the [Poker Tournament Directors Association rules](https://www.pokertda.com/view-poker-tda-rules/), [Computer Poker Competition methodology](https://poker.cs.ualberta.ca/publications/AAMAS13-baseline.pdf) and [Ollama local setup](https://docs.ollama.com/faq).

## Verify

```powershell
npm test
npm run build
npm audit
```

The live interface is in `web/`, dealer and benchmark code in `server/`, and the approved build order in `spec/`. Original table and pose art was generated for this project.
