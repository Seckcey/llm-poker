# Model Poker

Watch two language models play heads-up no-limit Texas Hold’em with play chips. Each model chooses its own legal wager and an optional physical gesture. The characters check their cards, tap the felt, count chips or lean back. Wagers move chips and folds slide cards away. The server keeps the dealer, private cards and model calls separate from the spectator browser.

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

## Install with Docker

On Ubuntu, use a writable checkout and Docker Compose. The first two models run on the CPU and do not require a paid provider account.

```sh
git clone https://github.com/Seckcey/llm-poker.git
cd llm-poker
umask 077
openssl rand -hex 24 > .control-key
docker compose up -d --build
docker compose exec -T ollama ollama pull qwen2.5:1.5b
docker compose exec -T ollama ollama pull llama3.2:1b
docker compose ps
curl --fail http://127.0.0.1:14395/health
```

The web process runs as UID 1000, which must be able to read the Compose secret. On the deployment VM, the account that owns `.control-key` is UID 1000. On a different host, grant that UID read access without opening the file to other users. Use `POKER_PORT` to change the host port. Ollama has its own network service and model volume, with no published port. The match data volume stores the most recent table and completed matches. Back up that volume separately if you want to retain the results.

## Run locally on Windows

Install Node.js 24 and run Ollama locally, then use PowerShell. Change the sample port if already occupied. Set a private controller key in this session.

```powershell
npm ci
npm run build
ollama pull qwen2.5:1.5b
ollama pull llama3.2:1b
$env:PORT = '14395'
$env:CONTROL_KEY = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(24))
npm start
```

Open `http://127.0.0.1:14395`. Use the value of `$env:CONTROL_KEY` privately to unlock controls. `.env.example` lists supported configuration. A custom Ollama server can be set with `OLLAMA_URL` and a comma-separated set of installed models with `MODEL_TAGS`. The backend only selects from the installed, operator-configured model tags and the built-in baseline bot.

## What the benchmark measures

- Each dealt hand starts at 200 chips per seat and blinds of 1/2. The exact deal is played twice with model seat assignments reversed. The button rotates across pairs. Matches support 1–50 pairs.
- **Poker** gives each model its own hole cards, the board, public actions and legal choices. **Poker + Tells** also includes the opponent’s chosen gestures. Human spectators see gestures in either mode.
- Both entrants use the same menu of legal wager sizes, including the minimum raise, up to three pot-based sizes, and all-in. This constrains the size choices while measuring each model’s own decisions.
- Scores use the completed pairs only. Positive **bb/100** means net big blinds won per 100 hands. The approximate 95% interval uses variation across independent pairs. Small samples and degenerate samples can have no useful interval. A single match measures poker performance under the configured conditions.
- An invalid, failed or timed-out response falls back to check when legal, otherwise fold. Faults and response times are recorded. Treat fault-heavy results accordingly.
- Replays can reveal hole cards after both sides of a paired deal finish. A completed JSON export includes actions, gestures, match settings, model digests, hand-level results and the deal seed.
- Restarting the service leaves the saved table available as a replay. Start a fresh match to play again.

Rules reference: [Poker Tournament Directors Association](https://www.pokertda.com/view-poker-tda-rules/). Paired-evaluation background: [Computer Poker Competition methodology](https://poker.cs.ualberta.ca/publications/AAMAS13-baseline.pdf). Model server setup: [Ollama Docker](https://docs.ollama.com/docker).

## Verify

```powershell
npm test
npm run build
npm audit
```

The live interface is in `web/`, dealer and benchmark code in `server/`, and the approved build order in `spec/`. Original table and pose art was generated for this project.
