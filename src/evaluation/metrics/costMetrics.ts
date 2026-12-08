export const PRICING_ASSUMPTIONS_UPDATED_AT = '2026-12-03T00:00:00.000Z';

// Known per-1M-token USD assumptions (explicitly timestamped; unknown models return null)
const MODEL_PRICING_PER_1M: Record<string, { input: number; output: number }> = {
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'gpt-4o': { input: 2.5, output: 10.0 },
  'evidence-only': { input: 0, output: 0 },
};

export interface CostMetricsResult {
  total_tokens_in: number;
  total_tokens_out: number;
  estimated_cost_usd: number | null;
  pricing_assumptions_timestamp: string;
  unknown_pricing_models: string[];
}

export function computeCostMetrics(
  records: Array<{ model: string; tokens_in: number; tokens_out: number }>,
): CostMetricsResult {
  let totalIn = 0;
  let totalOut = 0;
  let totalCost = 0;
  const unknownModels = new Set<string>();

  for (const r of records) {
    totalIn += r.tokens_in;
    totalOut += r.tokens_out;
    const pricing = MODEL_PRICING_PER_1M[r.model];
    if (!pricing) {
      unknownModels.add(r.model);
    } else {
      totalCost +=
        (r.tokens_in / 1_000_000) * pricing.input +
        (r.tokens_out / 1_000_000) * pricing.output;
    }
  }

  return {
    total_tokens_in: totalIn,
    total_tokens_out: totalOut,
    estimated_cost_usd:
      unknownModels.size > 0 && records.length === unknownModels.size
        ? null
        : Number(totalCost.toFixed(6)),
    pricing_assumptions_timestamp: PRICING_ASSUMPTIONS_UPDATED_AT,
    unknown_pricing_models: Array.from(unknownModels),
  };
}
