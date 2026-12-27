# Go-to-market notes

*Internal notes for the team, December 2026. Nothing here has been posted or launched.*

## Who to reach first

1. **Developers building agents that pay over x402 on Stellar.** They feel the
   problem today: an agent with a funded key. The pitch is one changed line
   (`fetch` to `payingFetch()`) and limits the agent cannot get around.
2. **People using Claude, Cursor or other MCP clients** who want an agent to
   buy data. The pitch: a pay tool whose limits live on chain, not in a prompt.
3. **API sellers who want agent customers.** The pitch: keep the official
   x402 middleware, add escrow so cautious buyers will pay, and use a
   facilitator that understands smart accounts.
4. **Teams and agent platforms** running many agents: one account, a separate
   allowance per agent, one-click revoke, an audit trail on chain.

## How someone starts

On the live site, first a payment the site's own agent makes, so the contract
can be seen approving and refusing. Then the Create page, with Varial or a
test key in the browser, then the agent's two settings, then a first payment
from the user's own agent. What to measure: accounts created, share of new
accounts with an allowance, and time from connecting a wallet to the agent's
first payment.

## Channels

- Stellar developer channels (Discord, the developer forum), with the launch
  post in `docs/launch-post.md` and a short screen recording of the Create page.
- The x402 community: Revoke is an x402 client and facilitator for smart
  accounts, which few others offer on Stellar.
- MCP server directories, once the package is on npm.
- The hackathon showcase and SDF ecosystem posts.

## What blocks adoption today

| Gap | Why it matters | Next step |
|---|---|---|
| A user's own agent runs on their machine | On the live site, a user's own agent pays only while they click (the Create page's agent key, kept in the browser) | A hosted agent runner, or a one-click deploy template |
| Merchants need a Revoke-aware facilitator | Ordinary x402 facilitators reject delegated auth, and the live site's shop settles only its own sales | Host the standalone facilitator for testnet merchants |
| Not on npm | Developers copy files today | Publish after a name check and a review of the exports |
| Varial cannot sign a direct Take out | Varial users are the main audience. Varial signed every Create page step by hand, but it signs authorizations only for its own address. The console works around it with a one-time allowance (two approvals; run by a script on testnet, not yet clicked through in Varial) | An owner-only withdraw in the next contract version (only the owner's own signature, which Varial gives, so one approval), then wallets through Stellar Wallets Kit one by one, each tested with the real extension |
| No passkeys | Outside testnet, many users have no browser wallet | A passkey account contract (WebAuthn checks) |
| Testnet, unaudited | No real money until audited | Audit before mainnet |

## Pricing (a plan, not live)

Nothing is charged today, and nobody has been asked to pay. This is a
proposal to test with the first users.

- **Free, always:** the contracts, the library, the CLI and the MCP server
  are open source (MIT). Anyone can run them, and the console, themselves.
- **Hosted service, for teams that do not want to run servers:** a
  facilitator that settles their merchants' payments, the watcher with alerts
  (email or webhook), and a hosted console for many accounts.
  - Free tier: one account and a monthly allowance of payments, enough to try
    it.
  - Paid: a flat monthly fee per organisation, or a small fee per settled
    payment, whichever proves simpler for the first users. Escrow deals could
    carry a separate small fee, because the facilitator pays more to open one.
- **Judges as a service:** later, a neutral judge for escrow disputes, paid
  per dispute.

The numbers will come from talking to the first ten users and from the real
fees on mainnet; none are set yet.

## Next 30 days

1. Record the Create page with Varial; publish those transactions as wallet-signed evidence.
2. Host the facilitator for testnet merchants (the console is hosted now).
3. Publish the package; list the MCP server.
4. Ask three x402 API sellers to add escrow routes, and five agent developers to try the allowance.
5. Add one more wallet, tested with its real extension.
