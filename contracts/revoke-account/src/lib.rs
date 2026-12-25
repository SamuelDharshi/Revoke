//! Revoke: a Soroban smart account that lets a human (the owner) give an AI agent
//! a revocable, policy-bound spending allowance, using Protocol 27 "Zipper"
//! delegated authentication.
//!
//! How auth works
//! --------------
//! The account verifies no signature of its own. Every authorization entry for
//! this account must carry exactly one delegated signer (Zipper
//! `AddressWithDelegates` credentials):
//!
//! * If the delegate is the **owner**, the request is forwarded to the owner
//!   and anything is allowed.
//! * If the delegate is an **agent** with an active grant, every auth context
//!   must be a `transfer(from = this account, to, amount)` on the grant's
//!   token, to an allow-listed merchant, within the per-call cap, the
//!   merchant's daily cap and the agent's daily budget. Only then is the
//!   request forwarded to the agent's key, and the spend is recorded.
//! * Anything else is rejected.
//!
//! Owner / guardian functions use plain `require_auth` on those addresses.
//! The guardian (for example an anomaly watcher) can freeze the account, but
//! only the owner can unfreeze it.
//!
//! Escrow payments
//! ---------------
//! `pay_escrow` lets an agent pay into the Revoke escrow contract instead of
//! paying the merchant directly. It passes exactly the same policy as a
//! transfer (one shared `charge` function) and counts against the budget and
//! caps when the money is locked. The tokens then leave this account, so
//! neither the owner nor any agent can touch them until the deal settles. The
//! owner sets the escrow contract, the judge and the complaint window with
//! `set_escrow`, and can accept or dispute a deal itself (for example after
//! revoking the agent that opened it).
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractevent, contractimpl, contracttype,
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contractclient,
    crypto::Hash,
    symbol_short, vec, Address, BytesN, Env, IntoVal, Map, Symbol, TryFromVal, Val, Vec,
};

const DAY_SECS: u64 = 86_400;
// Keep persistent entries alive for roughly 30 days of ledgers.
const TTL_THRESHOLD: u32 = 17_280 * 7;
const TTL_EXTEND: u32 = 17_280 * 30;

#[contracterror]
#[derive(Debug, Copy, Clone, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NoDelegate = 1,
    TooManyDelegates = 2,
    UnknownDelegate = 3,
    Frozen = 4,
    GrantExpired = 5,
    NotATransfer = 6,
    WrongToken = 7,
    WrongSource = 8,
    MerchantNotAllowed = 9,
    OverPerCallCap = 10,
    OverDailyBudget = 11,
    OverMerchantCap = 12,
    BadAmount = 13,
    BadPolicy = 14,
    NoGrant = 15,
    RateLimited = 16,
    NotAuthorized = 17,
    // Added with escrow; earlier codes keep their numbers.
    NoEscrow = 18,
}

/// The policy an owner attaches to an agent.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Grant {
    /// The only token (SAC or SEP-41 contract) the agent may move.
    pub token: Address,
    /// Max total the agent may spend per UTC day.
    pub daily_budget: i128,
    /// Max amount of any single transfer.
    pub per_call_cap: i128,
    /// Allowed merchants and each one's daily cap.
    pub merchants: Map<Address, i128>,
    /// Unix seconds after which the grant stops working.
    pub expires_at: u64,
    /// At most this many payments in any `window_secs` (0 = no rate limit,
    /// at most 50). A sliding window: it stops a runaway agent on-chain, even
    /// if no off-chain watcher is up, with no burst at window boundaries.
    pub max_calls: u32,
    /// Length of the sliding rate-limit window in seconds.
    pub window_secs: u64,
}

/// Where escrow payments go, who decides disputes, and how long a buyer has
/// to complain. Set by the owner; each deal keeps the judge and window it
/// was opened with.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EscrowCfg {
    pub contract: Address,
    pub judge: Address,
    pub window_secs: u64,
}

/// The Revoke escrow contract's calls that this account makes.
#[contractclient(name = "EscrowClient")]
pub trait EscrowApi {
    #[allow(clippy::too_many_arguments)]
    fn open(
        env: Env,
        payer: Address,
        agent: Address,
        merchant: Address,
        token: Address,
        amount: i128,
        judge: Address,
        window_secs: u64,
        memo: BytesN<32>,
    ) -> u64;
    fn accept(env: Env, id: u64, by: Address);
    fn dispute(env: Env, id: u64, by: Address);
}

// Same bounds as the escrow contract.
const MIN_ESCROW_WINDOW: u64 = 30;
const MAX_ESCROW_WINDOW: u64 = 7 * DAY_SECS;

#[contracttype]
#[derive(Clone)]
enum Key {
    Owner,
    Guardian,
    Frozen,
    Escrow,
    Grant(Address),
    // Counters live under keys that never change with time; the value holds
    // the period it belongs to. A key built from the current day or minute
    // would change if a transaction is prepared in one period and executes in
    // the next, and the transaction would then fail on a storage footprint
    // mismatch.
    Spent(Address),
    SpentAt(Address, Address),
    Calls(Address),
}

#[contractevent(topics = ["granted"])]
pub struct Granted {
    #[topic]
    pub agent: Address,
    pub token: Address,
    pub daily_budget: i128,
    pub per_call_cap: i128,
    pub expires_at: u64,
}

#[contractevent(topics = ["revoked"])]
pub struct Revoked {
    #[topic]
    pub agent: Address,
}

#[contractevent(topics = ["spend"])]
pub struct Spend {
    #[topic]
    pub agent: Address,
    #[topic]
    pub merchant: Address,
    pub token: Address,
    pub amount: i128,
    pub day_total: i128,
}

#[contractevent(topics = ["owner"])]
pub struct OwnerChanged {
    pub old: Address,
    pub new: Address,
}

#[contractevent(topics = ["guardian"])]
pub struct GuardianChanged {
    pub old: Address,
    pub new: Address,
}

#[contractevent(topics = ["frozen"])]
pub struct FrozenEvt {
    pub by: Address,
    pub frozen: bool,
}

#[contractevent(topics = ["escrow"])]
pub struct EscrowSet {
    pub contract: Address,
    pub judge: Address,
    pub window_secs: u64,
}

#[contract]
pub struct RevokeAccount;

fn owner(env: &Env) -> Address {
    env.storage().instance().get(&Key::Owner).unwrap()
}

fn is_frozen(env: &Env) -> bool {
    env.storage().instance().get(&Key::Frozen).unwrap_or(false)
}

/// Keep the contract instance (owner, guardian, frozen flag) from being
/// archived while the account is in use.
fn keep_alive(env: &Env) {
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}

fn bump(env: &Env, key: &Key) {
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND);
}

// Upper bound on max_calls: the sliding window stores one timestamp per call.
const MAX_CALLS_LIMIT: u32 = 50;

// Ledgers to keep counters alive: 3 days even if ledgers closed every second.
const COUNTER_TTL: u32 = 3 * DAY_SECS as u32;

/// Read a counter for `period`; a value from an earlier period counts as 0.
fn read_counter(env: &Env, key: &Key, period: u64) -> i128 {
    match env.storage().temporary().get::<Key, (u64, i128)>(key) {
        Some((p, v)) if p == period => v,
        _ => 0,
    }
}

fn write_counter(env: &Env, key: &Key, period: u64, value: i128) {
    env.storage().temporary().set(key, &(period, value));
    env.storage().temporary().extend_ttl(key, COUNTER_TTL / 2, COUNTER_TTL);
}

fn check_policy(g: &Grant) -> Result<(), Error> {
    if g.daily_budget <= 0 || g.per_call_cap <= 0 || g.per_call_cap > g.daily_budget {
        return Err(Error::BadPolicy);
    }
    if g.max_calls > MAX_CALLS_LIMIT || (g.max_calls > 0 && (g.window_secs == 0 || g.window_secs > DAY_SECS)) {
        return Err(Error::BadPolicy);
    }
    for (_, cap) in g.merchants.iter() {
        if cap <= 0 {
            return Err(Error::BadPolicy);
        }
    }
    Ok(())
}

#[contractimpl]
impl RevokeAccount {
    pub fn __constructor(env: Env, owner: Address, guardian: Address) {
        env.storage().instance().set(&Key::Owner, &owner);
        env.storage().instance().set(&Key::Guardian, &guardian);
        env.storage().instance().set(&Key::Frozen, &false);
    }

    /// Give (or replace) an agent's allowance.
    pub fn grant(env: Env, agent: Address, grant: Grant) -> Result<(), Error> {
        owner(&env).require_auth();
        check_policy(&grant)?;
        if grant.expires_at <= env.ledger().timestamp() {
            return Err(Error::GrantExpired);
        }
        let key = Key::Grant(agent.clone());
        env.storage().persistent().set(&key, &grant);
        bump(&env, &key);
        keep_alive(&env);
        Granted {
            agent,
            token: grant.token,
            daily_budget: grant.daily_budget,
            per_call_cap: grant.per_call_cap,
            expires_at: grant.expires_at,
        }
        .publish(&env);
        Ok(())
    }

    /// Instantly remove an agent's allowance.
    pub fn revoke(env: Env, agent: Address) -> Result<(), Error> {
        owner(&env).require_auth();
        let key = Key::Grant(agent.clone());
        if !env.storage().persistent().has(&key) {
            return Err(Error::NoGrant);
        }
        env.storage().persistent().remove(&key);
        keep_alive(&env);
        Revoked { agent }.publish(&env);
        Ok(())
    }

    /// Freeze all agent spending. Owner or guardian.
    pub fn freeze(env: Env, by: Address) -> Result<(), Error> {
        let guardian: Address = env.storage().instance().get(&Key::Guardian).unwrap();
        if by != owner(&env) && by != guardian {
            return Err(Error::NotAuthorized);
        }
        by.require_auth();
        env.storage().instance().set(&Key::Frozen, &true);
        keep_alive(&env);
        FrozenEvt { by, frozen: true }.publish(&env);
        Ok(())
    }

    /// Lift a freeze. Owner only.
    pub fn unfreeze(env: Env) {
        let o = owner(&env);
        o.require_auth();
        env.storage().instance().set(&Key::Frozen, &false);
        keep_alive(&env);
        FrozenEvt { by: o, frozen: false }.publish(&env);
    }

    pub fn set_guardian(env: Env, guardian: Address) {
        owner(&env).require_auth();
        let old: Address = env.storage().instance().get(&Key::Guardian).unwrap();
        env.storage().instance().set(&Key::Guardian, &guardian);
        keep_alive(&env);
        GuardianChanged { old, new: guardian }.publish(&env);
    }

    /// Hand the account to a new owner key (for example after a key leak).
    /// Both keys must sign, so a typo cannot lock the account.
    pub fn set_owner(env: Env, new_owner: Address) {
        let old = owner(&env);
        old.require_auth();
        new_owner.require_auth();
        env.storage().instance().set(&Key::Owner, &new_owner);
        keep_alive(&env);
        OwnerChanged { old, new: new_owner }.publish(&env);
    }

    /// Choose the escrow contract, the judge and the complaint window.
    pub fn set_escrow(env: Env, cfg: EscrowCfg) -> Result<(), Error> {
        let o = owner(&env);
        o.require_auth();
        if !(MIN_ESCROW_WINDOW..=MAX_ESCROW_WINDOW).contains(&cfg.window_secs) {
            return Err(Error::BadPolicy);
        }
        // The judge must not be the account or its owner.
        if cfg.judge == o || cfg.judge == env.current_contract_address() {
            return Err(Error::BadPolicy);
        }
        env.storage().instance().set(&Key::Escrow, &cfg);
        keep_alive(&env);
        EscrowSet {
            contract: cfg.contract,
            judge: cfg.judge,
            window_secs: cfg.window_secs,
        }
        .publish(&env);
        Ok(())
    }

    /// Agent: pay `merchant` through escrow. Same policy as a direct payment;
    /// the money is locked in the escrow contract until the deal settles.
    /// Returns the escrow deal id.
    pub fn pay_escrow(
        env: Env,
        agent: Address,
        merchant: Address,
        amount: i128,
        memo: BytesN<32>,
    ) -> Result<u64, Error> {
        agent.require_auth();
        let cfg: EscrowCfg = env
            .storage()
            .instance()
            .get(&Key::Escrow)
            .ok_or(Error::NoEscrow)?;
        let (gkey, grant) = active_grant(&env, &agent)?;
        charge(&env, &agent, &gkey, &grant, &vec![&env, (merchant.clone(), amount)])?;
        let me = env.current_contract_address();
        // The escrow contract pulls the tokens from this account; allow
        // exactly that one transfer, nothing else.
        env.authorize_as_current_contract(vec![
            &env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: grant.token.clone(),
                    fn_name: Symbol::new(&env, "transfer"),
                    args: (me.clone(), cfg.contract.clone(), amount).into_val(&env),
                },
                sub_invocations: Vec::new(&env),
            }),
        ]);
        Ok(EscrowClient::new(&env, &cfg.contract).open(
            &me,
            &agent,
            &merchant,
            &grant.token,
            &amount,
            &cfg.judge,
            &cfg.window_secs,
            &memo,
        ))
    }

    /// Owner: accept an escrow deal this account paid (pays the merchant now).
    pub fn escrow_accept(env: Env, id: u64) -> Result<(), Error> {
        let cfg = escrow_for_owner(&env)?;
        EscrowClient::new(&env, &cfg.contract).accept(&id, &env.current_contract_address());
        Ok(())
    }

    /// Owner: dispute an escrow deal this account paid (locks it for the judge).
    pub fn escrow_dispute(env: Env, id: u64) -> Result<(), Error> {
        let cfg = escrow_for_owner(&env)?;
        EscrowClient::new(&env, &cfg.contract).dispute(&id, &env.current_contract_address());
        Ok(())
    }

    // ---- views ----
    pub fn get_escrow(env: Env) -> Option<EscrowCfg> {
        env.storage().instance().get(&Key::Escrow)
    }
    pub fn get_owner(env: Env) -> Address {
        owner(&env)
    }
    pub fn get_guardian(env: Env) -> Address {
        env.storage().instance().get(&Key::Guardian).unwrap()
    }
    pub fn frozen(env: Env) -> bool {
        is_frozen(&env)
    }
    pub fn get_grant(env: Env, agent: Address) -> Option<Grant> {
        env.storage().persistent().get(&Key::Grant(agent))
    }
    pub fn spent_today(env: Env, agent: Address) -> i128 {
        let day = env.ledger().timestamp() / DAY_SECS;
        read_counter(&env, &Key::Spent(agent), day)
    }
    pub fn spent_today_at(env: Env, agent: Address, merchant: Address) -> i128 {
        let day = env.ledger().timestamp() / DAY_SECS;
        read_counter(&env, &Key::SpentAt(agent, merchant), day)
    }
}

fn arg<T: TryFromVal<Env, Val>>(env: &Env, args: &Vec<Val>, i: u32) -> Result<T, Error> {
    let v = args.get(i).ok_or(Error::NotATransfer)?;
    T::try_from_val(env, &v).map_err(|_| Error::NotATransfer)
}

fn escrow_for_owner(env: &Env) -> Result<EscrowCfg, Error> {
    owner(env).require_auth();
    keep_alive(env);
    env.storage().instance().get(&Key::Escrow).ok_or(Error::NoEscrow)
}

/// The agent's grant, if the account is not frozen and the grant is live.
fn active_grant(env: &Env, agent: &Address) -> Result<(Key, Grant), Error> {
    if is_frozen(env) {
        return Err(Error::Frozen);
    }
    let gkey = Key::Grant(agent.clone());
    let grant: Grant = env
        .storage()
        .persistent()
        .get(&gkey)
        .ok_or(Error::UnknownDelegate)?;
    if env.ledger().timestamp() >= grant.expires_at {
        return Err(Error::GrantExpired);
    }
    Ok((gkey, grant))
}

/// The one place spending rules are enforced, for direct and escrow payments
/// alike: rate limit, per-payment cap, allow-listed merchant and its daily
/// cap, daily budget. Records the spend and emits a `spend` event per payment.
fn charge(
    env: &Env,
    agent: &Address,
    gkey: &Key,
    grant: &Grant,
    payments: &Vec<(Address, i128)>,
) -> Result<(), Error> {
    let now = env.ledger().timestamp();
    let day = now / DAY_SECS;

    // On-chain rate limit: at most `max_calls` payments in any `window_secs`.
    if grant.max_calls > 0 {
        // Sliding window: keep the timestamps of recent payments, drop the
        // ones older than the window, and refuse if one more would exceed it.
        let ckey = Key::Calls(agent.clone());
        let stamps: Vec<u64> = env.storage().temporary().get(&ckey).unwrap_or(Vec::new(env));
        let mut recent: Vec<u64> = Vec::new(env);
        for ts in stamps.iter() {
            if ts + grant.window_secs > now {
                recent.push_back(ts);
            }
        }
        for _ in 0..payments.len() {
            recent.push_back(now);
        }
        if recent.len() > grant.max_calls {
            return Err(Error::RateLimited);
        }
        env.storage().temporary().set(&ckey, &recent);
        env.storage().temporary().extend_ttl(&ckey, COUNTER_TTL / 2, COUNTER_TTL);
    }
    let dkey = Key::Spent(agent.clone());
    let mut day_total: i128 = read_counter(env, &dkey, day);

    for (to, amount) in payments.iter() {
        if amount <= 0 {
            return Err(Error::BadAmount);
        }
        let mcap = grant.merchants.get(to.clone()).ok_or(Error::MerchantNotAllowed)?;
        if amount > grant.per_call_cap {
            return Err(Error::OverPerCallCap);
        }
        day_total = day_total.checked_add(amount).ok_or(Error::BadAmount)?;
        if day_total > grant.daily_budget {
            return Err(Error::OverDailyBudget);
        }
        let mkey = Key::SpentAt(agent.clone(), to.clone());
        let m_total = read_counter(env, &mkey, day) + amount;
        if m_total > mcap {
            return Err(Error::OverMerchantCap);
        }
        write_counter(env, &mkey, day, m_total);
        Spend {
            agent: agent.clone(),
            merchant: to,
            token: grant.token.clone(),
            amount,
            day_total,
        }
        .publish(env);
    }
    write_counter(env, &dkey, day, day_total);
    bump(env, gkey);
    keep_alive(env);
    Ok(())
}

/// An agent's signature may only authorize plain token transfers out of this
/// account, and only within its grant.
fn authorize_agent(env: &Env, agent: &Address, contexts: &Vec<Context>) -> Result<(), Error> {
    let (gkey, grant) = active_grant(env, agent)?;
    let me = env.current_contract_address();
    let mut payments: Vec<(Address, i128)> = Vec::new(env);
    for ctx in contexts.iter() {
        let c = match ctx {
            Context::Contract(c) => c,
            _ => return Err(Error::NotATransfer),
        };
        if c.fn_name != symbol_short!("transfer") || c.args.len() != 3 {
            return Err(Error::NotATransfer);
        }
        if c.contract != grant.token {
            return Err(Error::WrongToken);
        }
        let from: Address = arg(env, &c.args, 0)?;
        let to: Address = arg(env, &c.args, 1)?;
        let amount: i128 = arg(env, &c.args, 2)?;
        if from != me {
            return Err(Error::WrongSource);
        }
        payments.push_back((to, amount));
    }
    charge(env, agent, &gkey, &grant, &payments)
}

#[contractimpl]
impl CustomAccountInterface for RevokeAccount {
    type Signature = ();
    type Error = Error;

    fn __check_auth(
        env: Env,
        _payload: Hash<32>,
        _sig: (),
        contexts: Vec<Context>,
    ) -> Result<(), Error> {
        let delegates = env.custom_account().get_delegated_signers();
        if delegates.is_empty() {
            return Err(Error::NoDelegate);
        }
        if delegates.len() > 1 {
            return Err(Error::TooManyDelegates);
        }
        let d = delegates.get(0).unwrap();
        if d == owner(&env) {
            env.custom_account().delegate_auth(&d);
            return Ok(());
        }
        authorize_agent(&env, &d, &contexts)?;
        env.custom_account().delegate_auth(&d);
        Ok(())
    }
}

#[cfg(test)]
mod test;
