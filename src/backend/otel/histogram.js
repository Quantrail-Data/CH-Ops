// SPDX-License-Identifier: Apache-2.0
// histogram.js - percentiles from histogram buckets.
//
// A histogram metric stores counts in buckets, not the measured values. A
// percentile is found by linear interpolation inside the bucket that holds it,
// like histogram_quantile() in Prometheus.
//
// "bounds" are the upper bounds of the buckets, from low to high. "counts" has
// one more item than "bounds": the last bucket has no upper bound.
//
// The same rule exists twice: percentileFromBuckets() in JavaScript, and
// percentileSql() in ClickHouse SQL, so that the SQL that CHOps shows and
// saves to a dashboard gives the same numbers as the page. A test runs both on
// the same buckets.

export const PERCENTILES = { p50: 0.5, p90: 0.9, p95: 0.95, p99: 0.99 };

// Gives { value, above } or null when there are no counts. "above" is true
// when the percentile is in the last bucket. The value is then the last bound,
// and the page shows "above <value>".
export function percentileFromBuckets(bounds, counts, quantile) {
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (!(total > 0) || !bounds.length) return null;
  const rank = quantile * total;
  let before = 0;
  for (let index = 0; index < counts.length; index++) {
    const after = before + counts[index];
    if (after >= rank && counts[index] > 0) {
      if (index >= bounds.length) return { value: bounds.at(-1), above: true };
      const upper = bounds[index];
      const lower = index === 0 ? Math.min(0, upper) : bounds[index - 1];
      return { value: lower + ((upper - lower) * (rank - before)) / counts[index], above: false };
    }
    before = after;
  }
  return { value: bounds.at(-1), above: true };
}

// Prometheus histograms keep a count for each bound, with all the smaller
// values in it ("le" buckets), and a last bucket "+Inf". This turns those
// counts into counts per bucket, as percentileFromBuckets() wants them.
export function countsFromCumulative(cumulative) {
  return cumulative.map((count, index) => Math.max(0, index === 0 ? count : count - cumulative[index - 1]));
}

// The same rule in SQL. "bounds" and "counts" are SQL expressions of type
// Array(Float64). Gives { value, above }: two SQL expressions for the same
// SELECT. They share the aliases h_cumulative and h_index, so a query can have
// only one percentile.
export function percentileSql(bounds, counts, quantile) {
  const rank = `(arraySum(${counts}) * ${Number(quantile)})`;
  // The first bucket where the running count reaches the rank. 0 when there are no counts.
  const index = `(arrayFirstIndex(count -> count >= ${rank}, (arrayCumSum(${counts}) AS h_cumulative)) AS h_index)`;
  const lower = `if(h_index = 1, least(0, ${bounds}[1]), ${bounds}[h_index - 1])`;
  const before = `if(h_index = 1, 0, h_cumulative[h_index - 1])`;
  const inside = `${lower} + (${bounds}[h_index] - ${lower}) * (${rank} - ${before}) / ${counts}[h_index]`;
  return {
    value: `if(arraySum(${counts}) > 0 AND length(${bounds}) > 0, if(${index} > length(${bounds}), ${bounds}[length(${bounds})], ${inside}), NULL)`,
    above: `(length(${bounds}) > 0 AND h_index > length(${bounds}))`,
  };
}
