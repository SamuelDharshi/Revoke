# Draft: launch post for Stellar and x402 developers

*Status: draft, not posted.*

---

## Give your AI agent a spending limit it can't get around

If your agent pays for APIs over x402, it needs money. The usual answer is a
funded key in the agent's environment, which means a bug, a loop or a
prompt injection can spend all of it.

Revoke is a different answer, built on Stellar's Protocol 27 delegated
authentication. The money stays in a smart account the owner controls. The
agent gets its own key and an **allowance**, and the account checks every
payment on chain, in `__check_auth`, before any money moves:

- a daily budget and a cap per payment
- a list of merchants, each with its own daily cap
- one token, an expiry, and a rate limit (for example 3 payments a minute)
- a freeze switch, for the owner and for a guardian key that can freeze but never spend

A refused payment never reaches the chain, and the agent is told which rule
said no ("3 is over the 2 per-payment cap").

### The change in your agent

```js
import { payingFetch } from "./src/pay.mjs";
const pay = payingFetch();   // reads REVOKE_CONTRACT and AGENT_SECRET
const res = await pay("https://api.example.com/weather");
```

`pay` behaves like `fetch`. When the API answers `402 Payment Required`, the
agent signs as a delegate of the account, and the facilitator submits it.

### When the answer's quality matters

Some merchants sell through **escrow**: the price waits in an escrow contract
while the agent checks the answer. A good answer is accepted and the merchant
is paid; a bad one is disputed and a judge named in the deal decides. If the
agent says nothing, the merchant claims after a short window.

### In Claude or Cursor

The Revoke MCP server gives a model four tools: `revoke_status`,
`revoke_pay`, `revoke_pay_escrow` and `revoke_deal`. Because the account
enforces the limits, a model that is confused or tricked still cannot spend
past the allowance. (We tested it with the MCP SDK's own client; try it in
your app and tell us how it goes.)

### For API sellers

Keep the official `@x402/express` middleware. Point it at a facilitator that
understands Revoke accounts: ours runs as a standalone service with the
standard `/verify` and `/settle` API (`npm run facilitator`).

### Try it on testnet

With Node and the Varial wallet:

```bash
git clone https://github.com/SamuelDharshi/Revoke && cd Revoke/app && npm install
npm run explorer   # open http://localhost:4000/console/create.html
```

The page creates your account, funds it, turns on escrow and gives your agent
an allowance, one wallet approval per step. The full demo (merchants, a
scripted agent, escrow, an auto-freeze) is `npm run setup && npm run demo`;
see the README.

### Status

Stellar testnet only, not audited. The account creation page was clicked
through by hand in Varial on the live site, each step approved in the
extension. Taking money out works with the browser's test key; Varial
refuses to sign it, because the authorization is the smart account's, not
the wallet's own address. Only Varial is supported. Not yet on npm. Every
on-chain claim in the README links to a testnet transaction.

https://github.com/SamuelDharshi/Revoke
