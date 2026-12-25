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

Wallet, then the Create page, then the agent's two settings, then a first
payment. What to measure once the console is hosted: accounts created, share
of new accounts with an allowance, and time from connecting a wallet to the
agent's first payment.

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
| The console runs only locally | A new user must install Node | Host the console and the Create page |
| Merchants need a Revoke-aware facilitator | Ordinary x402 facilitators reject delegated auth | Host the standalone facilitator for testnet merchants |
| Not on npm | Developers copy files today | Publish after a name check and a review of the exports |
| Varial only, tested with a stand-in | Some users have other wallets | Click through with Varial, then add wallets through Stellar Wallets Kit one by one, each tested with the real extension |
| No passkeys | Many users have no browser wallet | A passkey account contract (WebAuthn checks) |
| Testnet, unaudited | No real money until audited | Audit before mainnet |

## Next 30 days

1. Record the Create page with Varial; publish those transactions as wallet-signed evidence.
2. Host the console and the facilitator on testnet.
3. Publish the package; list the MCP server.
4. Ask three x402 API sellers to add escrow routes, and five agent developers to try the allowance.
5. Add one more wallet, tested with its real extension.
