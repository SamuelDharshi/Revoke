#![cfg(test)]
extern crate std;

use crate::{Error, Grant, RevokeAccount, RevokeAccountClient};
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    xdr::{
        Int128Parts, InvokeContractArgs, ScAddress, ScVal, SorobanAddressCredentials,
        SorobanAddressCredentialsWithDelegates, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials,
        SorobanDelegateSignature, StringM, VecM,
    },
    Address, Env, Map, Vec,
};

/// Stands in for a key that signs whatever it is asked to (an agent or owner
/// wallet). The policy under test lives in RevokeAccount, not here.
#[contract]
pub struct AlwaysSigns;

#[contractimpl]
impl CustomAccountInterface for AlwaysSigns {
    type Signature = ();
    type Error = Error;
    fn __check_auth(_e: Env, _p: Hash<32>, _s: (), _c: Vec<Context>) -> Result<(), Error> {
        Ok(())
    }
}

struct T {
    env: Env,
    acct: Address,
    owner: Address,
    guardian: Address,
    agent: Address,
    token: Address,
    shop: Address,
    other: Address,
}

const NOW: u64 = 1_800_000_000;
static NONCE: core::sync::atomic::AtomicI64 = core::sync::atomic::AtomicI64::new(1);

fn setup() -> T {
    let env = Env::default();
    env.ledger().with_mut(|l| l.timestamp = NOW);
    let owner = env.register(AlwaysSigns, ());
    let agent = env.register(AlwaysSigns, ());
    let guardian = Address::generate(&env);
    let acct = env.register(RevokeAccount, (owner.clone(), guardian.clone()));
    let issuer = Address::generate(&env);
    let token = env.register_stellar_asset_contract_v2(issuer).address();
    env.mock_all_auths();
    StellarAssetClient::new(&env, &token).mint(&acct, &1_000_000);
    let shop = Address::generate(&env);
    let other = Address::generate(&env);
    let t = T { env, acct, owner, guardian, agent, token, shop, other };
    let mut merchants = Map::new(&t.env);
    merchants.set(t.shop.clone(), 300);
    client(&t).grant(
        &t.agent,
        &Grant {
            token: t.token.clone(),
            daily_budget: 500,
            per_call_cap: 200,
            merchants,
            expires_at: NOW + 3600,
            max_calls: 0,
            window_secs: 0,
        },
    );
    // From here on, auth must be real (delegated), not mocked.
    t.env.set_auths(&[]);
    t
}

fn client(t: &T) -> RevokeAccountClient<'_> {
    RevokeAccountClient::new(&t.env, &t.acct)
}

/// Transfer from the Revoke account, authorized via Zipper delegation to `signer`.
fn pay(t: &T, signer: &Address, to: &Address, amount: i128) -> bool {
    pay_token(t, &t.token.clone(), signer, to, amount)
}

/// Same as `pay`, for any token contract.
fn pay_token(t: &T, token: &Address, signer: &Address, to: &Address, amount: i128) -> bool {
    let acct: ScAddress = t.acct.clone().try_into().unwrap();
    let to_sc: ScAddress = to.clone().try_into().unwrap();
    t.env.set_auths(&[SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressWithDelegates(
            SorobanAddressCredentialsWithDelegates {
                address_credentials: SorobanAddressCredentials {
                    address: acct.clone(),
                    nonce: NONCE.fetch_add(1, core::sync::atomic::Ordering::Relaxed),
                    signature_expiration_ledger: t.env.ledger().sequence() + 100,
                    signature: ScVal::Void,
                },
                delegates: std::vec![SorobanDelegateSignature {
                    address: signer.clone().try_into().unwrap(),
                    signature: ScVal::Void,
                    nested_delegates: VecM::default(),
                }]
                .try_into()
                .unwrap(),
            },
        ),
        root_invocation: SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: token.clone().try_into().unwrap(),
                function_name: StringM::try_from("transfer").unwrap().into(),
                args: std::vec![
                    ScVal::Address(acct),
                    ScVal::Address(to_sc),
                    ScVal::I128(Int128Parts { hi: (amount >> 64) as i64, lo: amount as u64 }),
                ]
                .try_into()
                .unwrap(),
            }),
            sub_invocations: VecM::default(),
        },
    }]);
    let ok = TokenClient::new(&t.env, token)
        .try_transfer(&t.acct, to, &amount)
        .is_ok();
    t.env.set_auths(&[]);
    ok
}

fn bal(t: &T, a: &Address) -> i128 {
    TokenClient::new(&t.env, &t.token).balance(a)
}

#[test]
fn agent_pays_allowed_merchant_within_limits() {
    let t = setup();
    assert!(pay(&t, &t.agent, &t.shop, 150));
    assert_eq!(bal(&t, &t.shop), 150);
    assert_eq!(client(&t).spent_today(&t.agent), 150);
    assert_eq!(client(&t).spent_today_at(&t.agent, &t.shop), 150);
}

#[test]
fn per_call_cap_enforced() {
    let t = setup();
    assert!(!pay(&t, &t.agent, &t.shop, 201));
    assert_eq!(bal(&t, &t.shop), 0);
}

#[test]
fn merchant_allowlist_enforced() {
    let t = setup();
    assert!(!pay(&t, &t.agent, &t.other, 10));
}

#[test]
fn merchant_daily_cap_enforced() {
    let t = setup();
    assert!(pay(&t, &t.agent, &t.shop, 200));
    assert!(!pay(&t, &t.agent, &t.shop, 101)); // 301 > 300
    assert!(pay(&t, &t.agent, &t.shop, 100));
    assert_eq!(bal(&t, &t.shop), 300);
}

#[test]
fn daily_budget_enforced_and_resets_next_day() {
    let t = setup();
    // Second merchant so the budget, not the merchant cap, is what binds.
    let mut m = Map::new(&t.env);
    m.set(t.shop.clone(), 500);
    m.set(t.other.clone(), 500);
    t.env.mock_all_auths();
    client(&t).grant(
        &t.agent,
        &Grant { token: t.token.clone(), daily_budget: 500, per_call_cap: 200, merchants: m, expires_at: NOW + 3 * 86_400, max_calls: 0, window_secs: 0 },
    );
    t.env.set_auths(&[]);
    assert!(pay(&t, &t.agent, &t.shop, 200));
    assert!(pay(&t, &t.agent, &t.other, 200));
    assert!(!pay(&t, &t.agent, &t.shop, 101));
    t.env.ledger().with_mut(|l| l.timestamp = NOW + 86_400);
    assert!(pay(&t, &t.agent, &t.shop, 200));
}

#[test]
fn revoke_is_instant() {
    let t = setup();
    assert!(pay(&t, &t.agent, &t.shop, 10));
    t.env.mock_all_auths();
    client(&t).revoke(&t.agent);
    t.env.set_auths(&[]);
    assert!(!pay(&t, &t.agent, &t.shop, 10));
    assert_eq!(client(&t).get_grant(&t.agent), None);
}

#[test]
fn grant_expires() {
    let t = setup();
    t.env.ledger().with_mut(|l| l.timestamp = NOW + 3600);
    assert!(!pay(&t, &t.agent, &t.shop, 10));
}

#[test]
fn guardian_freeze_blocks_agent_only_owner_unfreezes() {
    let t = setup();
    t.env.mock_all_auths();
    client(&t).freeze(&t.guardian);
    t.env.set_auths(&[]);
    assert!(!pay(&t, &t.agent, &t.shop, 10));
    // Owner can still move funds while frozen.
    assert!(pay(&t, &t.owner, &t.other, 10));
    t.env.mock_all_auths();
    assert!(client(&t).try_freeze(&t.other).is_err());
    client(&t).unfreeze();
    t.env.set_auths(&[]);
    assert!(pay(&t, &t.agent, &t.shop, 10));
}

#[test]
fn unknown_delegate_rejected() {
    let t = setup();
    let stranger = t.env.register(AlwaysSigns, ());
    assert!(!pay(&t, &stranger, &t.shop, 10));
}

#[test]
fn owner_bypasses_policy() {
    let t = setup();
    assert!(pay(&t, &t.owner, &t.other, 999));
    assert_eq!(bal(&t, &t.other), 999);
}

#[test]
fn bad_policy_rejected() {
    let t = setup();
    t.env.mock_all_auths();
    let r = client(&t).try_grant(
        &t.agent,
        &Grant { token: t.token.clone(), daily_budget: 100, per_call_cap: 200, merchants: Map::new(&t.env), expires_at: NOW + 10, max_calls: 0, window_secs: 0 },
    );
    assert_eq!(r, Err(Ok(Error::BadPolicy)));
}

#[test]
fn rate_limit_enforced_on_chain() {
    let t = setup();
    let mut m = Map::new(&t.env);
    m.set(t.shop.clone(), 500);
    t.env.mock_all_auths();
    client(&t).grant(
        &t.agent,
        &Grant { token: t.token.clone(), daily_budget: 500, per_call_cap: 200, merchants: m, expires_at: NOW + 3600, max_calls: 2, window_secs: 60 },
    );
    t.env.set_auths(&[]);
    assert!(pay(&t, &t.agent, &t.shop, 1));
    assert!(pay(&t, &t.agent, &t.shop, 1));
    assert!(!pay(&t, &t.agent, &t.shop, 1)); // 3rd payment in the same minute
    t.env.ledger().with_mut(|l| l.timestamp = NOW + 60);
    assert!(pay(&t, &t.agent, &t.shop, 1)); // next window
}

#[test]
fn rate_limit_needs_a_window() {
    let t = setup();
    t.env.mock_all_auths();
    let r = client(&t).try_grant(
        &t.agent,
        &Grant { token: t.token.clone(), daily_budget: 100, per_call_cap: 10, merchants: Map::new(&t.env), expires_at: NOW + 10, max_calls: 3, window_secs: 0 },
    );
    assert_eq!(r, Err(Ok(Error::BadPolicy)));
}

#[test]
fn stranger_cannot_freeze() {
    let t = setup();
    t.env.mock_all_auths();
    assert_eq!(client(&t).try_freeze(&t.other), Err(Ok(Error::NotAuthorized)));
    assert!(!client(&t).frozen());
}

#[test]
fn owner_can_be_rotated() {
    let t = setup();
    let new_owner = t.env.register(AlwaysSigns, ());
    t.env.mock_all_auths();
    client(&t).set_owner(&new_owner);
    t.env.set_auths(&[]);
    assert_eq!(client(&t).get_owner(), new_owner);
    // The old owner no longer moves funds; the new one does.
    assert!(!pay(&t, &t.owner, &t.other, 10));
    assert!(pay(&t, &new_owner, &t.other, 10));
}

fn grant_with(t: &T, max_calls: u32, window_secs: u64) {
    let mut m = Map::new(&t.env);
    m.set(t.shop.clone(), 500);
    t.env.mock_all_auths();
    client(t).grant(
        &t.agent,
        &Grant { token: t.token.clone(), daily_budget: 500, per_call_cap: 200, merchants: m, expires_at: NOW + 3 * 86_400, max_calls, window_secs },
    );
    t.env.set_auths(&[]);
}

#[test]
fn rate_limit_slides_no_burst_at_window_edge() {
    let t = setup();
    grant_with(&t, 2, 60);
    t.env.ledger().with_mut(|l| l.timestamp = NOW + 50);
    assert!(pay(&t, &t.agent, &t.shop, 1));
    t.env.ledger().with_mut(|l| l.timestamp = NOW + 59);
    assert!(pay(&t, &t.agent, &t.shop, 1));
    // A fixed window would reset at NOW+60; the sliding window still sees 2.
    t.env.ledger().with_mut(|l| l.timestamp = NOW + 61);
    assert!(!pay(&t, &t.agent, &t.shop, 1));
    // The first payment (at +50) leaves the window at +110.
    t.env.ledger().with_mut(|l| l.timestamp = NOW + 110);
    assert!(pay(&t, &t.agent, &t.shop, 1));
}

#[test]
fn rate_limit_has_an_upper_bound() {
    let t = setup();
    t.env.mock_all_auths();
    let r = client(&t).try_grant(
        &t.agent,
        &Grant { token: t.token.clone(), daily_budget: 100, per_call_cap: 10, merchants: Map::new(&t.env), expires_at: NOW + 10, max_calls: 51, window_secs: 60 },
    );
    assert_eq!(r, Err(Ok(Error::BadPolicy)));
}

#[test]
fn other_tokens_cannot_be_moved_by_the_agent() {
    let t = setup();
    let other = t.env.register_stellar_asset_contract_v2(Address::generate(&t.env)).address();
    t.env.mock_all_auths();
    StellarAssetClient::new(&t.env, &other).mint(&t.acct, &1_000);
    t.env.set_auths(&[]);
    assert!(!pay_token(&t, &other, &t.agent, &t.shop, 10));
    // The owner still can.
    assert!(pay_token(&t, &other, &t.owner, &t.shop, 10));
}

#[test]
fn merchant_cap_resets_next_day() {
    let t = setup();
    assert!(pay(&t, &t.agent, &t.shop, 200));
    assert!(pay(&t, &t.agent, &t.shop, 100)); // 300 = merchant cap
    assert!(!pay(&t, &t.agent, &t.shop, 1));
    t.env.ledger().with_mut(|l| l.timestamp = NOW + 86_400);
    // The grant from setup() expires after an hour, so grant again for the new day.
    grant_with(&t, 0, 0);
    assert!(pay(&t, &t.agent, &t.shop, 200));
}

#[test]
fn guardian_can_be_replaced() {
    let t = setup();
    let new_guardian = Address::generate(&t.env);
    t.env.mock_all_auths();
    client(&t).set_guardian(&new_guardian);
    assert_eq!(client(&t).get_guardian(), new_guardian);
    assert_eq!(client(&t).try_freeze(&t.guardian), Err(Ok(Error::NotAuthorized)));
    client(&t).freeze(&new_guardian);
    assert!(client(&t).frozen());
}

#[test]
fn the_guardian_alone_cannot_unfreeze_or_grant() {
    let t = setup();
    t.env.mock_all_auths();
    client(&t).freeze(&t.guardian);
    // Only the guardian signs: the owner's signature is missing.
    t.env.mock_auths(&[MockAuth {
        address: &t.guardian,
        invoke: &MockAuthInvoke { contract: &t.acct, fn_name: "unfreeze", args: ().into_val(&t.env), sub_invokes: &[] },
    }]);
    assert!(client(&t).try_unfreeze().is_err());
    assert!(client(&t).frozen());
    let g = client(&t).get_grant(&t.agent).unwrap();
    let bigger = Grant { daily_budget: 400_000, ..g };
    t.env.mock_auths(&[MockAuth {
        address: &t.guardian,
        invoke: &MockAuthInvoke { contract: &t.acct, fn_name: "grant", args: (t.agent.clone(), bigger.clone()).into_val(&t.env), sub_invokes: &[] },
    }]);
    assert!(client(&t).try_grant(&t.agent, &bigger).is_err());
    assert_eq!(client(&t).get_grant(&t.agent).unwrap().daily_budget, 500);
}

/// A second agent on the same account, with its own allowance at the shop.
fn second_agent(t: &T, daily_budget: i128, max_calls: u32) -> Address {
    let agent2 = t.env.register(AlwaysSigns, ());
    let mut m = Map::new(&t.env);
    m.set(t.shop.clone(), 1_000);
    t.env.mock_all_auths();
    client(t).grant(
        &agent2,
        &Grant { token: t.token.clone(), daily_budget, per_call_cap: daily_budget.min(200), merchants: m, expires_at: NOW + 3600, max_calls, window_secs: if max_calls > 0 { 60 } else { 0 } },
    );
    t.env.set_auths(&[]);
    agent2
}

#[test]
fn each_agent_has_its_own_budget() {
    let t = setup(); // the first agent: 500 a day, 300 of it at the shop
    let agent2 = second_agent(&t, 100, 0);
    assert!(pay(&t, &t.agent, &t.shop, 200));
    assert!(pay(&t, &t.agent, &t.shop, 100));
    // The first agent's 300 does not use up the second agent's budget,
    // and the second cannot borrow from the first's unused 200.
    assert!(pay(&t, &agent2, &t.shop, 100));
    assert!(!pay(&t, &agent2, &t.shop, 1));
    assert_eq!(client(&t).spent_today(&t.agent), 300);
    assert_eq!(client(&t).spent_today(&agent2), 100);
    assert_eq!(client(&t).spent_today_at(&t.agent, &t.shop), 300);
    assert_eq!(client(&t).spent_today_at(&agent2, &t.shop), 100);
    assert_eq!(bal(&t, &t.shop), 400);
}

#[test]
fn each_agent_has_its_own_rate_limit() {
    let t = setup();
    grant_with(&t, 2, 60); // the first agent: 2 payments a minute
    let agent2 = second_agent(&t, 500, 1); // the second: 1 a minute
    assert!(pay(&t, &t.agent, &t.shop, 1));
    assert!(pay(&t, &t.agent, &t.shop, 1));
    assert!(!pay(&t, &t.agent, &t.shop, 1));
    // The first agent's two payments do not count against the second.
    assert!(pay(&t, &agent2, &t.shop, 1));
    assert!(!pay(&t, &agent2, &t.shop, 1));
}

/// Take out with a wallet that signs only for its own address (Varial): the
/// owner gives a fresh key a one-time allowance that may pay only the owner.
/// The key moves the money to the owner once, and nowhere else.
#[test]
fn one_time_allowance_to_the_owner_takes_money_out_once() {
    let t = setup();
    let once = t.env.register(AlwaysSigns, ());
    let mut m = Map::new(&t.env);
    m.set(t.owner.clone(), 250);
    t.env.mock_all_auths();
    client(&t).grant(
        &once,
        &Grant { token: t.token.clone(), daily_budget: 250, per_call_cap: 250, merchants: m, expires_at: NOW + 86_400, max_calls: 1, window_secs: 60 },
    );
    t.env.set_auths(&[]);
    assert!(!pay(&t, &once, &t.shop, 250)); // only to the owner
    assert!(!pay(&t, &once, &t.owner, 251)); // no more than the allowance
    assert!(pay(&t, &once, &t.owner, 250));
    assert_eq!(bal(&t, &t.owner), 250);
    assert!(!pay(&t, &once, &t.owner, 1)); // once
    t.env.ledger().with_mut(|l| l.timestamp = NOW + 61);
    assert!(!pay(&t, &once, &t.owner, 1)); // a minute later too: its budget is spent
    t.env.mock_all_auths();
    client(&t).revoke(&once);
    t.env.set_auths(&[]);
    assert!(client(&t).get_grant(&once).is_none());
    assert_eq!(bal(&t, &t.acct), 1_000_000 - 250);
}

#[test]
fn revoking_one_agent_leaves_the_others_paying() {
    let t = setup();
    let agent2 = second_agent(&t, 100, 0);
    t.env.mock_all_auths();
    client(&t).revoke(&t.agent);
    t.env.set_auths(&[]);
    assert!(!pay(&t, &t.agent, &t.shop, 10));
    assert!(pay(&t, &agent2, &t.shop, 10));
    assert!(client(&t).get_grant(&agent2).is_some());
}

#[test]
fn freeze_stops_every_agent_at_once() {
    let t = setup();
    let agent2 = second_agent(&t, 100, 0);
    t.env.mock_all_auths();
    client(&t).freeze(&t.guardian);
    t.env.set_auths(&[]);
    assert!(!pay(&t, &t.agent, &t.shop, 10));
    assert!(!pay(&t, &agent2, &t.shop, 10));
    t.env.mock_all_auths();
    client(&t).unfreeze();
    t.env.set_auths(&[]);
    // Unfreezing gives both agents their allowances back, unchanged.
    assert!(pay(&t, &t.agent, &t.shop, 10));
    assert!(pay(&t, &agent2, &t.shop, 10));
}

// ---------------- escrow payments ----------------

use crate::EscrowCfg;
use revoke_escrow::{RevokeEscrow, RevokeEscrowClient, Status};
use soroban_sdk::{
    testutils::{MockAuth, MockAuthInvoke},
    BytesN, IntoVal,
};

const WINDOW: u64 = 600;

/// Register the escrow contract and point the account at it. Returns (escrow, judge).
fn with_escrow(t: &T) -> (Address, Address) {
    let escrow = t.env.register(RevokeEscrow, ());
    let judge = Address::generate(&t.env);
    t.env.mock_all_auths();
    client(t).set_escrow(&EscrowCfg { contract: escrow.clone(), judge: judge.clone(), window_secs: WINDOW });
    t.env.set_auths(&[]);
    (escrow, judge)
}

/// The agent pays into escrow with only its own signature on `pay_escrow`.
/// The account's transfer into the escrow is not mocked: the contract must
/// authorize it itself.
fn escrow_pay(t: &T, signer: &Address, to: &Address, amount: i128, n: u8) -> Option<u64> {
    let memo = BytesN::from_array(&t.env, &[n; 32]);
    t.env.mock_auths(&[MockAuth {
        address: signer,
        invoke: &MockAuthInvoke {
            contract: &t.acct,
            fn_name: "pay_escrow",
            args: (t.agent.clone(), to.clone(), amount, memo.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    let r = client(t).try_pay_escrow(&t.agent, to, &amount, &memo);
    t.env.set_auths(&[]);
    r.ok().and_then(|x| x.ok())
}

fn escrow_client<'a>(t: &'a T, escrow: &'a Address) -> RevokeEscrowClient<'a> {
    RevokeEscrowClient::new(&t.env, escrow)
}

#[test]
fn escrow_payment_locks_funds_and_counts_against_policy() {
    let t = setup();
    let (escrow, judge) = with_escrow(&t);
    let id = escrow_pay(&t, &t.agent, &t.shop, 150, 1).expect("escrow payment");
    assert_eq!(bal(&t, &t.acct), 1_000_000 - 150);
    assert_eq!(bal(&t, &escrow), 150);
    assert_eq!(bal(&t, &t.shop), 0);
    assert_eq!(client(&t).spent_today(&t.agent), 150);
    assert_eq!(client(&t).spent_today_at(&t.agent, &t.shop), 150);
    let d = escrow_client(&t, &escrow).get_deal(&id).unwrap();
    assert_eq!((d.payer, d.agent, d.merchant, d.judge), (t.acct.clone(), t.agent.clone(), t.shop.clone(), judge));
    assert_eq!(d.release_at, NOW + WINDOW);
    assert_eq!(d.status, Status::Held);
}

#[test]
fn escrow_payment_obeys_every_rule() {
    let t = setup();
    let (escrow, _) = with_escrow(&t);
    assert_eq!(escrow_pay(&t, &t.agent, &t.shop, 201, 1), None); // per-call cap
    assert_eq!(escrow_pay(&t, &t.agent, &t.other, 10, 2), None); // not allow-listed
    assert!(escrow_pay(&t, &t.agent, &t.shop, 200, 3).is_some());
    assert_eq!(escrow_pay(&t, &t.agent, &t.shop, 101, 4), None); // merchant cap 300
    assert_eq!(escrow_pay(&t, &t.agent, &t.shop, 50, 3), None); // same request reference twice
    t.env.mock_all_auths();
    client(&t).freeze(&t.guardian);
    t.env.set_auths(&[]);
    assert_eq!(escrow_pay(&t, &t.agent, &t.shop, 10, 5), None); // frozen
    t.env.mock_all_auths();
    client(&t).unfreeze();
    client(&t).revoke(&t.agent);
    t.env.set_auths(&[]);
    assert_eq!(escrow_pay(&t, &t.agent, &t.shop, 10, 6), None); // revoked
    // Only the one successful payment moved money, and only it was counted.
    assert_eq!(bal(&t, &escrow), 200);
    assert_eq!(client(&t).spent_today(&t.agent), 200);
}

#[test]
fn escrow_payment_respects_expiry_and_budget() {
    let t = setup();
    let (escrow, _) = with_escrow(&t);
    let mut m = Map::new(&t.env);
    m.set(t.shop.clone(), 500);
    m.set(t.other.clone(), 500);
    t.env.mock_all_auths();
    client(&t).grant(
        &t.agent,
        &Grant { token: t.token.clone(), daily_budget: 300, per_call_cap: 200, merchants: m, expires_at: NOW + 3600, max_calls: 0, window_secs: 0 },
    );
    t.env.set_auths(&[]);
    // A direct payment and an escrow payment share one daily budget.
    assert!(pay(&t, &t.agent, &t.shop, 200));
    assert_eq!(escrow_pay(&t, &t.agent, &t.other, 101, 1), None);
    assert!(escrow_pay(&t, &t.agent, &t.other, 100, 2).is_some());
    t.env.ledger().with_mut(|l| l.timestamp = NOW + 3600);
    assert_eq!(escrow_pay(&t, &t.agent, &t.other, 10, 3), None); // expired
    assert_eq!(bal(&t, &escrow), 100);
}

#[test]
fn escrow_payment_needs_the_agents_signature() {
    let t = setup();
    let (escrow, _) = with_escrow(&t);
    let memo = BytesN::from_array(&t.env, &[1; 32]);
    assert!(client(&t).try_pay_escrow(&t.agent, &t.shop, &10, &memo).is_err());
    // Someone else's signature does not count as the agent's.
    assert_eq!(escrow_pay(&t, &t.owner, &t.shop, 10, 2), None);
    assert_eq!(bal(&t, &escrow), 0);
}

#[test]
fn escrow_payment_without_escrow_configured() {
    let t = setup();
    let memo = BytesN::from_array(&t.env, &[1; 32]);
    t.env.mock_all_auths();
    assert_eq!(client(&t).try_pay_escrow(&t.agent, &t.shop, &10, &memo), Err(Ok(Error::NoEscrow)));
}

#[test]
fn rate_limit_counts_escrow_payments() {
    let t = setup();
    with_escrow(&t);
    grant_with(&t, 2, 60);
    assert!(pay(&t, &t.agent, &t.shop, 10));
    assert!(escrow_pay(&t, &t.agent, &t.shop, 10, 1).is_some());
    assert_eq!(escrow_pay(&t, &t.agent, &t.shop, 10, 2), None);
    assert!(!pay(&t, &t.agent, &t.shop, 10));
}

#[test]
fn owner_disputes_and_judge_refunds_to_the_account() {
    let t = setup();
    let (escrow, judge) = with_escrow(&t);
    let id = escrow_pay(&t, &t.agent, &t.shop, 150, 1).unwrap();
    t.env.mock_all_auths();
    client(&t).escrow_dispute(&id);
    assert_eq!(escrow_client(&t, &escrow).get_deal(&id).unwrap().status, Status::Disputed);
    t.env.set_auths(&[]);
    t.env.mock_auths(&[MockAuth {
        address: &judge,
        invoke: &MockAuthInvoke { contract: &escrow, fn_name: "resolve", args: (id, true).into_val(&t.env), sub_invokes: &[] },
    }]);
    escrow_client(&t, &escrow).resolve(&id, &true);
    assert_eq!(bal(&t, &t.acct), 1_000_000);
    assert_eq!(bal(&t, &t.shop), 0);
    // A refund returns the money, not today's budget.
    assert_eq!(client(&t).spent_today(&t.agent), 150);
}

#[test]
fn owner_can_settle_deals_of_a_revoked_agent() {
    let t = setup();
    let (escrow, _) = with_escrow(&t);
    let id = escrow_pay(&t, &t.agent, &t.shop, 150, 1).unwrap();
    t.env.mock_all_auths();
    client(&t).revoke(&t.agent);
    client(&t).escrow_accept(&id);
    assert_eq!(bal(&t, &t.shop), 150);
    assert_eq!(escrow_client(&t, &escrow).get_deal(&id).unwrap().status, Status::Released);
}

#[test]
fn owner_cannot_take_locked_money() {
    let t = setup();
    let (escrow, _) = with_escrow(&t);
    escrow_pay(&t, &t.agent, &t.shop, 150, 1).unwrap();
    // The owner may move anything left in the account, but the locked 150 is
    // no longer in it.
    assert!(!pay(&t, &t.owner, &t.owner, 1_000_000));
    assert!(pay(&t, &t.owner, &t.owner, 1_000_000 - 150));
    assert_eq!(bal(&t, &escrow), 150);
}

#[test]
fn escrow_settings_are_owner_only_and_checked() {
    let t = setup();
    let escrow = t.env.register(RevokeEscrow, ());
    let judge = Address::generate(&t.env);
    let cfg = |judge: &Address, window_secs: u64| EscrowCfg { contract: escrow.clone(), judge: judge.clone(), window_secs };
    assert!(client(&t).try_set_escrow(&cfg(&judge, WINDOW)).is_err()); // no owner signature
    t.env.mock_all_auths();
    assert_eq!(client(&t).try_set_escrow(&cfg(&judge, 10)), Err(Ok(Error::BadPolicy)));
    assert_eq!(client(&t).try_set_escrow(&cfg(&judge, 8 * 86_400)), Err(Ok(Error::BadPolicy)));
    assert_eq!(client(&t).try_set_escrow(&cfg(&t.owner, WINDOW)), Err(Ok(Error::BadPolicy)));
    client(&t).set_escrow(&cfg(&judge, WINDOW));
    assert_eq!(client(&t).get_escrow(), Some(cfg(&judge, WINDOW)));
    t.env.set_auths(&[]);
    // The agent's delegated signature cannot call it either.
    assert!(client(&t).try_escrow_dispute(&1).is_err());
}
