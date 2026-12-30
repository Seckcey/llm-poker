import { BIG_BLIND } from './dealer.mjs';

const T95 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
  2.201, 2.179, 2.160, 2.145, 2.131, 2.120, 2.110, 2.101, 2.093, 2.086,
  2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042,
];

export function summarize(matches, totals) {
  const scale = 100 / BIG_BLIND;
  const pairs = [];
  for (let index = 0; index + 1 < matches.length; index += 2) {
    const [first, second] = matches.slice(index, index + 2);
    pairs.push(first.netByPlayer.map((value, id) => (value + second.netByPlayer[id]) / 2));
  }
  const rows = totals.map((stat, id) => {
    const n = pairs.length;
    const scores = pairs.map((pair) => pair[id] * scale);
    const mean = n ? scores.reduce((sum, value) => sum + value, 0) / n : null;
    let estimate = null;
    if (n > 1) {
      const dof = n - 1;
      const sd = Math.sqrt(scores.reduce((sum, value) => sum + (value - mean) ** 2, 0) / dof);
      if (sd > 0) {
        const criticalValue = T95[dof - 1] ?? (1.96 + 2.373 / dof + 2.822 / dof ** 2);
        estimate = [mean - criticalValue * sd / Math.sqrt(n), mean + criticalValue * sd / Math.sqrt(n)];
      }
    }
    return {
      hands: n * 2,
      net: pairs.reduce((sum, pair) => sum + pair[id] * 2, 0),
      bbPer100: mean,
      interval95: estimate,
      decisions: stat.decisions,
      invalid: stat.invalid,
      timeouts: stat.timeouts,
      providerErrors: stat.providerErrors,
      avgMs: stat.decisions ? Math.round(stat.milliseconds / stat.decisions) : null,
    };
  });
  return { pairs: pairs.length, rows };
}
