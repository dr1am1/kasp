import assert from "node:assert/strict";
import test from "node:test";

import {
  MoneyError,
  assertBudgetLimits,
  compareAmounts,
  compareDecimals,
  compareTtl,
  deriveExpiry,
  parseAtomicAmount,
  parseDecimal,
  summarizeRoutingCost,
  type Amount,
} from "../src/money.js";

const usdc = {
  chain: "eip155:2366",
  assetId: "usdc-e",
  decimals: 6,
  symbol: "USDC",
} as const;

function amount(atomicAmount: string, asset = usdc): Amount {
  return { atomicAmount, asset };
}

function moneyError(code: string): (error: unknown) => boolean {
  return (error: unknown) =>
    error instanceof MoneyError && error.code === code;
}

test("decimal parsing is exact and bounded", () => {
  assert.deepEqual(parseDecimal("0"), { coefficient: 0n, scale: 0 });
  assert.deepEqual(parseDecimal("0.20"), { coefficient: 20n, scale: 2 });
  assert.deepEqual(parseDecimal("1000000000000000000.000001"), {
    coefficient: 1000000000000000000000001n,
    scale: 6,
  });
  assert.throws(() => parseDecimal("01"), moneyError("DECIMAL_INVALID"));
  assert.throws(() => parseDecimal("-1"), moneyError("DECIMAL_INVALID"));
  assert.throws(() => parseDecimal("1e3"), moneyError("DECIMAL_INVALID"));
  assert.throws(
    () => parseDecimal(`0.${"1".repeat(37)}`),
    moneyError("DECIMAL_SCALE_INVALID"),
  );
  assert.throws(
    () => parseDecimal("1".repeat(81)),
    moneyError("DECIMAL_TOO_LONG"),
  );
});

test("atomic amounts use decimal metadata and reject unsafe values", () => {
  assert.deepEqual(parseAtomicAmount("125000", 6), {
    coefficient: 125000n,
    scale: 6,
  });
  assert.throws(() => parseAtomicAmount("1.5", 6), moneyError("ATOMIC_INVALID"));
  assert.throws(() => parseAtomicAmount("-1", 6), moneyError("ATOMIC_INVALID"));
  assert.throws(() => parseAtomicAmount("1", 37), moneyError("DECIMALS_INVALID"));
  assert.throws(
    () => parseAtomicAmount("1".repeat(81), 6),
    moneyError("ATOMIC_INVALID"),
  );
});

test("decimal limits compare only within one currency", () => {
  assert.equal(compareDecimals("0.20", "0.2", "USDC", "USDC"), 0);
  assert.equal(compareDecimals("0.2", "0.21", "USDC", "USDC"), -1);
  assert.equal(compareDecimals("1", "0.999", "USDC", "USDC"), 1);
  assert.throws(
    () => compareDecimals("1", "1", "USDC", "USDT"),
    moneyError("CURRENCY_MISMATCH"),
  );
});

test("asset amounts never compare across chain, asset, or decimals", () => {
  assert.equal(
    compareAmounts(amount("100000"), {
      atomicAmount: "100000",
      asset: { ...usdc, chain: "EIP155:2366" },
    }),
    0,
  );
  assert.equal(compareAmounts(amount("100000"), amount("125000")), -1);
  assert.equal(compareAmounts(amount("125000"), amount("125000")), 0);
  assert.throws(
    () =>
      compareAmounts(amount("100000"), {
        atomicAmount: "100000",
        asset: { ...usdc, decimals: 8 },
      }),
    moneyError("ASSET_MISMATCH"),
  );
  assert.throws(
    () =>
      compareAmounts(amount("100000"), {
        atomicAmount: "100000",
        asset: { ...usdc, chain: "eip155:2368" },
      }),
    moneyError("ASSET_MISMATCH"),
  );
});

test("budget limits enforce per-call <= total locally", () => {
  assert.doesNotThrow(() =>
    assertBudgetLimits({ currency: "USDC", perCallLimit: "0.2", totalLimit: "0.20" }),
  );
  assert.throws(
    () =>
      assertBudgetLimits({
        currency: "USDC",
        perCallLimit: "0.21",
        totalLimit: "0.2",
      }),
    moneyError("BUDGET_ORDER_INVALID"),
  );
});

test("routing costs never become implicit zero", () => {
  assert.deepEqual(summarizeRoutingCost(undefined), {
    status: "not_stated",
    mayBeNonZero: true,
  });
  assert.deepEqual(summarizeRoutingCost({ status: "explicit_zero" }), {
    status: "explicit_zero",
    mayBeNonZero: false,
  });
  assert.deepEqual(summarizeRoutingCost({ status: "unknown" }), {
    status: "unknown",
    mayBeNonZero: true,
  });
  const withAmount = summarizeRoutingCost({
    status: "amount",
    amount: amount("1000"),
  });
  assert.equal(withAmount.mayBeNonZero, true);
  assert.equal(withAmount.amount?.atomicAmount, "1000");
  assert.throws(
    () => summarizeRoutingCost({ status: "amount" }),
    moneyError("ROUTING_AMOUNT_MISSING"),
  );
  assert.throws(
    () => summarizeRoutingCost({ status: "unknown", amount: amount("1") }),
    moneyError("ROUTING_AMOUNT_UNEXPECTED"),
  );
});

test("TTL derivation uses an explicit anchor and rejects invalid durations", () => {
  assert.equal(
    deriveExpiry(1800, "2026-12-17T00:00:00Z"),
    "2026-12-17T00:30:00.000Z",
  );
  assert.equal(deriveExpiry(1800, undefined), undefined);
  assert.throws(() => deriveExpiry(0, "2026-12-17T00:00:00Z"), moneyError("TTL_INVALID"));
  assert.throws(
    () => deriveExpiry(1, "not-a-date"),
    moneyError("TIME_INVALID"),
  );
  assert.equal(compareTtl(1800, 3600), -1);
  assert.equal(compareTtl(1800, 1800), 0);
  assert.equal(compareTtl(3600, 1800), 1);
  assert.throws(() => compareTtl(0, 1), moneyError("TTL_INVALID"));
});
