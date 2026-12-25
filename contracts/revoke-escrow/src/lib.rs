//! Revoke escrow: holds a payment until the buyer confirms what it bought.
//!
//! A payer (a Revoke account, on behalf of one of its agents) opens a deal:
//! the tokens move from the payer into this contract, and nobody can move
//! them except through the rules below. Every deal settles exactly once.
//!
//! ```text
//!            accept (agent or payer) / claim after release_at (anyone)
//!   Held ─────────────────────────────────────────────────────────────► Released → merchant
//!    │ \
//!    │  └─ refund (merchant) ──────────────────────────────────────────► Refunded → payer
//!    │
//!    └─ dispute (agent or payer, before release_at) ─► Disputed
//!                                                          ├─ resolve(pay)    (judge)    ► Released → merchant
//!                                                          ├─ resolve(refund) (judge)    ► Refunded → payer
//!                                                          ├─ accept          (agent or payer) ► Released → merchant
//!                                                          └─ refund          (merchant) ► Refunded → payer
//! ```
//!
//! The judge is fixed per deal when it is opened, so changing it later does
//! not affect deals already open. The judge can only send a disputed deal's
//! money to that deal's merchant or back to that deal's payer.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, Symbol,
};

/// Shortest and longest time a payer may give itself to complain.
pub const MIN_WINDOW_SECS: u64 = 30;
pub const MAX_WINDOW_SECS: u64 = 7 * 86_400;

// Storage lifetimes, in ledgers (about 17,280 a day). Rent is paid for every
// ledger an entry is kept, so keep them only as long as they are needed:
// an open deal lives at least 14 days (longer than the longest complaint
// window), a disputed one at least 30 days so the judge has time, and the
// per-request reference only 2 days (merchants issue them for minutes).
// An archived persistent entry can still be restored; nothing is lost.
const DAY_LEDGERS: u32 = 17_280;
const DEAL_TTL: u32 = DAY_LEDGERS * 14;
const DISPUTE_TTL: u32 = DAY_LEDGERS * 30;
const MEMO_TTL: u32 = DAY_LEDGERS * 2;
const INSTANCE_THRESHOLD: u32 = DAY_LEDGERS * 7;
const INSTANCE_TTL: u32 = DAY_LEDGERS * 30;

#[contracterror]
#[derive(Debug, Copy, Clone, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    BadAmount = 1,
    BadWindow = 2,
    NotFound = 3,
    NotOpen = 4,
    NotDisputed = 5,
    TooEarly = 6,
    TooLate = 7,
    NotAParty = 8,
    MemoUsed = 9,
    JudgeIsAParty = 10,
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Held,
    Disputed,
    Released,
    Refunded,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Deal {
    /// Where the money came from and goes back to on a refund.
    pub payer: Address,
    /// The key that bought on the payer's behalf; it may accept or dispute.
    pub agent: Address,
    pub merchant: Address,
    pub token: Address,
    pub amount: i128,
    /// Decides a disputed deal. Fixed when the deal is opened.
    pub judge: Address,
    pub opened_at: u64,
    /// After this time an undisputed deal can be claimed by the merchant.
    pub release_at: u64,
    /// The merchant's reference for the request this deal pays for.
    pub memo: BytesN<32>,
    pub status: Status,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Next,
    Deal(u64),
    Memo(Address, BytesN<32>),
}

/// One event per change, so an indexer can rebuild every deal from events.
#[contractevent(topics = ["deal"])]
pub struct DealEvt {
    #[topic]
    pub id: u64,
    #[topic]
    pub payer: Address,
    pub action: Symbol,
    pub agent: Address,
    pub merchant: Address,
    pub token: Address,
    pub amount: i128,
    pub release_at: u64,
    pub by: Option<Address>,
}

#[contract]
pub struct RevokeEscrow;

fn load(env: &Env, id: u64) -> Result<Deal, Error> {
    env.storage()
        .persistent()
        .get(&Key::Deal(id))
        .ok_or(Error::NotFound)
}

fn store(env: &Env, id: u64, d: &Deal) {
    let k = Key::Deal(id);
    env.storage().persistent().set(&k, d);
    // Extends only when below the target, so this is usually free.
    let ttl = if d.status == Status::Disputed { DISPUTE_TTL } else { DEAL_TTL };
    env.storage().persistent().extend_ttl(&k, ttl, ttl);
}

fn publish(env: &Env, id: u64, d: &Deal, action: &str, by: Option<Address>) {
    DealEvt {
        id,
        payer: d.payer.clone(),
        action: Symbol::new(env, action),
        agent: d.agent.clone(),
        merchant: d.merchant.clone(),
        token: d.token.clone(),
        amount: d.amount,
        release_at: d.release_at,
        by,
    }
    .publish(env);
}

/// Pay the deal out (to the merchant or back to the payer) and close it.
fn settle(env: &Env, id: u64, mut d: Deal, to_merchant: bool, action: &str, by: Option<Address>) {
    let to = if to_merchant { d.merchant.clone() } else { d.payer.clone() };
    d.status = if to_merchant { Status::Released } else { Status::Refunded };
    // State first, then the transfer: a deal can never be paid out twice.
    store(env, id, &d);
    token::Client::new(env, &d.token).transfer(&env.current_contract_address(), &to, &d.amount);
    publish(env, id, &d, action, by);
}

/// `by` must be the deal's agent or its payer, and must have signed.
fn party(d: &Deal, by: &Address) -> Result<(), Error> {
    if *by != d.agent && *by != d.payer {
        return Err(Error::NotAParty);
    }
    by.require_auth();
    Ok(())
}

#[contractimpl]
impl RevokeEscrow {
    /// Lock `amount` of `token` from `payer` for `merchant`. Returns the deal id.
    #[allow(clippy::too_many_arguments)]
    pub fn open(
        env: Env,
        payer: Address,
        agent: Address,
        merchant: Address,
        token: Address,
        amount: i128,
        judge: Address,
        window_secs: u64,
        memo: BytesN<32>,
    ) -> Result<u64, Error> {
        payer.require_auth();
        if amount <= 0 {
            return Err(Error::BadAmount);
        }
        if !(MIN_WINDOW_SECS..=MAX_WINDOW_SECS).contains(&window_secs) {
            return Err(Error::BadWindow);
        }
        if judge == payer || judge == merchant || judge == agent {
            return Err(Error::JudgeIsAParty);
        }
        let mkey = Key::Memo(merchant.clone(), memo.clone());
        if env.storage().temporary().has(&mkey) {
            return Err(Error::MemoUsed);
        }
        let id: u64 = env.storage().instance().get(&Key::Next).unwrap_or(1);
        env.storage().instance().set(&Key::Next, &(id + 1));
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_TTL);

        token::Client::new(&env, &token).transfer(&payer, &env.current_contract_address(), &amount);

        let now = env.ledger().timestamp();
        let d = Deal {
            payer,
            agent,
            merchant,
            token,
            amount,
            judge,
            opened_at: now,
            release_at: now + window_secs,
            memo,
            status: Status::Held,
        };
        store(&env, id, &d);
        env.storage().temporary().set(&mkey, &id);
        env.storage().temporary().extend_ttl(&mkey, MEMO_TTL, MEMO_TTL);
        publish(&env, id, &d, "opened", None);
        Ok(id)
    }

    /// The buyer is satisfied: pay the merchant now. Also withdraws a dispute.
    pub fn accept(env: Env, id: u64, by: Address) -> Result<(), Error> {
        let d = load(&env, id)?;
        if d.status != Status::Held && d.status != Status::Disputed {
            return Err(Error::NotOpen);
        }
        party(&d, &by)?;
        settle(&env, id, d, true, "accepted", Some(by));
        Ok(())
    }

    /// The buyer did not get what it paid for: keep the money locked for the judge.
    pub fn dispute(env: Env, id: u64, by: Address) -> Result<(), Error> {
        let mut d = load(&env, id)?;
        if d.status != Status::Held {
            return Err(Error::NotOpen);
        }
        if env.ledger().timestamp() >= d.release_at {
            return Err(Error::TooLate);
        }
        party(&d, &by)?;
        d.status = Status::Disputed;
        store(&env, id, &d);
        publish(&env, id, &d, "disputed", Some(by));
        Ok(())
    }

    /// No complaint in time: anyone may release the money to the merchant.
    pub fn claim(env: Env, id: u64) -> Result<(), Error> {
        let d = load(&env, id)?;
        if d.status != Status::Held {
            return Err(Error::NotOpen);
        }
        if env.ledger().timestamp() < d.release_at {
            return Err(Error::TooEarly);
        }
        settle(&env, id, d, true, "claimed", None);
        Ok(())
    }

    /// The merchant gives the money back (for example after a mistake).
    pub fn refund(env: Env, id: u64) -> Result<(), Error> {
        let d = load(&env, id)?;
        if d.status != Status::Held && d.status != Status::Disputed {
            return Err(Error::NotOpen);
        }
        d.merchant.require_auth();
        let m = d.merchant.clone();
        settle(&env, id, d, false, "refunded", Some(m));
        Ok(())
    }

    /// The deal's judge decides a dispute: refund the payer or pay the merchant.
    pub fn resolve(env: Env, id: u64, refund: bool) -> Result<(), Error> {
        let d = load(&env, id)?;
        if d.status != Status::Disputed {
            return Err(Error::NotDisputed);
        }
        d.judge.require_auth();
        let j = d.judge.clone();
        let action = if refund { "judge_refund" } else { "judge_pay" };
        settle(&env, id, d, !refund, action, Some(j));
        Ok(())
    }

    // ---- views ----
    pub fn get_deal(env: Env, id: u64) -> Option<Deal> {
        env.storage().persistent().get(&Key::Deal(id))
    }

    /// The deal a merchant's request reference was paid with, if any. Kept
    /// for about 2 days; the deal itself is kept much longer.
    pub fn deal_for(env: Env, merchant: Address, memo: BytesN<32>) -> Option<u64> {
        env.storage().temporary().get(&Key::Memo(merchant, memo))
    }
}

#[cfg(test)]
mod test;
