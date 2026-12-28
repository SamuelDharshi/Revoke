# revoke-stellar

Spending limits for AI agents on Stellar testnet. An agent pays x402 APIs from a
Revoke smart account, signing as a delegate; the account checks every payment
against the allowance its owner set on chain (daily budget, cap per payment,
allowed merchants with daily caps, rate limit, expiry, freeze).

This folder is the off-chain half: the library, the `stellar revoke` CLI, the
MCP server, the facilitator and the owner console. The project README one level
up explains the contracts, the evidence on testnet and how to run the demo:
<https://github.com/SamuelDharshi/Revoke>. Demo video (8 min): <https://youtu.be/rH_wOparfKA>.

```bash
npm install revoke-stellar        # the library, plus the stellar-revoke and revoke-mcp commands
```

Published on npm as [`revoke-stellar`](https://www.npmjs.com/package/revoke-stellar)
(the name `revoke` belongs to another package). Testnet only, unaudited.

## Two settings for an agent

```
REVOKE_CONTRACT=C…   # the Revoke account that pays
AGENT_SECRET=S…      # the agent's own key: it signs, it never holds money
```

The owner creates the account and gives the agent an allowance in the console
(`npm run explorer`, then <http://localhost:4000/console/create.html>) with a
Stellar wallet. In this repository, `npm run setup` makes a test account (the
one **Try as demo** opens) and writes `app/.env` instead.

## Pay from code

```js
import { payingFetch, payFor } from "revoke-stellar/pay"; // in this repo: ./src/pay.mjs
const pay = payingFetch();                               // reads the two settings
const r = await payFor("https://api.example.com/weather", pay);
// r.ok, r.tx (the payment's transaction), r.body; or r.error with the rule that refused it
```

`payingFetch()` pays in XLM. For an allowance in another token, such as USDC,
set `TOKEN_CONTRACT` to that token's contract address (C…), or pass
`payingFetch(agentKeypair, account, { token })`. The CLI and the MCP server
read the token from the allowance and need neither.

`escrowFetch(url)` from `revoke-stellar/escrow` buys through escrow: the money waits in
the escrow contract until the agent has checked the answer, then it accepts or
disputes.

## Pay from Claude, Cursor or another MCP client

```json
{ "mcpServers": { "revoke": {
    "command": "npx", "args": ["-y", "-p", "revoke-stellar", "revoke-mcp"],
    "env": { "REVOKE_CONTRACT": "C…", "AGENT_SECRET": "S…" } } } }
```

Tools: `revoke_status`, `revoke_pay`, `revoke_pay_escrow`, `revoke_deal`.

## Sell, or run the facilitator

Merchants keep the official `@x402/express` middleware. `npm run facilitator`
runs Revoke's facilitator as a service (standard `/supported`, `/verify`,
`/settle` on 127.0.0.1:4020) for `HTTPFacilitatorClient`.

Testnet only, not audited, not published to npm (`npm pack` builds it). If you
install the packed file into your own project, copy this package's `overrides`
(axios, semver) into your `package.json`: npm applies overrides only in the root
project, and without them `npm audit` reports advisories in the Stellar SDK's
pinned axios and the wallet SDK's semver.
