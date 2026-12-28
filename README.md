<p align="center"><img src="docs/images/logo.png" alt="Revoke logo" width="128"></p>

# Revoke

[![ci](https://github.com/SamuelDharshi/Revoke/actions/workflows/ci.yml/badge.svg)](https://github.com/SamuelDharshi/Revoke/actions/workflows/ci.yml)

![Revoke: your agent, your money, your rules](docs/images/banner.png)

**An allowance for your AI agent that you can take back instantly.**

- **Demo video (8 min):** <https://youtu.be/rH_wOparfKA>
- **Live site (testnet):** <https://revoke-stellar.vercel.app>
- **npm:** [`revoke-stellar`](https://www.npmjs.com/package/revoke-stellar) (the library, the `stellar revoke` CLI and the MCP server)
- **Built on:** Stellar, Soroban, Protocol 27 "Zipper" delegated auth, x402

[![Watch the demo video: setup, every rule, two agents, proof on Stellar Expert](https://img.youtube.com/vi/rH_wOparfKA/maxresdefault.jpg)](https://youtu.be/rH_wOparfKA)

*The demo video: an end user sets up an account and an agent on the live site, every rule is tested live, two agents share one account, and every step is checked on Stellar Expert.*

## The problem

- AI agents now pay for things on their own: API data, reports, services.
- To pay, an agent needs a **funded wallet or key**.
- One bug, an endless loop or a malicious prompt can **drain that wallet**, and by the time you notice it is too late.

## The solution

- Your money stays in a **Revoke smart account on Stellar that you own**. The agent never holds it.
- The agent gets only an **allowance**, checked by the contract on every payment:
  - a **daily budget** and a **cap per payment**;
  - **approved merchants only**, each with its own daily cap;
  - a **rate limit** (at most N payments in any window);
  - **one token** and an **expiry date**.
- A payment inside the limits settles in seconds. One outside them is **refused, with the reason, and no money moves**.
- **One account, many agents:** each agent has its own key, allowance and spending count.
- The owner can **freeze all agents** or **revoke** one while the others keep working, in one transaction.

## Why now

- In 2026, agents started paying for APIs over **x402** on Stellar.
- **Protocol 27 "Zipper"** added delegated auth: the agent signs as a *delegate* of the smart account, and the account's `__check_auth` decides whether that signature may move money. A smart account can trust an agent's own key without handing it the funds.
- Stellar payments settle in seconds, with fees of 0.0017 to 0.0077 XLM for the testnet x402 payments below.

## Who it's for

| User | Their problem | What Revoke gives them |
|---|---|---|
| Developer whose agent buys API data over x402 | A bug or a bad prompt can drain a wallet the agent holds | Hard daily and per-payment caps, a rate limit and a merchant list the agent cannot get around |
| People who let Claude, Cursor or another MCP client spend | No limit on what the assistant can pay | An MCP pay tool that can only spend within the owner's rules |
| Startup running several agents | Shared keys, no per-agent budgets | One account, a separate allowance per agent, one-click revoke |
| Agent platform hosting agents for customers | Holding customer funds is a liability | Customers keep the funds; the platform signs only within each customer's rules |
| API seller | Wants agents as paying customers | Standard x402, paid from accounts with enforced limits |

Nobody outside the team uses Revoke yet. Who to reach first, and how, is in the [go-to-market notes](docs/go-to-market.md).

## Features

- **Smart account with allowances:** grant, scope, expire and revoke per agent.
- **Many agents per account:** each with its own key, rules and spending count; revoke one without touching the others ([proof below](#proof-on-stellar-expert-two-agents-one-account)).
- **Freeze and revoke:** one transaction each. An optional **guardian (watcher) key** freezes on a burst of payments and can never spend.
- **x402 from a smart account:** a facilitator that accepts delegate-signed payments (the official one rejects them).
- **Escrow with a judge:** the agent pays into a deal and checks the answer; a bad answer is disputed and the judge decides.
- **Three ways for an agent to pay:** the `payingFetch()` JavaScript library, the `stellar revoke` CLI, and an **MCP server** for Claude, Cursor and other MCP clients.
- **Web console:** create an account with the Varial wallet or a browser test key (no Rust, Stellar CLI or key import), give an agent an allowance, and watch it pay or be refused, live.

## Architecture

![Architecture: owner, Revoke smart account, agent, merchant, facilitator, guardian, escrow](docs/images/architecture.jpg)

- **Owner:** owns the account; grants allowances, freezes, revokes, adds and takes out money.
- **AI agent:** holds only its own delegate key. It has no funds.
- **Merchant:** sells data over x402. **Facilitator:** submits each payment to Stellar.
- **Revoke smart account (Soroban):** checks every rule in `__check_auth` before money moves.
- **Guardian watcher:** may freeze, never spend. **Escrow + judge:** holds money until the data is checked.

## How one payment flows

![Payment flow: request, 402, delegate signature, facilitator, rule check, paid or refused](docs/images/workflow.jpg)

1. The agent asks a merchant for data (`GET /weather`).
2. The merchant answers **402 Payment Required**.
3. The agent signs the payment as a delegate of the account.
4. The facilitator submits it to Stellar.
5. The smart account checks every rule on chain.
6. Inside the limits, the merchant is paid and returns the data. Outside them, the payment is refused, with the reason.

## Screenshots (live site, Stellar testnet)

| | |
|---|---|
| ![Home page of the live site](docs/images/screenshot-landing.jpg) | ![Setting an allowance on the Create page](docs/images/screenshot-allowance.jpg) |
| **Home page:** try the site's agent, or create your own account | **Allowance:** budget, cap, rate limit, expiry and merchants, in plain words before saving |
| ![The agent's payment, paid](docs/images/screenshot-paid.jpg) | ![A payment refused by the rate limit](docs/images/screenshot-refused-rate-limit.jpg) |
| **Paid:** the agent pays 0.1 XLM from the owner's account | **Refused:** a 3rd payment within a minute, refused by the rate limit |
| ![The account frozen in the console](docs/images/screenshot-frozen.jpg) | ![The allowance on chain in Stellar Expert](docs/images/screenshot-stellar-expert-allowance.jpg) |
| **Frozen:** one click, and no agent can pay | **On chain:** Stellar Expert shows the `grant` call with every limit |

## Proof on Stellar Expert: one account, every rule

Recorded on the live site on 27 December 2026 (UTC) with a new account,
[`CAXUVE3V…LKJJ`](https://stellar.expert/explorer/testnet/contract/CAXUVE3VON4A2FZ4IAZALKTP65AEW6H556VWVBVN44IZXVJ5GNG5LKJJ).
A script clicked through the Create page and the console in headless Chrome.
The owner and the agent were keys the page made and kept in that browser, so
every owner step was signed by the browser test key, and the agent's payments
were authorized by the agent's browser key and submitted by the site's
facilitator. Each hash was checked as successful on Horizon.

The allowance: 0.6 XLM a day, at most 0.25 per payment, at most 2 payments in
any 60 seconds, 30 days, only Merchant A (0.15 a day) and Merchant B (5 a day).

| Step | Result | Transaction |
|---|---|---|
| Agent buys the weather from Merchant A, 0.1 XLM | ✅ paid | [`80730213…`](https://stellar.expert/explorer/testnet/tx/80730213b48077277b1486d4a0dd366427c8c47a8441410dc40a169813b0bd2b) |
| Agent buys a headline from Merchant B, 0.2 XLM | ✅ paid | [`988812dc…`](https://stellar.expert/explorer/testnet/tx/988812dc27e0c48d3ca825fd85b994a7b5e2c7ba70ed3f54d577817104d5da35) |
| Another headline, right away | ❌ "rate limit: at most 2 payments in any 60s" | none: no money moved |
| Data feed from Merchant C | ❌ "this merchant is not on the agent's allowed list" | none |
| Premium report, 3 XLM | ❌ "3 is over the 0.25 per-payment cap" | none |
| Another weather from Merchant A | ❌ "this merchant's daily cap would be exceeded (0.1 of 0.15)" | none |
| Another headline after 0.5 XLM spent | ❌ "the daily budget would be exceeded (0.5 of 0.6 already spent)" | none |
| Owner freezes the account | ✅ frozen | [`06edade8…`](https://stellar.expert/explorer/testnet/tx/06edade82cbd822887d44473c1e40b5bd1ad9665528e5b941ea26013cc5fd94f) |
| Agent tries to pay while frozen | ❌ "the account is frozen" | none |
| Owner unfreezes | ✅ | [`c5d5faff…`](https://stellar.expert/explorer/testnet/tx/c5d5faff438e3bc85a991d19961a2c7e9f5b67c9470efa251ae7bd736a6c968d) |
| Owner revokes the agent | ✅ allowance gone | [`c2db5fb6…`](https://stellar.expert/explorer/testnet/tx/c2db5fb6a175bd1af42c80ae5a9c4c0e4d1f3c7a2dcfb9e1cef5dcd21638b6b9) |

![A payment on Stellar Expert](docs/images/screenshot-stellar-expert-payment.jpg)

## Proof on Stellar Expert: two agents, one account

Recorded on the live site on 28 December 2026 (UTC) with another new account,
[`CCXYQQNU…VODZQ`](https://stellar.expert/explorer/testnet/contract/CCXYQQNUZOOY4CGLJFKMXCV3YQXCDSCBJC4NCDFAQFTM755FGS3VODZQ).
The same script drove the Create page and the console in headless Chrome, and
every owner step was signed by the browser test key.

- **Agent 1** is the browser's agent key. Its allowance: 1 XLM a day, at most 0.25 per payment, at most 3 payments in any 60 seconds, Merchants A and B (5 a day each).
- **Agent 2** is a separate key the script generated and funded with friendbot. Its allowance: 0.5 XLM a day, at most 0.15 per payment, at most 3 payments in any 60 seconds, Merchant A only (0.5 a day). Agent 2 paid from a terminal with the `stellar revoke` CLI (`app/bin/stellar-revoke.mjs pay <url>`, with `REVOKE_CONTRACT` and its own `AGENT_SECRET`), and the site's facilitator submitted its payment.

Each hash was checked as successful on Horizon.

| Step | Result | Transaction |
|---|---|---|
| Owner gives agent 1 its allowance | ✅ | [`f005b983…`](https://stellar.expert/explorer/testnet/tx/f005b9836e462bdfe6abf261c6748a61490658a71376509d5a4fd1787484c6ea) |
| Owner gives agent 2 a smaller allowance | ✅ | [`11377aeb…`](https://stellar.expert/explorer/testnet/tx/11377aebc807b8b3fb52dbf4d0f22c17f19b7c5385321ee7b3cecaa0b844f109) |
| Agent 1 buys the weather from Merchant A, 0.1 XLM | ✅ paid | [`3ee8559f…`](https://stellar.expert/explorer/testnet/tx/3ee8559f509e615440879e28d9a47c031f274dd73e06a34815719b8f856aea62) |
| Agent 2 (CLI) buys the weather from Merchant A, 0.1 XLM | ✅ paid | [`fd1feafd…`](https://stellar.expert/explorer/testnet/tx/fd1feafdd35c685543a58b90f5f5d0d8cf5265186eb3e7120e14ab3a46cc7d40) |
| Agent 2 (CLI) tries a headline from Merchant B | ❌ "this merchant is not on the agent's allowed list" | none: no money moved |
| Owner revokes agent 2 only | ✅ agent 2's allowance gone | [`bf7e7b52…`](https://stellar.expert/explorer/testnet/tx/bf7e7b52fa9108d3c8f1678abb6c4e97adfd1d04d3f89b3cb7ee7df3d8786939) |
| Agent 2 (CLI) tries to pay again | ❌ "this agent has no allowance (never granted, or revoked)" | none |
| Agent 1 buys a headline from Merchant B, 0.2 XLM | ✅ paid: agent 1 was not affected | [`39b5c9b6…`](https://stellar.expert/explorer/testnet/tx/39b5c9b66e8abe028a943a7598d863f12bf0bc9510d314f47e8317f5558ad0f4) |

| | |
|---|---|
| ![Two agents with their own limits on the Agents page](docs/images/screenshot-two-agents.jpg) | ![Agent 2 pays and is refused from the terminal](docs/images/screenshot-agent2-cli.jpg) |
| **Two agents, two sets of rules:** each one's spending is tracked on its own | **Agent 2 in a terminal:** paid at Merchant A, refused at Merchant B (real CLI output; its secret is hidden) |

More deployments and transactions, each labelled by who signed, are in
[On-chain evidence](#on-chain-evidence-stellar-testnet) below.

## Try it

- **Watch first:** the [8-minute demo video](https://youtu.be/rH_wOparfKA) shows every step below on the live site.
- **In two minutes:** open <https://revoke-stellar.vercel.app>, press **Buy the weather** (paid), then **Pay a merchant it may not pay** (refused). Each result links its transaction.
- **Your own account:** press **Create your account**, use the Varial wallet or a test key in your browser, give your agent an allowance, and try every rule yourself in **Try your agent now**.
- **On your machine:** `cd app && npm install && npm run explorer` serves the same app at <http://localhost:4000>. `npm run quickstart && npm start` sets up a test account with Node alone (no Rust) and runs the merchants and the agent. Full steps are in [How to run](#how-to-run).

## What works today (testnet)

| Piece | Status |
|---|---|
| Smart account with Zipper delegated auth: grant, scope, expire, revoke | ✅ deployed, 36 contract tests |
| Policies: daily budget, per-call cap, **on-chain sliding-window rate limit**, merchant allowlist with per-merchant daily caps, single allowed token | ✅ enforced in `__check_auth` |
| Several agents per account, each with its own allowance | ✅ |
| Classic Stellar assets through their Stellar Asset Contract, including ones that need trustlines (`npm run setup -- --asset …`) | ✅ native XLM, and TESTDOLLAR, a test asset with trustlines like USDC, both paid end to end (hashes below) |
| Circle's testnet USDC | ⚠️ setup adds the trustlines and stops until the owner has USDC from the faucet; not yet run with faucet USDC |
| Owner key rotation (`set_owner`, both keys sign), guardian replacement, fund and withdraw | ✅ |
| Refused payments say which rule refused them | ✅ e.g. "3 is over the 2 per-payment cap" |
| Agent pays x402 endpoints from the smart account | ✅ real testnet payments (hashes below) |
| x402 facilitator that accepts Zipper delegated credentials | ✅ local, extends the official `@x402/stellar` one (see *How x402 works here*) |
| Explorer: every agent, payment and policy change, labelled by rail, on a landing page plus owner console pages | ✅ `http://localhost:4000` (console at `/console/`) |
| Owner console in the explorer: grant, revoke, freeze, unfreeze, accept or dispute escrow deals, add money and take it out | ✅ in **Try as demo**, with the owner key `npm run setup` wrote to `app/.env` (that account only), or signed by the owner's wallet: the browser test key, which took money out for real on the live site, or Varial (formerly Freighter), which cannot sign a direct *Take out*, so the console takes money out through a one-time allowance instead (clicked through by hand in Varial on the live site on 27 December 2026, with Freeze and Unfreeze, each approval by the account's owner, a team member; also run by a script through a local console and through the live site); refuses requests from other websites |
| **Create an account with a wallet** (`/console/create.html`): test XLM from friendbot, then create the account from the code already on testnet, add money, turn on escrow and give an agent an allowance, each one transaction the wallet signs | ✅ clicked through by hand in Varial on the live site on 26 December 2026, each approval by the account's owner, a team member; also run end to end by a browser test with a stand-in wallet holding a throwaway key, and on the live site with the browser test key in headless Chrome (hashes below) |
| **Your own agent on the Create page** (a console with the test shop, such as the live site): an agent key made and kept in the browser gets an allowance from the owner, then buys from the test shop over x402, paying from the owner's account | ✅ clicked through by a script in headless Chrome with the browser test key, on a console started with the test shop on and on the live site (hashes below); a browser test checks the page's signature against the live site; not yet clicked through by hand |
| **Test key wallet**: no wallet to install. The page makes a Stellar key, keeps it in the browser and signs with it, for testnet only | ✅ `public/wallet.js`; it refuses other networks and other addresses, and its secret can be copied for the CLI |
| **Live payments on the hosted site**: visitors make the site's agent pay test merchants from the site's own account (live weather from Open-Meteo, the top Hacker News story), and watch the contract refuse a payment over the cap or to a merchant not on the list | ✅ <https://revoke-stellar.vercel.app>, real testnet payments (hashes below); the owner key is not on the host |
| One console for many Revoke accounts: the account `npm run setup` made (**Try as demo**) and accounts created on the Create page, each with its own events, watcher and alerts | ✅ up to 25; the console refuses contracts that do not run the Revoke account code |
| **MCP server** (`npm run mcp`): `revoke_status`, `revoke_pay`, `revoke_pay_escrow`, `revoke_deal` for Claude, Cursor and other MCP clients | ✅ real testnet payments driven by the MCP SDK's own stdio client (hashes below); not yet tried inside Claude Desktop or Cursor |
| **Standalone facilitator** (`npm run facilitator`): the standard x402 facilitator API for any merchant's `HTTPFacilitatorClient` | ✅ settled a real testnet payment over HTTP; runs on your machine, nobody hosts it |
| npm package for agent developers, [`revoke-stellar`](https://www.npmjs.com/package/revoke-stellar): `revoke-stellar/pay`, `revoke-stellar/escrow`, `revoke-stellar/facilitator`, the `revoke-mcp` and `stellar-revoke` commands | ✅ version 0.1.0 published on 27 December 2026 from a team member's npm account; installed from npm in an empty folder, and `stellar-revoke` ran |
| Alerts on unusual spending with automatic freeze | ✅ guardian key freezes on a payment burst; alerts (no freeze) for the same price paid to one merchant 4 times in 30 min, and for disputes. On the hosted site, the watcher freezes accounts that chose it while someone has the account open, or when a check calls `/api/watch`. That check is set to every 5 minutes on GitHub Actions, but by 26 December 20:40 UTC GitHub had started it on schedule only once (18:45 UTC); the freeze below came from a run started by hand |
| **Escrow with a judge**: the agent pays into a deal, checks the answer, then accepts or disputes; a judge settles disputes; the merchant claims after the window if nobody acts | ✅ second contract `revoke-escrow`, 15 tests, plus 10 integration tests in the account; paid end to end on testnet (hashes below) |
| Agent checks the answer before accepting (status, JSON, required fields, freshness) | ✅ `app/src/checks.mjs` |
| Duplicate guard: the same paid GET within 10 minutes is answered from memory instead of paying again | ✅ in the x402 client |
| Stellar CLI plugin (`stellar revoke …`) for agent checkout and owner controls | ✅ |
| **Setup with Node only** (`npm run quickstart`): fresh keys with friendbot XLM, an account deployed from the account code already on testnet, its allowance and escrow through the public escrow contract with a judge key of your own; then `npm start` | ✅ run end to end on testnet on 25 December 2026 (UTC) from a clean copy, account [`CBCI6AIA…`](https://stellar.expert/explorer/testnet/contract/CBCI6AIAH7JGH4THCCXQGCMPLHUUIEMXI624QIRNRBBDH4GMXJYU5A52), every transaction signed by the keys quickstart made: x402 and escrow payments, refused payments, a dispute, and the judge's refund |
| JavaScript unit tests and lint, and a GitHub Actions workflow that runs both test suites, lints the JavaScript and builds the contracts | ✅ 38 tests, `npm test`; ESLint's recommended rules, `npm run lint` |
| Browser tests (`npm run test:browser`): Try as demo, every page at desktop and phone width, the wallet flow with a stand-in wallet, the test key wallet, a busy testnet, accessibility (names, contrast, keyboard focus, tap targets) | ✅ 6 suites, owner and wallet requests answered inside the test browser; pass against a console with the shared account's owner key, and against the live site (view only there, so the 3 checks that need an owner key are skipped); GitHub Actions runs them too, when started by hand ([`browser.yml`](.github/workflows/browser.yml)) |
| Live payment test (`npm run test:live`): pays on the live site from the landing page and the console, asks for two payments the contract refuses, and checks each result on the page, on Horizon and in the payments table | ✅ passes against the live site; each run spends 0.3 test XLM of the site's own account |
| Stellar wallets other than Varial (xBull, LOBSTR, …), passkey sign-in | ❌ **not done** (the browser test key covers testnet), see *Limitations* |
| **MPP payments** | ❌ **not done**, see *Limitations* |
| **Noir proof that a payment followed the policy** | ❌ **not done** |
| `queryEvents` indexing | ⚠️ uses `getEvents`, see *Limitations* |

## On-chain evidence (Stellar testnet)

All transactions below were made by this code during the hackathon, and each
was checked as successful on Horizon. Each section says which deployment it
belongs to, and who signed.

### The live site: its own account, a live payment, the watcher, the test key

<https://revoke-stellar.vercel.app> pays from an account of its own, so that
visitors never touch the account the rest of this evidence uses. All of this
ran on 26 December 2026 (UTC), with the same account code as below.

- Live account: [`CCCL47ONYOQENXLQNBY37XQGHQFUS4BSK4TSC6B27FNNK5F4B3O6SETO`](https://stellar.expert/explorer/testnet/contract/CCCL47ONYOQENXLQNBY37XQGHQFUS4BSK4TSC6B27FNNK5F4B3O6SETO), made by `npm run hosted-setup`. Its owner key is not on the host.
- Its agent `GB52U3TVHVTWDVQK4TROLIGFZ2QN3KV7ZFN7A3OEXQPMVFGVTWLGN6Q3` may pay 10 XLM a day, 2 per payment and 3 payments a minute, to merchants A and B only.
- On Vercel: the agent key, the facilitator key `GA22ZKQMCMEAOGE5AY7OLWD7FP5BHTYBFI33DF6GMQAOSWEFGSL2RPEN` (it pays fees) and the watcher key `GADHTB5WX73XSQVF4IRCGDXPJOPWH7V4RNCAWWYI5YTOVKXK32BUDIRB` (it can only freeze). See *Security model*.

| What | Signed by | Transaction |
|---|---|---|
| Live account created, funded with 1,000 XLM, agent allowance, escrow on | keys `npm run hosted-setup` made | [`1b1cce78…`](https://stellar.expert/explorer/testnet/tx/1b1cce78718c734e1f12a5ccacc0d8fc9c80653c8baa4282beaa7fb79efa38a5), [`c709360d…`](https://stellar.expert/explorer/testnet/tx/c709360dbeb6e5eee1861759299baed855f261887a374e4929e48fbcfec92f07), [`beea3c14…`](https://stellar.expert/explorer/testnet/tx/beea3c14810d169796a8324f59525178caeaf50379fde028edfb0e2229b32979), [`731dddb1…`](https://stellar.expert/explorer/testnet/tx/731dddb1728b19e63124930b5415d262813fe3c04f66e01bc979105ad54236a3) |
| A live payment from the site: 0.1 XLM to Merchant A for London's weather (x402) | the site's agent key on Vercel; submitted by its facilitator | [`ca84ff83…`](https://stellar.expert/explorer/testnet/tx/ca84ff83fd96700fd9a134ed6b92080cde4ba228d2212eb74e5ae33af5d531d2) |
| Watcher proof: account [`CA5Q4EPN…`](https://stellar.expert/explorer/testnet/contract/CA5Q4EPNJZK27ZWPDQXX2QBOQ4KJ6P5JCSWWGRXA2Q2EU3IZNAXCPCHA) created through the site's Create route, so its guardian is the site's watcher; then funded and given an allowance | script-signed: a throwaway owner key stands in for a wallet | [`84eb2d87…`](https://stellar.expert/explorer/testnet/tx/84eb2d87a3739a5003a48b1037d27bdc49feae9eae2ac7ed45a5992ffd11026b), [`6a0c455b…`](https://stellar.expert/explorer/testnet/tx/6a0c455b09c28a62a81ba0955d9daac59fe895ab32d4189266fd7ca9e28e838a), [`97cdaadc…`](https://stellar.expert/explorer/testnet/tx/97cdaadcd3586f4d1436fa2db5385b27b79323e8ad6b8d68e20f07510a3abd32) |
| Its agent pays the site's shop 3 times within 20 seconds (x402) | a throwaway agent key; submitted by the site's facilitator | [`55b26cdc…`](https://stellar.expert/explorer/testnet/tx/55b26cdc819c3a46f47310cad05401f5204c50ea886829fef5feba72caeb54fb), [`ccc396f2…`](https://stellar.expert/explorer/testnet/tx/ccc396f2f36ffb7200664377fdded303fbfde8ee44e9472e7518eadc5a16b3ca), [`ad53706e…`](https://stellar.expert/explorer/testnet/tx/ad53706e7f789ecf2a8d3bf7137e1267f080b15b44d09c7f4aba28e317cea74b) |
| The watch workflow froze it: [its run](https://github.com/SamuelDharshi/Revoke/actions/runs/51944850649) (started by hand, not by its schedule) called `/api/watch` | the site's watcher key on Vercel | [`5e02986f…`](https://stellar.expert/explorer/testnet/tx/5e02986f0715966072fd9a48fbc04a54e0360209ceaf424ed0f1fc1572e1f93b) |
| Test key wallet on the Create page: create the account [`CAPIVTRM…`](https://stellar.expert/explorer/testnet/contract/CAPIVTRMMIGMEYRUBJTC5EKSWWVX273C2BWV7MK7K46UFZL5JYXUEQFQ), add 20 XLM, open the agent's address, give it an allowance | the test key in headless Chrome; a script did the clicking | [`0b869462…`](https://stellar.expert/explorer/testnet/tx/0b86946259b2a71f8e76d9e5f93ff1912082353bebd23874fcd56bbf1d283273), [`86ec4471…`](https://stellar.expert/explorer/testnet/tx/86ec44710c7e295d9e94a320c0a64208c79d7929ac702a1ef31cf235536c1a4d), [`7e475ecf…`](https://stellar.expert/explorer/testnet/tx/7e475ecffef3f08cd8b077c4ada342a17a6bc0eec0758dc0783179f7048da1ad), [`fa0f5f64…`](https://stellar.expert/explorer/testnet/tx/fa0f5f64a480f8f8cd06c711220d30af9f964ab46992cdb68be73376538caf98) |
| Then 1 XLM taken out from the console: the test key signed the Protocol 27 authorization (`signAuthEntry`) and the transaction | the same test key | [`bf76ea86…`](https://stellar.expert/explorer/testnet/tx/bf76ea863c3692b63fe2dc24018123b0a48356d78c4f91c160076f4a975fcd86) |

### Created in Varial on the live site, approved by hand

On 26 December 2026 (UTC), the *Create account* page on
<https://revoke-stellar.vercel.app> was clicked through with the real Varial
extension, set to Testnet. Each approval below was clicked by hand in Varial
by the account's owner, a team member; no script signed them. On Horizon,
each one's source account and fee payer is the Varial address.

- Revoke account: [`CBP3G3ERNUT6JCEN5RWBPPEVSXAFBO4I2E7COISFTS27VL3BKAMFW2UX`](https://stellar.expert/explorer/testnet/contract/CBP3G3ERNUT6JCEN5RWBPPEVSXAFBO4I2E7COISFTS27VL3BKAMFW2UX), deployed from the account code already on testnet
- Owner, the Varial address: `GD6ONIARDWF7QDVIVJR2XYUJMZ73YE2YQ6BDFBBQIT6NTPJ5JSHAFY7L`
- Guardian: the live site's watcher, `GADHTB5WX73XSQVF4IRCGDXPJOPWH7V4RNCAWWYI5YTOVKXK32BUDIRB`
- Agent: this project's demo agent key, `GDYPOVVBPHVWKAW4PQ3GLA3DQCUZF5IZMMFFJQUCN7TZEFJKG3IKOMYL`

| What (Create page step) | Signed by | Transaction |
|---|---|---|
| Create the account, with the watcher as guardian (step 3) | Varial, approved by hand | [`ebd2f38a…`](https://stellar.expert/explorer/testnet/tx/ebd2f38a2db16049b05f49c0e9273ba9eb3104110745bfeb26877ad0dacd14c6) |
| Add 20 XLM (step 4) | Varial, approved by hand | [`c44dad1c…`](https://stellar.expert/explorer/testnet/tx/c44dad1c7c7858793a245f7ab0520f1dae17f2bf158599ecf12fdd60e13b4c0f) |
| Turn on escrow: the project's judge, 120 seconds to complain (step 5) | Varial, approved by hand | [`835bab31…`](https://stellar.expert/explorer/testnet/tx/835bab31ccd9a45f2b8e1c018b3f972ce965fec5a0b214f57672ea1ae739e02c) |
| Allowance: 10 XLM a day, 2 per payment, 3 payments a minute, Merchants A and B at 5 a day, 30 days (step 6) | Varial, approved by hand | [`db3a03a2…`](https://stellar.expert/explorer/testnet/tx/db3a03a2ecea0083ddc7bb63d585a85190c105fb8ac7fa02eceaef26dae3a9cd) |
| Then 0.5 XLM paid from this account to Merchant A (x402). Not a live-site payment: the demo agent key from `app/.env`, run with `REVOKE_CONTRACT` set to this account, paid the local Merchant A of a team member's `npm start`, and that computer's facilitator `GBYP6AAF…` submitted it | the demo agent key | [`99bfb281…`](https://stellar.expert/explorer/testnet/tx/99bfb2815182bda5d92876f9a518c7052f4550b16937ab1956ff3f306ff0a32a) |

*Take out* was tried from the console, and Varial refused to sign. Taking
money out asks the owner to sign the account's authorization, as the
account's Protocol 27 delegate, and Varial signs only for its own address.
Its window said: "Varial is set to a different account. This authorization is
for CBP3...W2UX. Signing this authorization is not possible at the moment."
Nothing was sent, and the console now says so in plain words. The browser
test key does sign it ([`bf76ea86…`](https://stellar.expert/explorer/testnet/tx/bf76ea863c3692b63fe2dc24018123b0a48356d78c4f91c160076f4a975fcd86),
above).

Since then the console takes money out with Varial another way, through a
one-time allowance. A key made in the page, never saved, gets test XLM for
its fee from friendbot. The owner approves in Varial an allowance for that
key that can pay only the owner's own address, that amount, once, within a
day. The key authorizes the transfer as the account's Protocol 27 delegate,
the way an agent pays, and sends it. Then the owner approves removing the
allowance. Varial signs only two ordinary owner transactions, like the
allowance above. On 27 December 2026 the account's owner, a team member,
clicked it through on the live site in Varial, then froze and unfroze the
account there. Each owner approval was clicked by hand in Varial:

| Step | Signed by | Transaction |
|---|---|---|
| *Take out* 1 XLM, 1 of 2: a one-time allowance for a key made in the page, `GB7A6F…`: only to the owner's address, 1 XLM, once, for one day | Varial, approved by hand | [`6a6afdf3…`](https://stellar.expert/explorer/testnet/tx/6a6afdf3016444e4a1a570fc619cea52c0025e0766e6098ded72f204fe45a49a) |
| The one-time key moves 1 XLM from the account to the owner's address (Horizon shows the owner credited 1 XLM) | the one-time key, which also paid the fee | [`83b0006a…`](https://stellar.expert/explorer/testnet/tx/83b0006ad8cf7ab6b2d3861cf8dadb460afef619bd304a4218923b21985f598b) |
| *Take out*, 2 of 2: remove the one-time allowance | Varial, approved by hand | [`e65a8c5f…`](https://stellar.expert/explorer/testnet/tx/e65a8c5f1700b8b4b5854327e96780ffc34fafd7ce9955785779187e25177e6f) |
| *Freeze all agents* | Varial, approved by hand | [`bb62d1b5…`](https://stellar.expert/explorer/testnet/tx/bb62d1b575d1c4fa5a16c0633cfe9188f9a5d3ea65ccefa3dc55c3df4254e2ce) |
| *Unfreeze* | Varial, approved by hand | [`e5a0ab08…`](https://stellar.expert/explorer/testnet/tx/e5a0ab082d2259e856a97c9f76998b586b9423730f0658120dc70d43bf67759e) |

Before that, on 26
December 2026, a script ran the same steps through the console's API, end to
end, with throwaway keys standing in for the wallet and for the one-time key,
so every step below is script-signed. First through a console on a team
member's computer, on a throwaway account:

| Step | Signed by | Transaction |
|---|---|---|
| Create account `CBU53SVN…`, with the owner as its own guardian | the stand-in owner key | [`b52c824f…`](https://stellar.expert/explorer/testnet/tx/b52c824fb608b459e7535d9adf179f9b42029e590777be976448b8ab20d860f1) |
| Add 3 XLM | the stand-in owner key | [`56fdf573…`](https://stellar.expert/explorer/testnet/tx/56fdf573c0cf9fc3d07f21071e6729935795aeba4d8e9c09f56c39e4864131a8) |
| One-time allowance: 1 XLM, only to the owner, once, for one day | the stand-in owner key | [`2550cbbe…`](https://stellar.expert/explorer/testnet/tx/2550cbbe9f1e74f7461b81188dc1556be7493ccafabb5f1174fd4bfac9b5e4d1) |
| Take out 1 XLM to the owner. A second try was refused by the contract when simulated, so nothing was sent | the one-time key, which also paid the fee | [`d5166fa4…`](https://stellar.expert/explorer/testnet/tx/d5166fa4ce975656bcefc4697924c31c3f0488a790b43e7000c16ba25a9fcc01) |
| Remove the allowance | the stand-in owner key | [`cd119aa4…`](https://stellar.expert/explorer/testnet/tx/cd119aa41cceec5aeb096cdc4b8997776823d5eaf8525f93c2460cfa8349ee50) |

Then through the live site's API (<https://revoke-stellar.vercel.app>), at
22:41 UTC, on another throwaway account:

| Step | Signed by | Transaction |
|---|---|---|
| Create account `CCS2DJTG…`, with the owner as its own guardian | the stand-in owner key | [`47957e41…`](https://stellar.expert/explorer/testnet/tx/47957e41f5c13db627537472e051dedc53629e878dd663074a320e77bc27a615) |
| Add 3 XLM | the stand-in owner key | [`0e96f9ee…`](https://stellar.expert/explorer/testnet/tx/0e96f9ee8f126dec5488ebd4942189ab451870ea527072723abfd773adbe6057) |
| One-time allowance: 1 XLM, only to the owner, once, for one day | the stand-in owner key | [`7832fe13…`](https://stellar.expert/explorer/testnet/tx/7832fe13129d601026547efabb440d7801994be869468575e3108061fe93388d) |
| Take out 1 XLM to the owner. A second try was refused by the contract when simulated, so nothing was sent | the one-time key, which also paid the fee | [`67386561…`](https://stellar.expert/explorer/testnet/tx/673865610abc055c074e6ee4ea2440c67713ca0f6d8e981fa77b0271fce78bcb) |
| Remove the allowance | the stand-in owner key | [`11a07b47…`](https://stellar.expert/explorer/testnet/tx/11a07b470c8687ec480469cc59c7fa1accc2f60aa0179017a307a52fb24f61ba) |

Clicking through in Varial also found a bug: on the live site, the
allowance's Merchants box was
empty, so the owner pasted the two merchant addresses by hand. The box now
fills in Merchants A and B there too.

### Your own agent buys on the Create page

The Create page's last step lets the owner's own agent buy from the test
shop: an agent key made and kept in the browser signs the account's
authorization for one payment, and the console builds the payment, checks
what was signed and pays the shop over x402. On 26 December 2026 a script
clicked it through in headless Chrome, on a console on a team member's
computer started with the test shop on (its facilitator: the local test
facilitator `GBYP6AAF…`). The owner was the browser test key; the agent key
was made in the same browser:

| Step | Signed by | Transaction |
|---|---|---|
| Create account `CDQYYD7F…` | the browser test key | [`943f9308…`](https://stellar.expert/explorer/testnet/tx/943f9308bf3d13ce3a54524d771267c177dc39eb91b885c4a19c5d13504a7ab8) |
| Add 20 XLM | the browser test key | [`21636812…`](https://stellar.expert/explorer/testnet/tx/216368127bc6f4c0e189ad49f484c0df06a3f2f93f919284d4059d8c2f85e3e2) |
| Allowance for the agent key `GCELKRSX…`: 10 XLM a day, 2 per payment, 3 a minute, Merchants A and B | the browser test key | [`ccd14777…`](https://stellar.expert/explorer/testnet/tx/ccd147774de87ad4608b46dcf747cc2b309c5b84d7b59a59a9b251f002476d15) |
| The agent buys the weather: 0.1 XLM from the account to Merchant A, over x402 | the agent key signed the account's authorization; the facilitator sent it and paid the fee | [`46bb1d0a…`](https://stellar.expert/explorer/testnet/tx/46bb1d0a30ae84d0b624355374d274db1a4bc8daa8d8e8610bd340b322a3e22c) |

The same run asked for the 3 XLM report ("3 is over the 2 per-payment cap")
and Merchant C's feed ("this merchant is not on the agent's allowed list").
The contract refused both when the payment was simulated, so nothing was
sent.

The same script then ran on the live site, on 27 December 2026 at 00:06
UTC, with new keys made in the browser; the live site's facilitator
`GA22ZKQM…` sent the payment. The two refusals came out the same:

| Step | Signed by | Transaction |
|---|---|---|
| Create account `CDZMBJIL…` | the browser test key | [`1475425d…`](https://stellar.expert/explorer/testnet/tx/1475425d2543e3b3cab191ad92b6566839c0720f4f72ece290aeaba1c52f322f) |
| Add 20 XLM | the browser test key | [`34df02f4…`](https://stellar.expert/explorer/testnet/tx/34df02f4c5f6a3430360aabfa2fb822bd1aed99a28d711ae9a5776a3b5b40bf2) |
| Allowance for the agent key `GBRG2VIV…`: 10 XLM a day, 2 per payment, 3 a minute, Merchants A and B | the browser test key | [`5d4a188c…`](https://stellar.expert/explorer/testnet/tx/5d4a188cc3ebada95444cc311f891e85de10a930d6f8c803e5688bac4fea071c) |
| The agent buys the weather: 0.1 XLM from the account to Merchant A, over x402 | the agent key signed the account's authorization; the live site's facilitator sent it and paid the fee | [`e4f96938…`](https://stellar.expert/explorer/testnet/tx/e4f96938715542423f6fe0dab807e05f4adb6e86a9f624d31a9296864165ebed) |

### Current deployment: account with escrow

- Revoke account: [`CBYYDA6OGPFMGXFWYGTJ6PPUYARR47EYYFMCODACNPMUATZQUU65BQR7`](https://stellar.expert/explorer/testnet/contract/CBYYDA6OGPFMGXFWYGTJ6PPUYARR47EYYFMCODACNPMUATZQUU65BQR7)
- Escrow contract: [`CD2GB24KT7FBQUQ2VG4E6XGEVZBKDOGQBI2BS6GFQRW66JB3T7IROTCZ`](https://stellar.expert/explorer/testnet/contract/CD2GB24KT7FBQUQ2VG4E6XGEVZBKDOGQBI2BS6GFQRW66JB3T7IROTCZ), set on the account with `set_escrow` in [`c512f587…`](https://stellar.expert/explorer/testnet/tx/c512f587fd8bf63fccaafbc5b5512b20594efb23099d2bded6c303e5db956936)
- Judge key: `GDKU2UBUDYIWS4OVQ42K5GLYNCJ7TOQWN5LUGLZWDYRCBZGFGK3FMXKK`; escrow window 120 s
- Token: native XLM through its Stellar Asset Contract, `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- Agent key (delegate): `GDYPOVVBPHVWKAW4PQ3GLA3DQCUZF5IZMMFFJQUCN7TZEFJKG3IKOMYL`

| What | Transaction |
|---|---|
| x402 payment, Merchant A, 0.5 XLM | [`673d5f29…`](https://stellar.expert/explorer/testnet/tx/673d5f29e9628ef744190c842abc844ef45c88818ec1828ba1edf0a1b27ef553) |
| x402 payment, Merchant B, 1 XLM | [`94dbced1…`](https://stellar.expert/explorer/testnet/tx/94dbced1574645da59ea05b8662bb6e29047177d3f854b6c778149d669434f1d) |
| Escrow deal #1 opened: 0.5 XLM from the account into escrow for Merchant A (`pay_escrow`, signed by the agent, submitted by the merchant's facilitator) | [`b34619c9…`](https://stellar.expert/explorer/testnet/tx/b34619c914854923a307493a81f75add53a074b4eecf6618b66a4906dfa56b47) |
| Deal #1 accepted: the agent checked the answer, the guardian key relayed the accept, Merchant A is paid | [`ba1b734e…`](https://stellar.expert/explorer/testnet/tx/ba1b734e645d8aab00a7449b9faf01af57e448449cdff095221d6d124c0c2e39) |
| Deal #2 opened: 1 XLM for Merchant B's news, which is deliberately two days old | [`e4dfbbf6…`](https://stellar.expert/explorer/testnet/tx/e4dfbbf689c5b0ead275023910a740abaa158d40c5d7d4d889953d94d462d1c2) |
| Deal #2 disputed: the agent's check found the data stale | [`90a81307…`](https://stellar.expert/explorer/testnet/tx/90a81307f972374a1335854705f1c55d3e900c3f2bc633d448e3879a93f573ef) |
| Deal #2 refunded by the judge key: the 1 XLM goes back to the Revoke account | [`421a8e5f…`](https://stellar.expert/explorer/testnet/tx/421a8e5f96b41cde89e34962f1a87307ca1f6ea5742a9be4be688962d693c932) |
| Deal #3 opened, then left alone by the agent | [`247f226a…`](https://stellar.expert/explorer/testnet/tx/247f226a25f6c2beb0820fb5b760e59f4bd9f7a37f0a8f1cd6ebeff85103128c) |
| Deal #3 claimed by the merchant's server after the 120 s window (`claim` needs no signature) | [`465a73a4…`](https://stellar.expert/explorer/testnet/tx/465a73a40204c005320a42469cf4e701eeb20bf03ff4273665aff5722fd8b9f1) |
| Watcher auto-freezes the account after 3 payments in 60 s (guardian key) | [`800fffdb…`](https://stellar.expert/explorer/testnet/tx/800fffdb295ccfd1d019772cef04147d19747efa35a1dc9009cf4a41ef5b9daa) |
| Owner unfreezes (`stellar revoke unfreeze`) | [`5735ff98…`](https://stellar.expert/explorer/testnet/tx/5735ff982b592aa41a871cdcf43e3c8a2ac83e3d5f082e0c37f6fa55978ba647) |
| Owner renews the agent's allowance on 27 December 2026, same limits, now ending 27 March 2027 (`stellar revoke grant … --days 90`, signed by the owner key in `app/.env`) | [`9c8508ac…`](https://stellar.expert/explorer/testnet/tx/9c8508ac86ad669f58c96c861aac2b29bb729d9b1dddd7b38b7d4b5a7bfedb9b) |

A later full `npm run demo` on the same deployment: x402 payments to A and B ([`363a3e20…`](https://stellar.expert/explorer/testnet/tx/363a3e20f0425a74c36495bd24072b16d6996b95d91a9d32e93ecdce90885554), [`19f43408…`](https://stellar.expert/explorer/testnet/tx/19f434080e907eec4b2a0f606837efab0164278825a6847e8d51901cdd89a051)); deal #4 opened and accepted ([`8586cfb1…`](https://stellar.expert/explorer/testnet/tx/8586cfb1e3dd7460acb06512517f7bdac1dbf6e88344613a3d9913b28feb2278), [`b863c699…`](https://stellar.expert/explorer/testnet/tx/b863c6993cbd618ed7998f0f6ccea2d237746a1a0f236a32022dd99ecdc9f8e3)); deal #5 opened and disputed ([`b4a19f5b…`](https://stellar.expert/explorer/testnet/tx/b4a19f5b67607e880a70066a58214560fcc63dcec18a15242b0def3da6a27817), [`220d0b1b…`](https://stellar.expert/explorer/testnet/tx/220d0b1bf8c5c4f2ae3be4fa4ac7f3ef05dfba076c8ec2ee48e555b84a8b3869)). Deal #5 was
refunded by the judge key on 25 December 2026
(`stellar revoke judge 5 refund`, [`993c05d9…`](https://stellar.expert/explorer/testnet/tx/993c05d900159f3ddba14fc0de88c9e19233f17e8ca2b72474c380961a305cf2)): the
1 XLM went back to the Revoke account.

`stellar revoke` run from a clean copy of the repository with no `app/.env`,
given only `REVOKE_CONTRACT` and `AGENT_SECRET` (this account's agent key) in
the environment: an x402 payment to Merchant A
([`91b421d1…`](https://stellar.expert/explorer/testnet/tx/91b421d1cd998433595e0b93dea8b4a3cb9b1254f1d0fd14e7e02075f19fcb11)), then deal #11 opened and accepted
([`cbbe1659…`](https://stellar.expert/explorer/testnet/tx/cbbe1659671b3e5a2ece6afdadf85ba1ff162f18dbbe9c0f0e4ebd614d6a2e13), [`d5a01d07…`](https://stellar.expert/explorer/testnet/tx/d5a01d072e07157da55a7ede1d427a509dc7cf5c13777b3f2d28c03eaeb183fe)).

Opening a deal cost the facilitator 0.014 to 0.025 XLM in fees; settling it,
0.0008 to 0.014 XLM. An escrow contract deployed first,
[`CBSDU7QD…`](https://stellar.expert/explorer/testnet/contract/CBSDU7QDCVLCU5XWGXNLU3S5N7N36VRYFDZ5XFJCXMOQCFTTVC4JDSMO),
was set on the account and then replaced before any deal was opened: with its
long storage lifetimes, simulating the first deal showed a 6.4 XLM fee, mostly
rent (about 2.8 XLM of it was a one-time extension of the contract's code).

### An account created on the wallet page (same contract code)

The *Create account* page was run end to end on 24 December 2026 by a browser
test, with a **stand-in wallet**: the page's wallet library was replaced by a
script that signs with a throwaway test key. Every request the page sent was
real, and so is every transaction below, but the owner-side ones were
script-signed by that stand-in, not signed in Varial. Both throwaway keys were
deleted after the tests, so this account can no longer be managed; it stays on
testnet as a record. That run's script is not in the repository, because it
signs real transactions with a throwaway key; `npm run test:browser` checks the
same pages with every transaction intercepted.

- Revoke account: [`CDKYVGKHVNBXAV4QM774QHGUFVA7YNUAEIFTGI62LEGR74GZCZ3H3EXT`](https://stellar.expert/explorer/testnet/contract/CDKYVGKHVNBXAV4QM774QHGUFVA7YNUAEIFTGI62LEGR74GZCZ3H3EXT), deployed from the account code already on testnet (wasm `ba7162bd…`, the code of `CBYYDA6O…`); the escrow contract and judge are the current deployment's
- Owner (stand-in wallet, throwaway key): `GD4NIBG7SQGT2A5772B2SULKC3E7HRSAFXIV2P2PN57KYAYDYSJL4DCQ`
- Agent (throwaway key): `GBNTH52DUMIZBRARWV2WHTGFHQO7GXW2LSIQHWX4UY5HO4M35JRY7RD6`
- Guardian: this console's watcher, `GCMXLMXDAMYL4P5IHQ7IWJJIN5PEZYE6UE63OB5J5CM4RWK7E2LR656E`

**Owner side**, script-signed by the stand-in wallet through the same console requests a wallet user's page sends:

| What | Transaction |
|---|---|
| Create the account (page step 3, guardian: the watcher) | [`0fe1157b…`](https://stellar.expert/explorer/testnet/tx/0fe1157be9d798d077c17ac78d2c2320cf1b214a0345a376e58a569c298bdb92) |
| Add 20 XLM (step 4) | [`4898fe8f…`](https://stellar.expert/explorer/testnet/tx/4898fe8f0a49df03b9f0754c0032e6c8fc6ad1cd723606ea3b484c4dd7bc1849) |
| Turn on escrow with the project's judge, 120 s (step 5) | [`fc25f088…`](https://stellar.expert/explorer/testnet/tx/fc25f088a2c49b37982b536511ffddb40823b488af6a2ee91c03596aa9d4daa8) |
| Open the agent's new address with 2 XLM (step 6) | [`cf9bff23…`](https://stellar.expert/explorer/testnet/tx/cf9bff2340c3b0044640a2b221f41dd5d128739cdefbe7bb78d49da149bb49a3) |
| Give the agent its allowance: 10 XLM a day, 2 per payment, Merchants A and B at 5 a day, 3 payments a minute, 30 days (step 6) | [`f3180859…`](https://stellar.expert/explorer/testnet/tx/f3180859766a7397b2e94271a2993013a2421dbf9a612b517571db443f6fc733) |
| Console *Add money*, 1 XLM (two runs) | [`7f2a2fc6…`](https://stellar.expert/explorer/testnet/tx/7f2a2fc6d0e50d1b86dc5d37dd13e1fcff332cd64c421b766b94a77588a4226a), [`3cc60b67…`](https://stellar.expert/explorer/testnet/tx/3cc60b67bf6a2cc374c1d1c11650bfc4da013b08c108b1dd5386561146f00073) |
| Console *Take out*, 0.5 XLM: the wallet signed the account's Protocol 27 delegated authorization, then the transaction | [`79dc459b…`](https://stellar.expert/explorer/testnet/tx/79dc459bf03a83a2e16f6d6d9fd53e6aa2bef285e246c4c7fe3031b542e9086c) |
| Unfreeze after the watcher's freeze | [`2964e11c…`](https://stellar.expert/explorer/testnet/tx/2964e11c23f7f2d3601cd1a1875ecab194edf8436c4ef59b0b81aedd978ef66a) |

**Agent side**, signed by the agent's key through the app's own library, the path any agent uses (only `REVOKE_CONTRACT` and `AGENT_SECRET` set). x402 payments and escrow deposits were submitted by the facilitator; accepts and disputes were relayed by the console's watcher key:

| What | Transaction |
|---|---|
| x402 payment, Merchant A, 0.5 XLM | [`dd94625c…`](https://stellar.expert/explorer/testnet/tx/dd94625c8e9e315426561844c608a21bf8ac6b2232d9ca02c1ed1ceb7271a691) |
| Escrow deal #7 opened, then accepted | [`6bc4abe9…`](https://stellar.expert/explorer/testnet/tx/6bc4abe9429912f6a228438c879c4405445373532ddc14e873b640cd18e43c54), [`faee6655…`](https://stellar.expert/explorer/testnet/tx/faee6655f219ddd853e6d76e398e57395f13ff81cbba75a510a0bdfc276f8170) |
| Escrow deal #8 opened for stale news, then disputed | [`c48ef4f6…`](https://stellar.expert/explorer/testnet/tx/c48ef4f6ae9157c8266dfe22e4b78e64c1477ddd17db7b6017f6e8386896b587), [`009b183f…`](https://stellar.expert/explorer/testnet/tx/009b183f04f0e3c158ab703d2908bdade91a70b9ed5be2c79e7d2b22ce2c03aa) |
| Three payments within a minute | [`ae83bbdb…`](https://stellar.expert/explorer/testnet/tx/ae83bbdb7dba8c9df8ac63922f0568bd720796bd71a766994ed30b52ae7edca4), [`fe5eead5…`](https://stellar.expert/explorer/testnet/tx/fe5eead570d1e552e4cf80f0db72a63fa24f177751d9ffa39c1f675332884719), [`2f77aa66…`](https://stellar.expert/explorer/testnet/tx/2f77aa6611e50b190540229632ed8bfd0e9a8fc9c7645ed08a2a111a0868a978) |
| From the MCP server, `revoke_pay`: x402 payment, Merchant A | [`54423f93…`](https://stellar.expert/explorer/testnet/tx/54423f9341dbd91eb46c283d76d78e1adb48453e5f64bed228cb06ce66216ac3) |
| From the MCP server, `revoke_pay_escrow`: deal #9 opened and accepted | [`20be13f4…`](https://stellar.expert/explorer/testnet/tx/20be13f43afeaf6fe7ac86e8cc4617a70781850610b918088518f7a6443d6cf3), [`64515c7e…`](https://stellar.expert/explorer/testnet/tx/64515c7e6f9d1a9611caadcdc90a1ad2af0a0262e4736bb2c4cb2919cb3b004b) |
| From the MCP server run in a clean copy of the repository with no `app/.env`, given only the two settings: x402 payment, then deal #10 opened and accepted | [`b1acb89d…`](https://stellar.expert/explorer/testnet/tx/b1acb89dceb953aa92e0ada87e1add0355da958d13d0d7d8a8eacfef7134033c), [`1c502a7d…`](https://stellar.expert/explorer/testnet/tx/1c502a7d531d6f25dddfab7b79edfed36f7fd43510286b38eeb0bd92d4d54368), [`a96c5b7d…`](https://stellar.expert/explorer/testnet/tx/a96c5b7de60f57a516092e903b03caf74dddc600404b1d753297f630750192b0) |
| Settled by the standalone facilitator over HTTP: x402 payment, Merchant B, 1 XLM | [`9f267cfb…`](https://stellar.expert/explorer/testnet/tx/9f267cfbbf8834b62349e9469e858afb0eb17ad8ced65f6acfa03082718e0fdc) |

**Other keys:**

| What | Transaction |
|---|---|
| The watcher, this account's guardian, froze it after the three payments | [`55efe9ea…`](https://stellar.expert/explorer/testnet/tx/55efe9eaf6e8e82a36e135fb62f18c3d4b284b71a2fb5d2c05e8fd6ccecbe214) |
| The judge key refunded deal #8 to the account (`stellar revoke judge 8 refund`) | [`0ee5e7b5…`](https://stellar.expert/explorer/testnet/tx/0ee5e7b599c396fecf64ec47ae1add94cef1be6bad144cb52dd91a4383280b9f) |

Refused with no transaction, each with the rule read from this account's own
state: Merchant C ("this merchant is not on the agent's allowed list"), a
3 XLM report ("3 is over the 2 per-payment cap"), and a payment while frozen
("the account is frozen").

### Earlier deployment: account without escrow

This contract has no escrow. It has the most owner actions.

- Revoke contract: [`CDU5B7IKA4ZRKD54PYZOKKKMK7V6D5EQZXWZ7OFJNR7TVX5K6VCVU3CM`](https://stellar.expert/explorer/testnet/contract/CDU5B7IKA4ZRKD54PYZOKKKMK7V6D5EQZXWZ7OFJNR7TVX5K6VCVU3CM)
- Token: native XLM through its Stellar Asset Contract, `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- Agent keys (delegates): `GDYPOVVBPHVWKAW4PQ3GLA3DQCUZF5IZMMFFJQUCN7TZEFJKG3IKOMYL`, and a second agent `GDHXGP…` granted and revoked from the owner console

| What | Transaction |
|---|---|
| x402 payment, Merchant A, 0.5 XLM | [`f99dccd9…`](https://stellar.expert/explorer/testnet/tx/f99dccd96151f07f59d4801e624f0d5b4023e87d0548963c331889934e2a7ad9) |
| x402 payment, Merchant B, 1 XLM | [`f4e5d866…`](https://stellar.expert/explorer/testnet/tx/f4e5d866640c7b0da04abededba71a9804fc22ccd2e747b9eb4c002a14a3ad10) |
| Burst: 3 payments (the rate limit's maximum); the 4th is refused with "rate limit: at most 3 payments in any 60s" | [`d7a11a24…`](https://stellar.expert/explorer/testnet/tx/d7a11a241c04674f301fe3f189f8c6df966bd62d9704dd85e9048bd6bb2ef211), [`7f135e6c…`](https://stellar.expert/explorer/testnet/tx/7f135e6ce2d872215803ebfc800554c173cdd95adfec6023ba194ccc14f31e94), [`7edefd10…`](https://stellar.expert/explorer/testnet/tx/7edefd102bcf9093883b6b8f974fb6c97eb78d5ab26e8a314d269656eaf5384f) |
| Watcher auto-freezes the account (guardian key) | [`d366da2a…`](https://stellar.expert/explorer/testnet/tx/d366da2ac842a59dad77564018cd69b43dd97f7e65753945ad05cfe809fdc008) |
| Owner unfreezes | [`98ade2eb…`](https://stellar.expert/explorer/testnet/tx/98ade2eb2a03f6718a15c26f1b8c79daf8176d1a2f32e346f6e67cf1ee140e2f) |
| Owner withdraws 5 XLM (`stellar revoke withdraw 5`) | [`9bcdb636…`](https://stellar.expert/explorer/testnet/tx/9bcdb636b70e5cb29e4c709fc011bc30a6a080619903732c5497a6b7efba58c8) |
| Owner funds 5 XLM back (`stellar revoke fund 5`) | [`d3b8d216…`](https://stellar.expert/explorer/testnet/tx/d3b8d216b9f1f33d0c3b1c499562b832ec96d11553454cd443d12bed0ebf7d0b) |
| Owner replaces the guardian, then restores it (`stellar revoke guardian`) | [`f86c328a…`](https://stellar.expert/explorer/testnet/tx/f86c328a97c45442cb853b58619e6927b84f82743ee289907358a67b9d129ae7), [`b6dc2680…`](https://stellar.expert/explorer/testnet/tx/b6dc2680a01001dca4ce6c75b3bae56862fda677eeec5f7775a001f25390ba7a) |
| Owner console: grant a second agent (3 XLM/day, 2 payments/min) | [`f533194e…`](https://stellar.expert/explorer/testnet/tx/f533194e294b26982d63d62730090288be2c6b4adf8b4b7fbdfa0acfb52b8f59) |
| Owner console: revoke the second agent | [`427fe4b5…`](https://stellar.expert/explorer/testnet/tx/427fe4b593101de6faa1a747080963f7a0afe1fc0215b209e3853fce3c291df3) |

Blocked payments (over the per-call cap, merchant not on the list, while
frozen, after revoke) never reach the chain: they fail when the transaction
is simulated, because simulation runs the contract's `__check_auth`.

### Earlier deployment: the same flow with a trustline asset

`npm run setup -- --asset testdollar` issues TESTDOLLAR from a test key that setup creates,
adds trustlines for the owner and the merchants, and deploys a new Revoke
account that holds and pays in it. TESTDOLLAR is a test asset, not USDC; it
behaves like USDC on Stellar (a classic asset with an issuer and trustlines).

- Revoke contract: [`CA2QDAPIREMR2FKBDCVLSAYRDNOSBNRWMCBNK3QFYIIFRRADHSR2CXKR`](https://stellar.expert/explorer/testnet/contract/CA2QDAPIREMR2FKBDCVLSAYRDNOSBNRWMCBNK3QFYIIFRRADHSR2CXKR)
- Token: TESTDOLLAR issued by `GAAO24VBTADTFUE2FRX5QX4QDWICCCRAFEYTH3VESYFDHLSYUE6N6HQ5`, Stellar Asset Contract `CCXXRPNTLHGFBIXVVBKASWKKV3Y72ARSZ72ZEEUR7KX6WLDH4U7CYEWK`

| What | Transaction |
|---|---|
| x402 payment, Merchant A, 0.5 TESTDOLLAR | [`3d9dae84…`](https://stellar.expert/explorer/testnet/tx/3d9dae84c7d76af791475e2075f89329c0370554724e9e64f343a633271dce93) |
| x402 payment, Merchant B, 1 TESTDOLLAR | [`0352b2e9…`](https://stellar.expert/explorer/testnet/tx/0352b2e92f6a77407685c6a7db8ce812f546433aec2484d76fdddd7ef5a5ec4e) |

In the same run the 3-TESTDOLLAR report (over the per-call cap) and Merchant C
(not on the list) were refused.

Both setups (without escrow) were run from a clean export of this repository with the commands
under *How to run*. The XLM run deployed
[`CBSECAZT…K36A`](https://stellar.expert/explorer/testnet/contract/CBSECAZT3YG2F32ZIBMWK63OVR4R47H6NSO7J7K53RT6DVGQRXM7K36A)
and paid [`87383f5c…`](https://stellar.expert/explorer/testnet/tx/87383f5c8e7501cfac5592180bdbb02af706cbe687c66c4d0af014f8d3dceb29) and
[`df1e2ba7…`](https://stellar.expert/explorer/testnet/tx/df1e2ba74d4a695304d0a2f2d48db190cb99d2ed15bb3253ead8f784fb87c06a).

### Earlier versions

Earlier versions of the contract, from before the rate limit and the fixes
listed under *Changes during the hackathon*, are at
[`CDKUDUM3…GRJE`](https://stellar.expert/explorer/testnet/contract/CDKUDUM3H32K6E7ZQ4HUVFRN2UYWP4RZ6DNLAA76VZDFQWWFSGILGRJE),
[`CBGQZ3VB…G4Z`](https://stellar.expert/explorer/testnet/contract/CBGQZ3VBT6Z2N2G5PKUIYZVN7PFPGBHOSMGXOH7LWN36PCXANXGWGG4Z) and
[`CC7HJUDP…OWP`](https://stellar.expert/explorer/testnet/contract/CC7HJUDPV3E3BHWGXRXKVJJZNOFUOSZE7ISJUSB4HVCOIA24G6S23OWP),
with CLI checkout, revoke and re-grant transactions from the first round of testing.

## How to run

Three ways in: create **your own account with a wallet** (needs only Node),
run **the full demo with Node only** (`npm run quickstart`: it makes every key
and an account from the code already on testnet), or run **the full local
demo** that builds and deploys both contracts (Node, Rust and the Stellar
CLI). Everything runs on testnet; no real money.

Get the code first; the commands below start in the `Revoke` folder:

```bash
git clone https://github.com/SamuelDharshi/Revoke
cd Revoke
```

### Your own account, with a wallet

Needs Node 22.12+, and either the [Varial](https://varialwallet.com/) browser
wallet (the Stellar Development Foundation's wallet, formerly Freighter) on
Testnet, or no wallet at all: the Create page can make a test key and keep it
in your browser. The test key signs for testnet only, and anyone who can use
that browser can use it.

```bash
cd app && npm install
npm run explorer       # then open http://localhost:4000/console/create.html
```

Seven steps: connect the wallet, get test XLM from friendbot, create the
account (deployed from the Revoke account code already on testnet), add money,
turn on escrow (optional), give your agent an allowance, then copy the two
settings your agent needs (`REVOKE_CONTRACT`, `AGENT_SECRET`). Each step that
changes the account is one transaction, signed by the wallet (Varial asks you
to approve each one; the test key signs at once). The console builds each
transaction and relays the signed one; it never sees a secret key. The account
then shows up on the console's other pages.

With no `app/.env` (a fresh clone), **Try as demo** on the landing page opens
this project's own account on testnet
([`CBYYDA6O…`](https://stellar.expert/explorer/testnet/contract/CBYYDA6OGPFMGXFWYGTJ6PPUYARR47EYYFMCODACNPMUATZQUU65BQR7))
view only: its agent, payments, escrow deals and alerts, while the owner
buttons say why they refuse (this console holds no key for it). The console
also has no watcher: you are your account's only guardian, and escrow accepts
and disputes need a console with a relay key (the full local setup's) or
`ESCROW_RELAY` pointing at one. To pay, your agent needs merchants whose
facilitator understands Revoke accounts, such as the ones `npm run merchants`
starts after `npm run quickstart` or `npm run setup`.

### The full demo with Node only

**Needs:** Node 22.12+. No Rust, no Stellar CLI.

```bash
cd app
npm install
npm run quickstart     # new testnet keys with friendbot XLM, a Revoke account deployed from the
                       # account code already on testnet, 100 XLM in it, the agent's allowance,
                       # escrow through this project's escrow contract with a judge key of your
                       # own; writes app/.env (about a minute)
npm start              # the same run as npm run demo below: merchants, console, agent
```

It sets the same allowance as `npm run setup` (10 XLM a day, 2 per payment,
3 payments a minute, merchants A and B), in XLM only. It compiles and deploys
no contract code: the account runs the code of `CBYYDA6O…`, and escrow deals
go through `CD2GB24K…` with a judge key of your own, the only judge your local
merchants accept. It never replaces an existing `app/.env`, and writes it only after
every step has worked. To settle the disputed deal afterwards:
`npm run revoke -- deals`, then `npm run revoke -- judge <id> refund`.

### The full local demo

**Needs:** Node 22.12+, Rust with the `wasm32v1-none` target, and Stellar CLI
30.x (`stellar --version`).

```bash
# 1. Tests
cargo test                   # 51 contract tests (account 36, escrow 15)
(cd app && npm install && npm test && npm run lint)   # 38 JavaScript tests, no network; then ESLint (Node 22.13+)

# 2. App
cd app
npm install
npm run setup          # creates + funds testnet keys (owner, agent, guardian, judge, facilitator,
                       # merchants), builds and deploys both contracts, funds the account with
                       # 100 XLM, grants the agent, connects the escrow, writes app/.env
                       # (a few minutes the first time, while the contracts compile)

# 3. Demo, one command
npm run demo           # starts the merchants and the explorer, runs the agent:
                       # 2 x402 payments go through, a repeated request is answered from
                       # memory, 2 are blocked by the policy; after a 65 s pause (so the
                       # rate limit allows more) it buys twice through escrow: good data is
                       # accepted, stale data is disputed and waits for the judge.
                       # Then open http://localhost:4000 and press Try as demo: the console
                       # signs this account's owner actions with the owner key in app/.env.
                       # (npm start does the same as npm run demo.)
```

The same pieces can run separately: `npm run merchants` (three paid x402
APIs on :4021 :4022 :4023), `npm run explorer` (explorer and anomaly watcher
on :4000) and `npm run agent`.

To settle the disputed deal as the judge: `stellar revoke deals` lists the
deals, then `stellar revoke judge <id> refund` (money back to the account) or
`stellar revoke judge <id> pay` (to the merchant). The owner can also accept
or dispute open deals on the console's Activity page.

To see the automatic freeze, run `npm run burst`. It makes several quick
payments. Each one is within policy, but the watcher sees the burst and freezes
the account. Payments after that are refused until the owner unfreezes.

### Browser tests

```bash
cd app && npm run test:browser                  # against a console on http://localhost:4000
npm run test:browser -- https://revoke-stellar.vercel.app
npm run test:live -- https://revoke-stellar.vercel.app   # makes real testnet payments
```

Six suites drive a running console in headless Chrome: Try as demo and the
choice screen, every page at desktop and phone width, the wallet flow with a
stand-in wallet (including *Take out* through a one-time key, and the clean-up
when the transfer is refused), the
test key wallet (the page's own code signs, and the test
checks the signatures) and the Create page's agent key buying as the
owner's own agent (on a console with the test shop), a busy testnet, and accessibility: every control
named in Chrome's accessibility tree, text contrast (WCAG AA), a visible
focus ring that Tab never loses, nothing left under the sticky header, and
tap targets on a phone. Every owner and wallet request is
answered inside the test browser, so no test sends a transaction. On
a console without the shared account's owner key (a fresh clone, the hosted
copy), the checks that need that key are reported as skipped. Needs Chrome,
Chromium or Edge (set `CHROME` to its path if it is not found). CI runs
`npm test` and `npm run lint` on every push. GitHub Actions runs the browser
suites only when started by hand ([`browser.yml`](.github/workflows/browser.yml):
a console with no keys, then the live site), because a busy testnet can fail
a run that would pass a few minutes later.

`npm run test:live` is different, and is not part of `test:browser`: on a
console that makes live payments (the live site), it buys the weather on the
landing page and a headline in the console, so each run spends 0.3 test XLM
of the site's own account. It also asks for two payments the contract
refuses. It checks every result on the page, the paid ones on Horizon (money
from the live account to the right merchant), and in the payments table.

### MCP server

```bash
cd app && npm run mcp   # speaks MCP over stdio; normally your MCP app starts it
```

Add it to Claude Desktop, Cursor or Claude Code as
`node /path/to/revoke/app/src/mcp.mjs`, with `REVOKE_CONTRACT` and
`AGENT_SECRET` in its environment (the console's *How to use it* page has the
JSON). If neither is set, it uses the demo agent and account from `app/.env`;
if only one is set, it refuses to start rather than mix in the demo key.
Tools: `revoke_status`, `revoke_pay`, `revoke_pay_escrow`, `revoke_deal`.
`REVOKE_MAX_PAYMENT` (default 5) caps any single payment on the client side,
on top of the account's own rules.

### Standalone facilitator

```bash
npm run facilitator                                       # http://127.0.0.1:4020
FACILITATOR_URL=http://127.0.0.1:4020 npm run merchants   # merchants settle through it over HTTP
```

It speaks the standard x402 facilitator API (`GET /supported`, `POST /verify`,
`POST /settle`) and pays network fees from `FACILITATOR_SECRET`, so it listens
on 127.0.0.1 unless `FACILITATOR_HOST` is set. Escrow routes still submit from
the merchants' own process.

### Stellar CLI plugin

```bash
cd app && npm link     # puts stellar-revoke on PATH; the Stellar CLI picks it up as `stellar revoke`
stellar revoke status
stellar revoke pay http://localhost:4021/weather
stellar revoke pay --escrow http://localhost:4021/escrow/weather   # pay into escrow, check, accept or dispute
stellar revoke deals | accept <id> | dispute <id>                  # owner
stellar revoke claim <id>                                          # anyone, after the deadline
stellar revoke judge <id> refund|pay                               # judge key (JUDGE_SECRET)
stellar revoke freeze | unfreeze | revoke
stellar revoke fund 10 | withdraw 5 [--to G…]
stellar revoke guardian G…   # the key that may freeze but never spend
stellar revoke grant --budget 10 --per-call 2 --merchant G…A:5 --merchant G…B:5 --days 30 \
                     --max-calls 3 --window 60 [--agent G…]
```

Without `npm link`, use `npm run revoke -- <command>`.

Or install it from npm, with no copy of the repository:
[`revoke-stellar`](https://www.npmjs.com/package/revoke-stellar), published
on 27 December 2026 from a team member's npm account. It installs the same
two commands, `stellar-revoke` and `revoke-mcp`, and holds no keys: give it
`REVOKE_CONTRACT` and `AGENT_SECRET` in the environment.

```bash
npm install -g revoke-stellar
REVOKE_CONTRACT=C… AGENT_SECRET=S… stellar revoke status
```

The agent's commands (`status`, `pay`, `pay --escrow`) need the same two
settings as any agent, `REVOKE_CONTRACT` and `AGENT_SECRET`, from the
environment or `app/.env`, and pay in the token the allowance names. The
owner's commands sign with `OWNER_SECRET` from `app/.env`, so they work only
for the account that `npm run setup` made; manage a wallet-created account
from the console.

### Choosing the token

The account holds and pays in one token: native XLM or a classic Stellar asset,
through its Stellar Asset Contract. It has been tested with XLM and with
TESTDOLLAR, whose issuer sets no flags; an asset whose issuer must authorize
each holder (`AUTH_REQUIRED`) has not been tested. `npm run setup` uses native
XLM, so it runs on friendbot funds alone. Assets
such as USDC need a trustline on every ordinary account that holds or receives
them (the Revoke account is a contract and needs none):

```bash
npm run setup -- --force --asset testdollar  # TESTDOLLAR, a test asset that setup issues itself:
                                             # adds trustlines for the owner and the merchants,
                                             # mints 1,000 to the owner, funds the account with 100
npm run setup -- --force --asset usdc        # Circle's testnet USDC: adds the trustlines, then
                                             # stops and asks you to send USDC from
                                             # https://faucet.circle.com to the owner; run it again
```

`--force` replaces the existing `app/.env` with a new deployment.
`--escrow-window <secs>` sets how long the agent has to accept or dispute a
deal (default 120, between 30 and 604800).

### Environment

`npm run setup` writes `app/.env`. `app/.env.example` lists the variables:
secrets for the owner, agent, guardian, judge, facilitator and three merchant
keys (testnet only), `REVOKE_CONTRACT`, `ESCROW_CONTRACT`, `TOKEN_CONTRACT`, `TOKEN_SYMBOL`
(display only, default `XLM`), `RPC_URL`, and `START_LEDGER` (where the
explorer starts indexing). Optional watcher settings:
`BURST_COUNT` (default 3), `BURST_WINDOW_S` (60), `BUDGET_ALERT` (0.8),
`FREEZE_MAX_AGE_S` (300: bursts older than this are logged but never
trigger a freeze, so rebuilding the index from history is safe),
`REPEAT_COUNT` (4) and `REPEAT_WINDOW_S` (1800) for the repeat alert.
`ESCROW_JUDGES` (comma-separated G… keys) lists the judges a merchant
accepts; by default, the judge key in `.env`. `AGENT_PAUSE_S` (65) is the
demo agent's pause before its escrow purchases. `FACILITATOR_URL` makes the
merchants use a standalone facilitator; `FACILITATOR_PORT` (4020) and
`FACILITATOR_HOST` (127.0.0.1) configure it. For agents: `ESCROW_RELAY`
(default `http://localhost:4000/api/escrow/settle`) and, for the MCP server,
`REVOKE_MAX_PAYMENT` (5). `ACCOUNT_WASM_HASH` overrides the account code the
Create page deploys and the console accepts. `EXPLORER_PORT` (4000) moves the
console.

A hosted copy (on Vercel, `VERCEL` is set) reads no `app/.env`, and only
three optional keys, each for one feature: `HOSTED_AGENT_SECRET` and
`HOSTED_FACILITATOR_SECRET` turn on the shop and live payments, and
`HOSTED_WATCHER_SECRET` turns on the watcher (`WATCH_MAX_AGE_S`, default 1800,
is how old a burst the scheduled check still acts on). They must be the keys
of `LIVE_ACCOUNT` in `app/src/config.mjs`. To give your own copy an account
of its own, run `npm run hosted-setup -- <a file outside the repository>`. It
makes the keys, deploys and funds the account with Node alone, writes every
key to that file, and prints the public values for `config.mjs`. Never put
`OWNER_SECRET`, `REVOKE_CONTRACT` or `GUARDIAN_SECRET` on a host (see
[SECURITY.md](SECURITY.md)).

## How it works

```
 owner (G…) ── grant / revoke / freeze / unfreeze ──┐
 guardian (G…) ── freeze only ──────────────────────┤
                                                    ▼
 agent (G…) ── signs as Zipper delegate ──►  Revoke smart account (C…)  ──holds──► one token (XLM, TESTDOLLAR, USDC…)
                                                    │ __check_auth
                                                    ▼
                                    token.transfer(from = account, to = merchant)
```

**Contract** ([contracts/revoke-account/src/lib.rs](contracts/revoke-account/src/lib.rs)).
Every authorization for the account must carry exactly one delegated signer
(`SOROBAN_CREDENTIALS_ADDRESS_WITH_DELEGATES`):

- If the delegate is the **owner**, the call is forwarded to the owner's key
  and anything is allowed.
- If the delegate is an **agent with a grant**, every auth context must be a
  `transfer(from = this account, to, amount)` on the granted token, to a listed
  merchant, within the per-call cap, the merchant's daily cap, the daily
  budget and the rate limit (at most `max_calls` payments in any
  `window_secs`, a sliding window),
  before expiry and while not frozen. Only then is the call forwarded
  to the agent's key (`delegate_auth`), and the spend is recorded and emitted
  as a `spend` event.
- Anything else is rejected.

Daily totals are kept per agent and per UTC day, so revoking and granting
again does not reset what the agent has already spent today. Counters are
stored under keys that never change with time (the value records its day or
window). A transaction prepared just before midnight or a minute boundary and
executed just after therefore still matches the storage it declared.

The rate limit means a runaway agent is stopped by the contract itself, even
when the off-chain watcher is not running.

The owner can hand the account to a new key with `set_owner` (for example
after a key leak). Both the old and the new key must sign, so a typo cannot
lock the account. The contract extends its own storage lifetime on every
payment and owner action, so an account in use is never archived. The guardian can
freeze but cannot unfreeze, so a watcher key can stop the agent but cannot
spend.

**How x402 works here.** The merchants use the official `@x402/express`
middleware and the `@x402/stellar` server scheme unchanged. Two pieces had to
be extended, because `@x402/stellar` 2.34 assumes the payer is a plain account:

- [app/src/facilitator.mjs](app/src/facilitator.mjs) subclasses the official
  facilitator scheme. It accepts delegated credentials (the official one
  rejects them as `unsupported_credential_type`). It also sets aside events
  emitted by the payer's own account contract (Revoke's `spend` record), which
  the official check would treat as an unexpected extra event. Every other
  check is the original: asset, recipient, exact amount, a single matching
  transfer event, fee ceiling and simulation. The fee ceiling is raised from
  50,000 to 1,000,000 stroops, because a smart account's `__check_auth` costs
  more than a plain transfer. The facilitator pays that fee, not the agent.
- [app/src/clientScheme.mjs](app/src/clientScheme.mjs) builds the payment the
  same way as the official client. The difference is the final signature
  check: the payer's signature is expected in a signed delegate, not in the
  account's own empty slot. [app/src/revokeSigner.mjs](app/src/revokeSigner.mjs)
  signs with the SDK's `buildWithDelegatesEntry` and `authorizeEntry`.

The facilitator runs inside the merchant process. The hosted OpenZeppelin
facilitator was not tested with delegated credentials.

**Owner console.** The console pages at `http://localhost:4000/console/`
(Overview, Agents, Activity, How to use it) have buttons to freeze, unfreeze and
revoke, to accept or dispute escrow deals, and a form to grant or update any agent's allowance, checked against the
contract's policy rules before anything is sent.

- **With a wallet:** press **Connect wallet** and the owner signs in
  [Varial](https://varialwallet.com/) (formerly Freighter), the Stellar
  Development Foundation's browser wallet. The explorer builds and simulates the
  transaction for the connected address (`POST /api/wallet/prepare`, refused
  unless that address is the account's owner, or its guardian for a freeze).
  The wallet shows it and the owner signs it. The explorer then relays it
  (`POST /api/wallet/submit`) only if it is a single call to `grant`,
  `revoke`, `freeze`, `unfreeze`, `escrow_accept` or `escrow_dispute` on this
  account. No key on the server is
  involved. The wallet's browser library, `@stellar/varial-sdk` (previously
  `@stellar/freighter-api`), is served from `node_modules` at
  `/vendor/varial-sdk.js`, not from a CDN.
- **Without a wallet** (**Try as demo** on a console set up with
  `npm run setup`): the explorer signs with the owner key from `app/.env`, for
  that one account only. On a fresh clone, Try as demo opens this project's
  account view only, and the owner buttons say why they refuse.
- **No account open:** `/console/` offers three ways in: Connect wallet (which
  opens the first account the wallet owns), Create your account, or Try as
  demo. **Exit** on the Try as demo banner goes back to that choice.

The explorer listens only on 127.0.0.1 and accepts these requests only with a
custom header from its own origin, so another website open in the same browser
cannot trigger them.

**Escrow with a judge** ([contracts/revoke-escrow/src/lib.rs](contracts/revoke-escrow/src/lib.rs),
[app/src/escrow.mjs](app/src/escrow.mjs)). The x402 flow pays the merchant
before the agent sees the data. For data whose quality matters, a merchant
can sell through escrow instead:

```
 agent  GET /escrow/weather ─────────────► merchant: 402 + terms (price, escrow contract, judges, one-time memo)
 agent  signs pay_escrow(merchant, price, memo) as a Zipper delegate
        ─────────────────────────────────► merchant's facilitator submits it:
        Revoke account checks the grant (same caps, budget, rate limit),
        moves the money into the escrow contract, which opens a deal
        ◄───────────────────────────────── merchant returns the data
 agent  checks it (status, JSON, required fields, servedAt at most 5 min old if present)
        good ─► accept   ─► escrow pays the merchant
        bad  ─► dispute  ─► the judge named in the deal: refund (to the account) or pay (to the merchant)
        silent ─► after the window (120 s here) anyone can claim it for the merchant
```

- `pay_escrow` is an ordinary account function that the agent may call
  under its grant. The account charges the grant exactly as for a direct
  payment, then authorizes the escrow contract to pull the amount
  (`authorize_as_current_contract`). The agent cannot choose the escrow
  contract, the judge or the window: the owner fixes them with `set_escrow`,
  and the judge may not be the owner or the account.
- The escrow contract checks that the judge is not the payer, merchant or
  agent, that the window is between 30 s and 7 days, and that a memo is used
  only once per merchant. Each deal stores its judge and deadline when it is
  opened, so changing `set_escrow` later does not affect open deals. State is
  stored before tokens move.
- The agent signs its accept or dispute; the explorer's guardian key submits
  it and pays the fee (`POST /api/escrow/settle`), but only for an `accept`
  or `dispute` on the escrow contract, for a deal this account paid. The owner
  can accept or dispute from the console or the CLI. A disputed deal can still
  be accepted ("accept anyway").
- The merchant's facilitator submits only a `pay_escrow` naming its own
  merchant, and before paying the fee it simulates the transaction and
  requires an "opened" event from the escrow contract it trusts, at its price.
  It then reads the deal back from the escrow contract and checks the token,
  amount, judge, window and memo. If anything is wrong it refunds the deal at
  once. It claims each held deal when its window ends, including deals found
  again after a restart.

**Duplicate guard and repeat alert.** The x402 client answers the same paid
GET from memory for 10 minutes (marked with an `x-revoke-cached` header),
so an agent in a loop does not pay twice for the same answer. The watcher
also alerts, without freezing, when an agent pays one merchant the same
amount 4 times in 30 minutes.

**Explorer and watcher** ([app/src/explorer.mjs](app/src/explorer.mjs)).
Polls Stellar RPC for the contract's events and stores them in `app/data/`. A
payment is labelled `x402` when the facilitator is the transaction's source,
and `escrow` when the same transaction opened a deal. Deals this account paid
are listed on the Activity page with their state and deadline.
A burst of payments (default: 3 within 60 s) triggers a `freeze` signed by the
guardian key. Using 80% of the daily budget raises an alert only.

**Readable refusals** ([app/src/explain.mjs](app/src/explain.mjs)). The
network reports only a generic auth failure when `__check_auth` says no. The
client then reads the same on-chain state the contract checks and names the
rule, for example "this merchant is not on the agent's allowed list".

## Security model

| Who | Can | Cannot |
|---|---|---|
| Owner key | Grant, revoke, freeze, unfreeze, change guardian, set the escrow contract, judge and window, accept or dispute deals, hand over ownership (with the new key), move any funds | Refund a disputed deal (only its judge can) |
| Agent key | Sign transfers of the granted token to listed merchants, and pay into escrow for them, within every limit; accept or dispute its deals | Move other tokens, pay other addresses, raise its limits, unfreeze, call any other contract function with the account's authority |
| Guardian key (watcher) | Freeze | Unfreeze, spend, change anything else |
| Facilitator | Submit a payment the agent already signed, and pay its fee | Change the amount, the recipient or the token (the signature covers them) |
| Judge key | Refund or pay a **disputed** deal | Touch a deal that is held, accepted or claimed, or any funds in the account |
| Merchant | Refund its own deal; claim an undisputed deal after its window | Claim before the window ends or while disputed |
| Console (explorer) | Build transactions for the owner's wallet, relay signed ones, freeze an account whose guardian is its watcher | Sign for the owner, change what the wallet signed, relay anything but console actions (one operation; create only with the Revoke account code and the signer as owner; money only into a Revoke account, or out of one by its owner) |
| MCP server | Sign payments as the agent | Pay past the account's rules (the account checks every payment), hold funds |
| Live site's agent key (`HOSTED_AGENT_SECRET`, on Vercel) | Pay from the live account, within its allowance: 10 XLM a day, 2 per payment, 3 a minute, merchants A and B | Pay from any other account, pay anyone else, or pay more |
| Live site's facilitator key (`HOSTED_FACILITATOR_SECRET`) | Submit the shop's payments and pay their fees | Move any account's money |
| Live site's watcher key (`HOSTED_WATCHER_SECRET`) | Freeze accounts that chose it as guardian (accounts created on the live site, unless the owner picked "No watcher") | Unfreeze, spend, change anything else |
| Test key (in the browser) | Everything an owner can, for the accounts it owns | Sign for any network but testnet. Anyone who can use that browser can read it |

Escrow payments count against the same daily budget, caps and rate limit as
direct ones. The escrow contract checks the agent's own signature, not the
account's rules, so an agent key can accept its open deals (paying the
merchant early) even after it is revoked or the account is frozen, and can
accept a deal the owner disputed, which withdraws the dispute. That releases
only money already locked for that deal's merchant; it moves nothing else.

What a stolen agent key costs at most: its daily budget for each UTC day until
the owner revokes it or the guardian freezes the account, at the rate limit,
to merchants on the list. Budgets reset at 00:00 UTC, so two days' budgets can
go out within minutes either side of midnight. The checks run in the
contract's `__check_auth`, so they hold for every client, not just this one.

The live site holds no owner key. If its three keys leaked, the most anyone
could do is spend the live account's 10 XLM a day at merchants A and B (this
project's own test merchants), pay network fees, or freeze accounts that
chose the site's watcher. Its owner key, and the guardian key that can
freeze the live account itself, stay off the host. See also
[SECURITY.md](SECURITY.md).

Not audited. Testnet only.

Dependencies: `npm audit` reports no known vulnerabilities. `@stellar/stellar-sdk`
17.4.0 pins `axios` 1.20.0, which has two published advisories
(GHSA-6746-99mh-37fc, GHSA-26pv-57r2-4g6r), so `app/package.json` overrides it
to `^1.23.0` (and `semver`, through the wallet SDK). npm applies overrides only
in the root project, so a project that installs `revoke-stellar` needs the
same two overrides.

## Changes during the hackathon

Testing on testnet found two contract bugs and one weakness, all fixed and redeployed:

- Counters were keyed by the current minute or day. A payment prepared just
  before a boundary and executed just after touched undeclared storage and
  failed. Counters now use fixed keys, with the period stored in the value.
- `freeze` by a stranger panicked instead of returning an error. It now
  returns `NotAuthorized` (17).
- The first rate limit used fixed windows, so up to twice the limit could
  pass across a window boundary. It is now a sliding window (the contract
  keeps the timestamps of recent payments, at most 50).

Adding escrow found these, also fixed:

- The first escrow contract kept deals for 60 days. Simulating its first
  deal (never sent) showed a 6.4 XLM fee, mostly rent, about 2.8 XLM of it a
  one-time extension of the contract's code. Lifetimes are now 14 days (30 for disputed deals), memos are
  kept in temporary storage, and setup extends the escrow code once at
  deploy time. Opening a deal now costs 0.014 to 0.025 XLM.
- The escrow relay and the auto-freeze both signed with the guardian key, so
  one could take the other's sequence number and the freeze never went out.
  Both now go through one queue, with a timeout and a retry.
- An accept or dispute that fails is retried, and the error tells the agent
  how long the owner has to act. Merchants look for held deals again on
  start, so a restart does not lose a claim.
- A merchant's facilitator could have paid fees for transactions that never
  opened a deal. It now simulates first and requires the escrow's "opened"
  event.

Opening it to new users added the Create page, one console for many
accounts, money in and out from the wallet, the MCP server, the standalone
facilitator and packaging. Testing those found:

- The agent's refusal reasons and its escrow lookup read the demo account
  from `app/.env` even when another account paid. They now read the paying
  account.
- The Create page's forms lost what was typed whenever a step redrew, and a
  finished step could keep showing its form. Fields now keep their values and
  each step redraws after its transaction.
- `npm pack` would have included `app/.env` and the explorer's `data/`. The
  package now lists the files it ships.
- If the MCP client set only one of its two settings, the other would have
  been filled from `app/.env`'s demo keys. The server now refuses to start.
- `stellar revoke status` stopped without `TOKEN_CONTRACT`, and
  `stellar revoke pay` paid in `TOKEN_CONTRACT` (XLM when unset), never in
  the allowance's own token. Both now use the token the allowance names, as
  the MCP server does, so the agent's commands need only the two settings.
- Settings pasted into `app/.env` with their `# …` comments, as the Create
  page shows them, kept the comment as part of the value. The loader now ends
  a value at a space followed by `#`.

Letting the live site pay, guard accounts and sign without a wallet found:

- The hosted keys were read when the server module loaded, so one badly
  pasted value (a stray newline) would have stopped every route. A bad value
  now turns off only the feature that needs it.
- On Vercel each instance remembers only the accounts it opened, so after a
  reload the console could forget "your account". The browser now sends the
  accounts it made, and the console checks each one's owner on chain.
- An alert for a burst that was frozen later, by the scheduled check or by
  hand, said "past activity, not acted on". It now says it was frozen
  afterwards, and links the freeze.

An accessibility suite added to the browser tests found these, also fixed:

- The landing page's "Connect an agent" button was dark text on a dark
  panel, and almost could not be seen.
- The console redrew its tables every 5 seconds even when nothing had
  changed. That threw keyboard focus out of the page each time. It now
  redraws only what changed, and gives focus back to the same control.
- The lime focus ring could not be seen on the lime and light sections, and
  the Create page's radio buttons showed no focus at all.
- Tabbing backwards could leave the focused control under the sticky header.
  On phones the console's header, three rows tall, stayed on screen; it now
  scrolls away.
- Console headings skipped from h1 to h3, and the step numbers and the
  Create page's locked steps had text below 4.5:1 contrast.

## Limitations

- **MPP is not supported.** `@stellar/mpp` 0.7.1 rejects contract-account
  payers: its auth check says contract authorizers "cannot be verified
  off-chain", and push mode needs a signature from an ordinary key that owns
  the funds. It is also built for `@stellar/stellar-sdk` 15, which has no
  Zipper support. Adding MPP would mean a new verifier, not a configuration
  change.
- **No Noir proof.** The optional proof that a payment followed the policy
  was not built.
- **`queryEvents` is not used.** The public testnet RPC answers
  `queryEvents` with "method not found" (it is served only by archival nodes,
  in beta), so the indexer uses `getEvents`. That covers RPC's retention
  window, 7 days: older payments, deals and alerts drop out of the console's
  lists. The account's state, its allowances and balances are read from the
  chain and stay, and the shared test account's agent is listed from its
  on-chain grant after the grant's event has aged out.
- **Contract storage on testnet must be renewed.** The account contract
  renews its own storage and its code for 30 days when an owner action or a
  payment runs within 7 days of the end; the escrow contract does the same
  when a deal opens. On 26 December 2026 two extensions, script-signed by
  the test facilitator key (anyone may extend a lifetime), took this storage
  to testnet's longest lifetime, about 180 days, so it lasts until about late
  June 2027: both contract codes, the shared, live and Varial accounts, the
  escrow and the three agent allowances in use
  ([b2e9227e…](https://stellar.expert/explorer/testnet/tx/b2e9227ed01735adecb9b5da45fca77c6724255887e482c3d0d3ce48ab11f913)),
  and the XLM those four contracts hold, kept in the XLM token contract
  ([33f8d650…](https://stellar.expert/explorer/testnet/tx/33f8d650ba0b334b07129cb494d4e7fc3c16c2f5fab1950ab86047fdaf36d72a)).
  Each allowance still ends on its own date: the shared test account's agent
  on 27 March 2027 (renewed by the owner on 27 December 2026,
  [`9c8508ac…`](https://stellar.expert/explorer/testnet/tx/9c8508ac86ad669f58c96c861aac2b29bb729d9b1dddd7b38b7d4b5a7bfedb9b)),
  after which payments need a new allowance from the owner; the Varial
  account's on 25 January 2027; the live
  account's on 26 March 2027.
- **Your own agent on the website pays only while you click.** The Create
  page's agent key buys from the test shop when you press a button; no agent
  runs on its own for you on the live site. The key lives only in that
  browser: clearing the site's data deletes it (the allowance stays on chain
  until it ends or you revoke it). The test shop runs only on a console that
  has its facilitator key (`HOSTED_FACILITATOR_SECRET`), such as the live
  site, so a local console does not offer this step unless you set one.
- **Testnet only, unaudited.** The demo uses native XLM by default so it
  runs with friendbot funds alone. `--asset testdollar` runs the same flow with
  a trustline asset. `--asset usdc` uses Circle's testnet USDC
  (`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`) once the owner
  holds some from the faucet; that run has not been done yet.
- The scripted agent (`npm run agent`) pays with the agent key in
  `app/.env`. The CLI's agent commands take `REVOKE_CONTRACT` and
  `AGENT_SECRET` from the environment, so they work for any account; its owner
  commands sign only with the demo owner key in `app/.env`. Inside the
  repository, a setting you leave out is filled from `app/.env`, so give both
  or neither. Other agents are granted, shown and revoked from the console, or
  with `--agent` on the CLI.
- **Varial is tried by hand by one person, a team member.** On 26 December
  2026 the account's owner clicked the Create page through in Varial on the
  live site, and on 27 December *Take out*, Freeze and Unfreeze (hashes
  above). No one outside the team has tried it. Browser tests
  replace the wallet library with a script holding a throwaway key, and the
  browser test key signed real transactions on the live site. Without a
  wallet, the console signs with the owner key on the server, only for the
  shared test account in Try as demo.
- **Varial cannot sign a direct Take out.** A direct withdrawal asks the
  owner to sign the account's authorization as its Protocol 27 delegate
  (`signAuthEntry` with the new address-bound preimage). Varial reads that
  the authorization is for the account (C…), not for its own address, and
  refuses. With Varial the console therefore takes money out through a
  one-time allowance: two approvals in Varial instead of one, and a key made
  in the page that pays its own fee from friendbot (see the Varial section;
  clicked through by hand in Varial on 27 December 2026). The
  browser test key signs the direct withdrawal. The CLI's owner commands
  sign with `OWNER_SECRET`, and Varial does not hand out keys, so for an
  account made with Varial the console is the way out. (A test key's secret
  can be copied into `OWNER_SECRET`.) A later contract version could add an
  owner-only withdraw that needs just the owner's own signature.
- **Only Varial, and a test key for testnet.** xBull, LOBSTR, Rabet or a
  Ledger directly, through Stellar Wallets Kit, were not added: none could be
  tested here with the real extension, and a wallet button that was never
  tried could fail for users. A Ledger may work through Varial; untested. The
  test key lives in the browser's storage, where anyone using that browser
  can read it, so it is for testnet only. **No passkeys**: signing in with a
  passkey needs a new account contract that checks WebAuthn signatures.
- **The live site holds three narrow keys, and no owner key.**
  <https://revoke-stellar.vercel.app> runs the same explorer with no
  `app/.env`. Its own agent key pays only from the site's own account (a
  visitor's agent key, made on the Create page, stays in the visitor's
  browser), and Try as demo is view only there. Its watcher looks only when something calls it:
  while someone has the account open in the console, or when the scheduled
  check calls `/api/watch`. That check is set to every 5 minutes on GitHub
  Actions, but by 26 December 2026, 20:40 UTC, GitHub had started it on
  schedule only once, at 18:45 UTC, about 8 hours after it was added (that
  run found no burst); the freeze above came from a run started by hand.
  GitHub runs schedules on a best-effort basis (late, or not at all) and
  pauses them in a repository with no activity for 60 days. So on the live
  site a burst on an
  account nobody has open may go unfrozen until the check runs. The
  contract's own limits apply all the time.
- **Anyone can make the live site's agent pay.** The buttons are open to every
  visitor, and to scripts. The contract still holds that agent to 10 XLM a day
  and 3 payments a minute, so on a busy day the budget runs out and further
  payments are refused until 00:00 UTC.
- The watcher guards only accounts whose guardian is the watcher key of the
  console you run. An account made on a local console without `app/.env` gets
  no auto-freeze; one made on the live site gets the site's watcher, unless
  its owner picks "No watcher". Either way its owner can still freeze it.
- **The MCP server was tested with the MCP SDK's stdio client**, the way MCP
  apps start servers, not inside Claude Desktop or Cursor. Escrow purchases
  through it need the console's relay (`npm run explorer` with `app/.env`).
- **The npm package is a first release.** `revoke-stellar` 0.1.0 was
  published before its own README was updated, so its npm page still shows
  the old import path `revoke/pay`: use `revoke-stellar/pay`. The next
  release carries the corrected README.
- **Escrow is a Revoke protocol, not standard x402.** It uses its own
  headers (`X-Revoke-Escrow`) and needs a merchant that runs `escrowSeller`.
  Ordinary x402 merchants are paid directly as before.
- **The judge decides off-chain.** The contract enforces who may decide and
  when, not how. Nothing about the data is stored on-chain: the judge has to
  get the request and the answer from the agent and the merchant. Whether a
  judge is neutral is up to the merchant, who lists the judges it accepts.
  The demo's judge key is held by the same person as the other keys.
- **A dispute does not take back the data**: the merchant has already
  answered. An agent that disputes everything loses only if the judge rules
  against it, so merchants should pick judges they trust.
- **No judge timeout.** A disputed deal stays locked until its judge rules,
  the payer or agent accepts it, or the merchant refunds it. If the judge
  never answers, the money stays in escrow.
- **The escrow does not check the account's rules once a deal is open** (see
  *Security model*): a revoked agent, or one on a frozen account, can still
  accept its open deals, including one the owner disputed. Closing that needs
  a new escrow contract.
- **The agent's disputes go through your console.** The agent holds no XLM
  for fees, so the watcher key of the console you run relays its accept or
  dispute. If that console is down for the whole window (120 seconds by
  default), the agent's dispute is never sent and the merchant can claim the
  deal, unless the owner presses Dispute in time from a console with their
  wallet. The live site does not relay them at all, so that nobody can spend
  its watcher key's fees.
- **Budgets are per agent.** There is no daily cap for the whole account:
  ten agents with 10 XLM a day each can spend 100 XLM a day.
- **The watcher's burst rule equals the rate limit.** By default it freezes
  the account when one agent pays 3 times within 60 seconds, which is also the
  allowance's rate limit, so an agent that uses its full rate gets frozen (the
  scripted agent pauses 65 seconds for that reason). That is deliberate for
  the demo. For real use, set the rate limit above the agent's normal pace and
  `BURST_COUNT` between the two.
- **A refund returns the money to the account but not the agent's daily
  budget**: the spend stays counted for that day.
- The agent's check is generic (status, JSON, required fields, freshness).
  It cannot tell whether correct-looking data is true.
- The duplicate guard is kept in memory, per process, and only for GET
  requests that were paid. Copies sent at the same time wait for the first.
- The escrow relay and the auto-freeze share the guardian key. They are
  queued one after the other so their sequence numbers never collide.
- The current agent key was funded by friendbot. `npm run setup` now opens
  new agent keys with 2 XLM from the owner instead, because the agent needs
  no funds of its own.
- The watcher runs as a process (on the live site, only when an open console
  or the scheduled check calls it, which GitHub starts rarely: once by
  26 December 2026, 20:40 UTC). If it is down, the on-chain limits still
  apply, but nothing freezes the account automatically.

## Layout

```
contracts/revoke-account/   Soroban smart account + tests
contracts/revoke-escrow/    Soroban escrow contract with a judge + tests
app/src/                    agent signer, x402 client + facilitator, merchants, explorer, setup
app/src/accounts.mjs        any Revoke account: reads, wallet transactions (create, fund, withdraw), the relay's checks
app/src/mcp.mjs             MCP server: Revoke tools for Claude, Cursor and other MCP clients
app/src/facilitator-server.mjs  the facilitator as a standalone HTTP service
app/src/escrow.mjs          escrow buying (agent), selling (merchant) and the relay checks
app/src/checks.mjs          the agent's checks on what it bought, and on a deal
app/bin/stellar-revoke.mjs  Stellar CLI plugin
app/public/index.html       landing page (live status line, links to the console)
app/public/landing.js       landing page script
app/public/console/         owner console pages: Overview, Agents, Activity, How to use it, Create account
app/public/console.js       console script shared by those pages
app/public/create.js        the Create account page (wizard)
app/public/wallet.js        wallet adapter (Varial, and a test key kept in the browser), the one place wallet APIs are called
app/public/live.js          the live payment buttons' requests and result lines
app/public/console-lib.js   console helpers (form checks, status), unit-tested
app/public/style.css        styles for both (Lexend from Google Fonts, system fonts when offline)
app/src/quickstart.mjs      setup with Node only (no Rust or Stellar CLI)
app/src/hosted-setup.mjs    makes the live site's own account, with Node only
app/src/testnet.mjs         friendbot and send helpers for the two setup scripts
app/src/shop.mjs            the live site's test shop (x402), and the agent that buys from it
app/src/watch.mjs           the scheduled watcher's event scan and burst rule
app/server.mjs              entry point of the hosted copy on Vercel (no owner key)
app/test/unit.test.mjs      JavaScript unit tests (npm test, run by CI)
app/test/browser/           browser tests (npm run test:browser), owner actions intercepted
app/eslint.config.js        lint rules (npm run lint, run by CI)
app/README.md               the package's own README (library, MCP server, facilitator)
.github/workflows/ci.yml    runs both test suites and lint, and builds the contracts
.github/workflows/browser.yml runs the browser tests in headless Chrome, when started by hand
.github/workflows/watch.yml asks the live site's watcher to look: set to every 5 minutes, or run by hand
SECURITY.md                 threat model, the live site's keys, how to report a problem
docs/go-to-market.md        who it is for, who to reach first, pricing ideas (a plan, not launched)
docs/launch-post.md         draft launch post (not posted)
docs/images/                logo, banner, diagrams and screenshots used in this README
```

## License

MIT
