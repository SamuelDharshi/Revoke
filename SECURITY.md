# Security

Revoke is a hackathon project that runs on Stellar **testnet**. It has **not
been audited**. Do not use it with real money.

## What protects the money

- The account contract checks every payment an agent signs, in
  `__check_auth`: the token, the merchant, the daily budget, the per-payment
  cap, the merchant's daily cap, the rate limit, the expiry, and whether the
  account is frozen. These checks hold for every client, not just this
  project's.
- Only the owner key can grant, revoke, unfreeze, change keys or take money
  out. The guardian key can only freeze.
- The full table of who can do what, and what a stolen agent key can cost,
  is in the README under *Security model*.

## The live site's keys

<https://revoke-stellar.vercel.app> holds three keys, as sensitive Vercel
environment variables. Each has one narrow power:

| Key | Can | Cannot |
|---|---|---|
| `HOSTED_AGENT_SECRET` | Sign payments from the live site's own account, within its allowance: 10 XLM a day, 2 per payment, 3 a minute, to this project's test merchants A and B | Pay from any other account, pay anyone else, or pay more |
| `HOSTED_FACILITATOR_SECRET` | Submit the shop's payments and pay their network fees | Move any account's money |
| `HOSTED_WATCHER_SECRET` | Freeze accounts that chose it as guardian | Unfreeze, spend, or change anything else |

The live account's owner key, and the guardian key that can freeze the live
account itself, stay off the host. `OWNER_SECRET`, `REVOKE_CONTRACT` and
`GUARDIAN_SECRET` must never be set on a hosted copy: with the first two set,
any visitor could use the console's owner routes on that account.

## The browser test key

The Create page can make a test key and keep it in the browser's local
storage. Anyone who can use that browser profile, and any script running on
the page, could read it. It signs for testnet only and refuses other networks
and other addresses. The pages escape text that comes from merchants and
link only `http(s)` addresses, to keep other scripts off the page.

The agent key that the Create page can make (to try your own agent on the
test shop) is kept the same way, under its own name. It can do only what
its allowance lets it: it signs the account's authorization for one payment
that the console built, and the console checks that the authorization pays
exactly the item's price to the item's merchant, and nothing else, before it
pays the shop. Its secret never leaves the page.

## The console's web routes

- Owner actions, wallet relays and live payments need a custom header, a
  same-origin request and a JSON body, so another website cannot trigger
  them from a visitor's browser.
- The console only relays transactions it built for the owner's wallet: one
  operation, create only with the Revoke account code, money only into a
  Revoke account, or out of one by its owner.
- `GET /api/watch` is public. It can only freeze accounts that run Revoke's
  code, name the site's watcher as guardian, and had a real burst. It scans
  at most once every 20 seconds per server instance.
- The escrow relay pays fees with the watcher key, so it is off on the live
  site.

## Known limits

- An agent can still accept its open escrow deals after it is revoked or the
  account is frozen. That releases only money already locked for that deal's
  merchant.
- Budgets reset at 00:00 UTC, so two days' budgets can go out within minutes
  either side of midnight.
- Anyone can make the live site's agent pay. The contract still caps it at
  10 XLM a day.

## Reporting a problem

Open an issue at <https://github.com/SamuelDharshi/Revoke/issues>. If the
details should stay private until a fix is ready, open an issue that asks
for a private channel, and leave the details out.
