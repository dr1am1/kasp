/**
 * Exact decimal amounts for KASP's local comparisons.
 *
 * Amounts are parsed into a bounded BigInt coefficient and a decimal scale.
 * Nothing here performs currency conversion or guesses an asset price.
 */

export interface ParsedDecimal {
  readonly coefficient: bigint;
  readonly scale: number;
}

export class MoneyError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "MoneyError";
    this.code = code;
  }
}

export const MAX_DECIMAL_LENGTH = 80;
export const MAX_DECIMAL_SCALE = 36;
export const MAX_ATOMIC_LENGTH = 80;
export const MAX_SAFE_ABSOLUTE = BigInt(10) ** BigInt(MAX_DECIMAL_LENGTH);

const DECIMAL_PATTERN = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/;
const ATOMIC_PATTERN = /^(0|[1-9][0-9]*)$/;
const ASSET_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CHAIN_PATTERN = /^[a-z0-9][a-z0-9-]{1,31}(?::[A-Za-z0-9._-]{1,64})?$/;
const CURRENCY_PATTERN = /^[A-Z][A-Z0-9]{1,11}$/;

function assertBounded(value: bigint, code: string): bigint {
  if (value >= MAX_SAFE_ABSOLUTE) {
    throw new MoneyError(code, "amount exceeds the bounded decimal range");
  }
  return value;
}

/** Parses a non-negative, non-exponent decimal string with at most 36 fractional digits. */
export function parseDecimal(value: string): ParsedDecimal {
  if (value.length > MAX_DECIMAL_LENGTH) {
    throw new MoneyError("DECIMAL_TOO_LONG", "decimal string is too long");
  }
  const match = DECIMAL_PATTERN.exec(value);
  if (match === null) {
    throw new MoneyError(
      "DECIMAL_INVALID",
      "decimal must be a non-negative, non-exponent string",
    );
  }
  const fractional = match[2] ?? "";
  if (fractional.length > MAX_DECIMAL_SCALE) {
    throw new MoneyError(
      "DECIMAL_SCALE_INVALID",
      `decimal scale exceeds ${MAX_DECIMAL_SCALE} digits`,
    );
  }
  const coefficient = assertBounded(
    BigInt((match[1] ?? "0") + fractional),
    "DECIMAL_RANGE_INVALID",
  );
  return Object.freeze({ coefficient, scale: fractional.length });
}

export function parseAtomicAmount(
  value: string,
  decimals: number,
): ParsedDecimal {
  if (!ATOMIC_PATTERN.test(value) || value.length > MAX_ATOMIC_LENGTH) {
    throw new MoneyError(
      "ATOMIC_INVALID",
      "atomic amount must be a bounded non-negative integer string",
    );
  }
  if (!Number.isSafeInteger(decimals) || decimals < 0 || decimals > MAX_DECIMAL_SCALE) {
    throw new MoneyError("DECIMALS_INVALID", "asset decimals are out of range");
  }
  return Object.freeze({
    coefficient: assertBounded(BigInt(value), "ATOMIC_RANGE_INVALID"),
    scale: decimals,
  });
}

export function isSameAsset(
  left: AssetIdentity,
  right: AssetIdentity,
): boolean {
  return (
    normalizeChain(left.chain) === normalizeChain(right.chain) &&
    left.assetId === right.assetId &&
    left.decimals === right.decimals
  );
}

export interface AssetIdentity {
  readonly chain: string;
  readonly assetId: string;
  readonly decimals: number;
}

export interface Amount {
  readonly atomicAmount: string;
  readonly asset: AssetIdentity & { readonly symbol?: string };
}

export function normalizeChain(value: string): string {
  const chain = value.trim().toLowerCase();
  if (!CHAIN_PATTERN.test(chain)) {
    throw new MoneyError("CHAIN_INVALID", "asset chain is not a bounded identifier");
  }
  return chain;
}

export function assertAsset(asset: AssetIdentity): void {
  normalizeChain(asset.chain);
  if (!ASSET_ID_PATTERN.test(asset.assetId)) {
    throw new MoneyError("ASSET_INVALID", "assetId is not a bounded identifier");
  }
  if (
    !Number.isSafeInteger(asset.decimals) ||
    asset.decimals < 0 ||
    asset.decimals > MAX_DECIMAL_SCALE
  ) {
    throw new MoneyError("DECIMALS_INVALID", "asset decimals are out of range");
  }
}

function align(left: ParsedDecimal, right: ParsedDecimal): [bigint, bigint] {
  const scale = Math.max(left.scale, right.scale);
  return [
    left.coefficient * BigInt(10) ** BigInt(scale - left.scale),
    right.coefficient * BigInt(10) ** BigInt(scale - right.scale),
  ];
}

/** Compares amounts only when they are the same chain, asset, and scale. */
export function compareAmounts(left: Amount, right: Amount): -1 | 0 | 1 {
  assertAsset(left.asset);
  assertAsset(right.asset);
  if (!isSameAsset(left.asset, right.asset)) {
    throw new MoneyError(
      "ASSET_MISMATCH",
      "amounts use a different chain, asset, or decimal scale",
    );
  }
  const leftValue = parseAtomicAmount(left.atomicAmount, left.asset.decimals);
  const rightValue = parseAtomicAmount(right.atomicAmount, right.asset.decimals);
  if (leftValue.coefficient < rightValue.coefficient) return -1;
  if (leftValue.coefficient > rightValue.coefficient) return 1;
  return 0;
}

/** Compares two decimal strings that use the same currency. */
export function compareDecimals(
  left: string,
  right: string,
  currencyLeft: string,
  currencyRight: string,
): -1 | 0 | 1 {
  if (currencyLeft !== currencyRight) {
    throw new MoneyError(
      "CURRENCY_MISMATCH",
      "decimal limits use different currencies",
    );
  }
  assertCurrency(currencyLeft);
  const [a, b] = align(parseDecimal(left), parseDecimal(right));
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export interface BudgetLimits {
  readonly currency: string;
  readonly perCallLimit: string;
  readonly totalLimit: string;
}

/** Checks the locally required per-call <= total relationship after exact parsing. */
export function assertBudgetLimits(strict: BudgetLimits): void {
  if (compareDecimals(strict.perCallLimit, strict.totalLimit, strict.currency, strict.currency) > 0) {
    throw new MoneyError(
      "BUDGET_ORDER_INVALID",
      "per-call limit must not exceed the total limit",
    );
  }
}

export function assertCurrency(value: string): void {
  if (!CURRENCY_PATTERN.test(value)) {
    throw new MoneyError("CURRENCY_INVALID", "currency code is not supported");
  }
}

export type RoutingCostStatus = "explicit_zero" | "amount" | "not_stated" | "unknown";

export interface RoutingCost {
  readonly status: RoutingCostStatus;
  readonly amount?: Amount;
}

export interface RoutingSummary {
  readonly status: RoutingCostStatus;
  /** Whether routing was not declared as zero and therefore remains an unknown cost. */
  readonly mayBeNonZero: boolean;
  readonly amount?: Amount;
}

/**
 * Normalizes a routing-cost input without treating a missing value as zero.
 * An amount is never merged into the service price here.
 */
export function summarizeRoutingCost(cost: RoutingCost | undefined): RoutingSummary {
  if (cost === undefined) {
    return Object.freeze({
      status: "not_stated" as const,
      mayBeNonZero: true,
    });
  }
  if (cost.status === "amount") {
    if (cost.amount === undefined) {
      throw new MoneyError("ROUTING_AMOUNT_MISSING", "routing amount is required");
    }
    assertAsset(cost.amount.asset);
    return Object.freeze({
      status: "amount" as const,
      mayBeNonZero: true,
      amount: cost.amount,
    });
  }
  if (cost.amount !== undefined) {
    throw new MoneyError(
      "ROUTING_AMOUNT_UNEXPECTED",
      "routing amount is only valid with the amount status",
    );
  }
  return Object.freeze({
    status: cost.status,
    mayBeNonZero: cost.status !== "explicit_zero",
  });
}

/** Adds TTL to an explicit approval anchor; no local clock is consulted. */
export function deriveExpiry(ttlSeconds: number, approvedAt: string | undefined): string | undefined {
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0 || ttlSeconds > 31536000) {
    throw new MoneyError("TTL_INVALID", "TTL must be a positive bounded number of seconds");
  }
  if (approvedAt === undefined) return undefined;
  const timestamp = Date.parse(approvedAt);
  if (!Number.isFinite(timestamp)) {
    throw new MoneyError("TIME_INVALID", "approval time is not a valid ISO timestamp");
  }
  const expiry = new Date(timestamp + ttlSeconds * 1000);
  if (!Number.isFinite(expiry.getTime())) {
    throw new MoneyError("TIME_OVERFLOW", "TTL makes the expiry unrepresentable");
  }
  return expiry.toISOString();
}

export function compareTtl(left: number, right: number): -1 | 0 | 1 {
  if (
    !Number.isSafeInteger(left) ||
    !Number.isSafeInteger(right) ||
    left <= 0 ||
    right <= 0
  ) {
    throw new MoneyError("TTL_INVALID", "TTL values must be positive integers");
  }
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
