#![cfg(test)]
extern crate std;

use crate::{Error, RevokeEscrow, RevokeEscrowClient, Status, MAX_WINDOW_SECS, MIN_WINDOW_SECS};
use soroban_sdk::{
    testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, Env, IntoVal,
};

const NOW: u64 = 1_800_000_000;
const WINDOW: u64 = 600;

struct T {
    env: Env,
    escrow: Address,
    payer: Address,
    agent: Address,
    merchant: Address,
    judge: Address,
    token: Address,
}

fn setup() -> T {
    let env = Env::default();
    env.ledger().with_mut(|l| l.timestamp = NOW);
    let escrow = env.register(RevokeEscrow, ());
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let payer = Address::generate(&env);
    env.mock_all_auths();
    StellarAssetClient::new(&env, &token).mint(&payer, &1_000);
    T {
        escrow,
        payer,
        agent: Address::generate(&env),
        merchant: Address::generate(&env),
        judge: Address::generate(&env),
        token,
        env,
    }
}

fn c(t: &T) -> RevokeEscrowClient<'_> {
    RevokeEscrowClient::new(&t.env, &t.escrow)
}
fn memo(t: &T, n: u8) -> BytesN<32> {
    BytesN::from_array(&t.env, &[n; 32])
}
fn bal(t: &T, who: &Address) -> i128 {
    TokenClient::new(&t.env, &t.token).balance(who)
}
fn open(t: &T, amount: i128, n: u8) -> u64 {
    c(t).open(&t.payer, &t.agent, &t.merchant, &t.token, &amount, &t.judge, &WINDOW, &memo(t, n))
}
fn later(t: &T, secs: u64) {
    t.env.ledger().with_mut(|l| l.timestamp = NOW + secs);
}

#[test]
fn open_locks_the_money() {
    let t = setup();
    let id = open(&t, 100, 1);
    assert_eq!(id, 1);
    assert_eq!(bal(&t, &t.payer), 900);
    assert_eq!(bal(&t, &t.escrow), 100);
    let d = c(&t).get_deal(&id).unwrap();
    assert_eq!(d.status, Status::Held);
    assert_eq!(d.release_at, NOW + WINDOW);
    assert_eq!(c(&t).deal_for(&t.merchant, &memo(&t, 1)), Some(1));
    assert_eq!(open(&t, 50, 2), 2);
}

#[test]
fn open_needs_the_payers_signature() {
    let t = setup();
    t.env.set_auths(&[]);
    assert!(c(&t)
        .try_open(&t.payer, &t.agent, &t.merchant, &t.token, &100, &t.judge, &WINDOW, &memo(&t, 1))
        .is_err());
}

#[test]
fn open_rejects_bad_input() {
    let t = setup();
    let o = |amount: i128, judge: &Address, window: u64, n: u8| {
        c(&t).try_open(&t.payer, &t.agent, &t.merchant, &t.token, &amount, judge, &window, &memo(&t, n))
    };
    assert_eq!(o(0, &t.judge, WINDOW, 1), Err(Ok(Error::BadAmount)));
    assert_eq!(o(-5, &t.judge, WINDOW, 1), Err(Ok(Error::BadAmount)));
    assert_eq!(o(10, &t.judge, MIN_WINDOW_SECS - 1, 1), Err(Ok(Error::BadWindow)));
    assert_eq!(o(10, &t.judge, MAX_WINDOW_SECS + 1, 1), Err(Ok(Error::BadWindow)));
    assert_eq!(o(10, &t.merchant, WINDOW, 1), Err(Ok(Error::JudgeIsAParty)));
    assert_eq!(o(10, &t.payer, WINDOW, 1), Err(Ok(Error::JudgeIsAParty)));
    assert_eq!(o(10, &t.agent, WINDOW, 1), Err(Ok(Error::JudgeIsAParty)));
    // One deal per merchant request reference.
    open(&t, 10, 7);
    assert_eq!(o(10, &t.judge, WINDOW, 7), Err(Ok(Error::MemoUsed)));
    // More than the payer has: the token refuses and nothing is stored.
    assert!(o(5_000, &t.judge, WINDOW, 8).is_err());
    assert_eq!(c(&t).deal_for(&t.merchant, &memo(&t, 8)), None);
}

#[test]
fn accept_pays_the_merchant_once() {
    let t = setup();
    let id = open(&t, 100, 1);
    c(&t).accept(&id, &t.agent);
    assert_eq!(bal(&t, &t.merchant), 100);
    assert_eq!(bal(&t, &t.escrow), 0);
    assert_eq!(c(&t).get_deal(&id).unwrap().status, Status::Released);
    assert_eq!(c(&t).try_accept(&id, &t.agent), Err(Ok(Error::NotOpen)));
    assert_eq!(c(&t).try_dispute(&id, &t.agent), Err(Ok(Error::NotOpen)));
    later(&t, WINDOW);
    assert_eq!(c(&t).try_claim(&id), Err(Ok(Error::NotOpen)));
    assert_eq!(c(&t).try_refund(&id), Err(Ok(Error::NotOpen)));
    assert_eq!(c(&t).try_resolve(&id, &true), Err(Ok(Error::NotDisputed)));
    assert_eq!(bal(&t, &t.merchant), 100);
}

#[test]
fn the_payer_can_accept_or_dispute_too() {
    let t = setup();
    let a = open(&t, 100, 1);
    let b = open(&t, 100, 2);
    c(&t).accept(&a, &t.payer);
    c(&t).dispute(&b, &t.payer);
    assert_eq!(c(&t).get_deal(&a).unwrap().status, Status::Released);
    assert_eq!(c(&t).get_deal(&b).unwrap().status, Status::Disputed);
}

#[test]
fn only_the_agent_or_payer_can_accept_or_dispute() {
    let t = setup();
    let id = open(&t, 100, 1);
    for who in [t.merchant.clone(), t.judge.clone(), Address::generate(&t.env)] {
        assert_eq!(c(&t).try_accept(&id, &who), Err(Ok(Error::NotAParty)));
        assert_eq!(c(&t).try_dispute(&id, &who), Err(Ok(Error::NotAParty)));
    }
}

#[test]
fn accept_needs_a_real_signature() {
    let t = setup();
    let id = open(&t, 100, 1);
    t.env.set_auths(&[]);
    assert!(c(&t).try_accept(&id, &t.agent).is_err());
    assert!(c(&t).try_dispute(&id, &t.agent).is_err());
    // The agent's own signature for this exact call works.
    t.env.mock_auths(&[MockAuth {
        address: &t.agent,
        invoke: &MockAuthInvoke {
            contract: &t.escrow,
            fn_name: "accept",
            args: (id, t.agent.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    c(&t).accept(&id, &t.agent);
    assert_eq!(bal(&t, &t.merchant), 100);
}

#[test]
fn claim_only_after_the_window() {
    let t = setup();
    let id = open(&t, 100, 1);
    t.env.set_auths(&[]); // claim needs no signature
    later(&t, WINDOW - 1);
    assert_eq!(c(&t).try_claim(&id), Err(Ok(Error::TooEarly)));
    later(&t, WINDOW);
    c(&t).claim(&id);
    assert_eq!(bal(&t, &t.merchant), 100);
    assert_eq!(c(&t).try_claim(&id), Err(Ok(Error::NotOpen)));
}

#[test]
fn dispute_only_before_the_window_ends() {
    let t = setup();
    let id = open(&t, 100, 1);
    later(&t, WINDOW);
    assert_eq!(c(&t).try_dispute(&id, &t.agent), Err(Ok(Error::TooLate)));
}

#[test]
fn a_disputed_deal_cannot_be_claimed() {
    let t = setup();
    let id = open(&t, 100, 1);
    c(&t).dispute(&id, &t.agent);
    later(&t, WINDOW * 10);
    assert_eq!(c(&t).try_claim(&id), Err(Ok(Error::NotOpen)));
    assert_eq!(bal(&t, &t.escrow), 100);
}

#[test]
fn judge_refunds_or_pays_once() {
    let t = setup();
    let a = open(&t, 100, 1);
    let b = open(&t, 40, 2);
    c(&t).dispute(&a, &t.agent);
    c(&t).dispute(&b, &t.agent);
    c(&t).resolve(&a, &true);
    c(&t).resolve(&b, &false);
    assert_eq!(bal(&t, &t.payer), 960); // 1000 - 100 - 40 + 100 refunded
    assert_eq!(bal(&t, &t.merchant), 40);
    assert_eq!(c(&t).get_deal(&a).unwrap().status, Status::Refunded);
    assert_eq!(c(&t).get_deal(&b).unwrap().status, Status::Released);
    assert_eq!(c(&t).try_resolve(&a, &false), Err(Ok(Error::NotDisputed)));
    assert_eq!(c(&t).try_accept(&a, &t.agent), Err(Ok(Error::NotOpen)));
}

#[test]
fn resolve_needs_a_dispute_and_the_deals_judge() {
    let t = setup();
    let id = open(&t, 100, 1);
    assert_eq!(c(&t).try_resolve(&id, &true), Err(Ok(Error::NotDisputed)));
    c(&t).dispute(&id, &t.agent);
    // Only the judge recorded on this deal may sign.
    let stranger = Address::generate(&t.env);
    t.env.mock_auths(&[MockAuth {
        address: &stranger,
        invoke: &MockAuthInvoke {
            contract: &t.escrow,
            fn_name: "resolve",
            args: (id, true).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    assert!(c(&t).try_resolve(&id, &true).is_err());
    t.env.mock_auths(&[MockAuth {
        address: &t.judge,
        invoke: &MockAuthInvoke {
            contract: &t.escrow,
            fn_name: "resolve",
            args: (id, true).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    c(&t).resolve(&id, &true);
    assert_eq!(bal(&t, &t.payer), 1_000);
}

#[test]
fn the_agent_can_withdraw_a_dispute() {
    let t = setup();
    let id = open(&t, 100, 1);
    c(&t).dispute(&id, &t.agent);
    c(&t).accept(&id, &t.agent);
    assert_eq!(bal(&t, &t.merchant), 100);
}

#[test]
fn merchant_can_refund_held_or_disputed() {
    let t = setup();
    let a = open(&t, 100, 1);
    let b = open(&t, 100, 2);
    c(&t).dispute(&b, &t.agent);
    c(&t).refund(&a);
    c(&t).refund(&b);
    assert_eq!(bal(&t, &t.payer), 1_000);
    assert_eq!(c(&t).try_refund(&a), Err(Ok(Error::NotOpen)));
    // Only the merchant may refund.
    let d = open(&t, 10, 3);
    t.env.set_auths(&[]);
    assert!(c(&t).try_refund(&d).is_err());
}

#[test]
fn unknown_deal() {
    let t = setup();
    assert_eq!(c(&t).try_accept(&9, &t.agent), Err(Ok(Error::NotFound)));
    assert_eq!(c(&t).try_claim(&9), Err(Ok(Error::NotFound)));
    assert_eq!(c(&t).get_deal(&9), None);
}
