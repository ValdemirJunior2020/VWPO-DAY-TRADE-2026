# Hermes Agent · optional local paper reviewer

Select the bright pink **Hermes Agent** button. The existing portfolios, starting capital, rules, market-data scanner and paper fills are unchanged. This feature sends only a bounded paper snapshot to the local Hermes Agent gateway and never uses Robinhood, Alpaca order endpoints, or Lion's live data. Hermes output is unverified research, not a trading signal. It is saved separately in `data/hermes-research.json` (up to ten reviews). No automatic model-driven order or self-modifying strategy.

## Setup (one-time, not run by this project)

1. Install the actual [Nous Research Hermes Agent](https://github.com/NousResearch/hermes-agent) according to its Windows/platform instructions. Create a **dedicated isolated** profile/environment for VWPO. Do not reuse a general-purpose agent with shell, files, network browsing, MCP, credential access, or access to your trading directories. The web app cannot verify Hermes' internal permission configuration: enforce isolation at the OS/container level. Allow only the local Ollama connection and the localhost API listener; do not mount the trading project or secrets into Hermes.
2. Configure the dedicated agent's primary model with the [local provider instructions](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/integrations/providers.md): `model.default: qwen3.5:9b`, `model.provider: custom`, `model.base_url: http://127.0.0.1:11434/v1` (if isolated, use the appropriate private address for the local Ollama server). Disable cloud fallback, auxiliary paid providers, all tools/skills/MCP, scheduled jobs and messaging integrations. No provider keys are needed for local Ollama. Verify no external network or trading directory access before enabling. Hermes versions differ; use the current tool restriction/profile docs rather than blindly copying a toolset configuration.
3. Configure the [Hermes API server](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/user-guide/features/api-server.md) in that dedicated environment: `API_SERVER_ENABLED=true`, `API_SERVER_HOST=127.0.0.1`, `API_SERVER_PORT=8642`, `API_SERVER_MODEL_NAME=hermes-agent`, and a unique random `API_SERVER_KEY` (at least 16 characters). Launch its gateway. If using a container/WSL, expose only the localhost port to Windows, not the LAN. Confirm the gateway works with a synthetic test request before sharing paper data.
4. In the existing VWPO `.env` (do not replace it), add:
   ```dotenv
   VWPO_HERMES_RESEARCH_ONLY=1
   VWPO_HERMES_API_KEY=your-dedicated-local-gateway-token
   ```
   This is an explicit acknowledgement that the gateway is isolated as described above. Never put live or paper broker credentials into Hermes.
5. Restart **only** the Alpaca research lab, open the pink tab, and click Run Hermes review. It does not start automatically. Inference shares GPU resources with Ollama/Lion; run manually when convenient. A gateway timeout, invalid output or missing evidence does not stop paper scanning. If Hermes is unavailable, the dashboard reports that rather than falling back to a paid or fake service.

The connector uses a fixed loopback endpoint, refuses redirects, sends no arbitrary prompts or external article text, validates a bounded structured JSON report, and keeps previous reports as unverified historical context. It never feeds a review into the trading engine. An OS-isolated Hermes gateway is still required; loopback alone does not restrict what the gateway itself can do.

## Install integration
The integration is intentionally limited to a separate Git branch; compare local changes before applying it. Run `npm test` and `npm run build` in the updated source, restart only VWPO (port 8796). Leave Lion (8790) and existing .env/data untouched. Do not initialize live execution. 
