// User-input-only economics (r11 integration): profit exists ONLY from the
// user's own entered price / cost / expected yield, with the inputs echoed
// beside the result. No catalog price, cost, or yield is ever substituted;
// missing or impossible input means unavailable, not a guessed figure.
// Bounds mirror the engine what-if contract (api_server user_* fields).

export interface UserEconomicsInputs {
  /** EGP per ton, as entered by the user. */
  priceEgpPerTon: number;
  /** EGP per feddan, as entered by the user. */
  costEgpPerFeddan: number;
  /** Expected yield, ton per feddan, as entered by the user. */
  expectedYieldTonPerFeddan: number;
}

export interface UserEconomicsResult {
  inputs: UserEconomicsInputs;
  revenueEgpPerFeddan: number;
  profitEgpPerFeddan: number;
  /** Profit over the whole field area; null when area is unknown. */
  profitTotalEgp: number | null;
  source: 'user_entered_only';
}

const inRange = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

/**
 * Parse raw form strings. All three are required; empty, non-numeric, or
 * out-of-bounds input returns null (unavailable), never a partial guess.
 * Price and yield must be positive for a meaningful figure; cost may be 0
 * only when the user explicitly entered 0.
 */
export function parseUserEconomicsInputs(
  priceRaw: string,
  costRaw: string,
  yieldRaw: string
): UserEconomicsInputs | null {
  const parse = (s: string): number | null => {
    const trimmed = s.trim().replace(/,/g, '');
    if (!trimmed) return null;
    const v = Number(trimmed);
    return Number.isFinite(v) ? v : null;
  };
  const price = parse(priceRaw);
  const cost = parse(costRaw);
  const yld = parse(yieldRaw);
  if (price === null || cost === null || yld === null) return null;
  if (!inRange(price, 0, 10_000_000) || price <= 0) return null;
  if (!inRange(cost, 0, 100_000_000)) return null;
  if (!inRange(yld, 0, 10_000) || yld <= 0) return null;
  return {
    priceEgpPerTon: price,
    costEgpPerFeddan: cost,
    expectedYieldTonPerFeddan: yld,
  };
}

export function computeUserEconomics(
  inputs: UserEconomicsInputs,
  areaFeddan: number | null
): UserEconomicsResult {
  const revenue = inputs.expectedYieldTonPerFeddan * inputs.priceEgpPerTon;
  const profit = revenue - inputs.costEgpPerFeddan;
  return {
    inputs,
    revenueEgpPerFeddan: revenue,
    profitEgpPerFeddan: profit,
    profitTotalEgp:
      areaFeddan !== null && Number.isFinite(areaFeddan) && areaFeddan > 0
        ? profit * areaFeddan
        : null,
    source: 'user_entered_only',
  };
}
