/**
 * Stronghold Protocol (卫戍协议) New Six-Dim Evaluation Engine.
 * Combines:
 *  1) Weighted title scoring (Tier1 x 1 + Tier2 x 2 + Positive Special x 1.5)
 *  2) Empirical Bayes shrinkage (m = 15 prior games) to suppress small-sample noise
 *  3) Population percentile / logistic baseline normalization (median = 50)
 *  4) Hard-skill quality multiplier Q (avg trophies + win rate + high-diff clear ratio)
 *  5) Compositional Data (CLR) pure playstyle shape decomposition
 */

import { DIM_KEYS, DIM_META, validateStats } from './validator.js';

/**
 * Cold-start empirical baseline (used until live D1 sampleCount >= LIVE_THRESHOLD).
 * Derived from game mechanics & real player calibration.
 */
export const LIVE_THRESHOLD = 100;

export const DEFAULT_BASELINE = {
  mode: 'cold_start',
  sampleCount: 0,
  liveThreshold: LIVE_THRESHOLD,
  updatedAt: '2026-11-23T00:00:00Z',
  priorGames: 15,
  // Per-game effective points median & spread (logistic scale)
  dimStats: {
    covenant: { median: 0.95, scale: 0.42 },
    rescue:   { median: 0.38, scale: 0.28 },
    equip:    { median: 0.65, scale: 0.34 },
    economy:  { median: 0.55, scale: 0.30 },
    manpower: { median: 0.90, scale: 0.40 },
    boss:     { median: 0.52, scale: 0.32 },
  },
  // Core hard-skill priors
  avgTrophiesMedian: 3.6,
  winRateMedian: 0.48,
  highDiffRatioMedian: 0.55,
  // In live mode, each dim also carries sorted quantile arrays [p05, p10, ..., p95]
  quantiles: null,
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function logisticScore(val, median, scale) {
  const z = (val - median) / Math.max(scale, 1e-6);
  return 100 / (1 + Math.exp(-1.35 * z));
}

/**
 * Interpolate empirical percentile [2, 99] from a sorted quantile table (21 points: 0%, 5%, ..., 100%).
 */
function interpolatePercentile(val, qArr) {
  if (!Array.isArray(qArr) || qArr.length < 3) return null;
  const n = qArr.length - 1;
  if (val <= qArr[0]) return 2;
  if (val >= qArr[n]) return 99;
  for (let i = 0; i < n; i++) {
    const a = qArr[i];
    const b = qArr[i + 1];
    if (val >= a && val <= b) {
      const frac = b === a ? 0.5 : (val - a) / (b - a);
      const pct = ((i + frac) / n) * 100;
      return clamp(pct, 2, 99);
    }
  }
  return 50;
}

/**
 * Compute core derived raw metrics (also stored in D1 for fast baseline aggregation).
 */
export function computeRawMetrics(data) {
  const N = data.totalGames;
  const winRate = data.wins / N;
  const avgTrophies = data.trophies / N;
  const highDiffClears = data.despairClears + data.ultimateClears;
  const highDiffRatio = data.wins > 0 ? highDiffClears / data.wins : 0;
  const avgLikes = data.likes / N;

  const effPoints = {};
  const effPerGame = {};
  const officialTotals = {};
  const highTierRatio = {};

  for (const k of DIM_KEYS) {
    const d = data.dims[k];
    const meta = DIM_META[k];
    const official = d.t1 + d.t2;
    const eff = d.t1 * 1.0 + d.t2 * 2.0 + (meta.spPositive ? d.sp * 1.5 : 0);
    officialTotals[k] = official;
    effPoints[k] = eff;
    effPerGame[k] = eff / N;
    highTierRatio[k] = official > 0 ? d.t2 / official : 0;
  }

  return {
    winRate,
    avgTrophies,
    highDiffClears,
    highDiffRatio,
    avgLikes,
    officialTotals,
    effPoints,
    effPerGame,
    highTierRatio,
  };
}

/**
 * Evaluate a player's validated data against the current population baseline.
 */
export function evaluatePlayer(rawInput, baseline = DEFAULT_BASELINE) {
  const v = validateStats(rawInput);
  if (!v.ok) {
    return { ok: false, code: v.code, message: v.message };
  }
  const data = v.data;
  const raw = computeRawMetrics(data);
  const N = data.totalGames;
  const m = baseline.priorGames ?? 15;
  const mh = 8;

  // 1. Empirical Bayes shrunk rates
  const shrunkWinRate = (data.wins + m * baseline.winRateMedian) / (N + m);
  const shrunkAvgTrophies = (data.trophies + m * baseline.avgTrophiesMedian) / (N + m);
  const shrunkHighDiffRatio =
    (raw.highDiffClears + mh * baseline.highDiffRatioMedian) / (data.wins + mh);

  // 2. Hard-skill quality multiplier Q
  // Reference: 4.2 trophies/game, 50% win rate, high-diff ratio scales 0.72 -> 1.10
  const qTrophy = Math.pow(Math.max(shrunkAvgTrophies, 0.3) / 4.2, 0.65);
  const qWin = Math.pow(Math.max(shrunkWinRate, 0.05) / 0.50, 0.40);
  const qDiff = 0.72 + 0.38 * shrunkHighDiffRatio;
  const qualityMultiplier = clamp(qTrophy * qWin * qDiff, 0.35, 1.35);

  // 3. Overall Hard-Skill Rating (0 ~ 100, median player ~ 50)
  // Smooth mapping from Q: Q=0.85 -> ~50, Q=1.10 -> ~78, Q=1.28 -> ~92
  const ratingZ = (qualityMultiplier - 0.85) / 0.16;
  const skillRating = Math.round(clamp(100 / (1 + Math.exp(-1.15 * ratingZ)), 8, 99) * 10) / 10;

  // 4. Per-dimension shrunk rate, baseline percentile P_i, and comparable NewSixDim_i
  const dims = {};
  const shrunkRates = {};
  for (const k of DIM_KEYS) {
    const ds = baseline.dimStats[k] || DEFAULT_BASELINE.dimStats[k];
    const shrunkRate = (raw.effPoints[k] + m * ds.median) / (N + m);
    shrunkRates[k] = shrunkRate;

    let pct = null;
    if (baseline.mode === 'live' && baseline.quantiles?.[k]) {
      pct = interpolatePercentile(shrunkRate, baseline.quantiles[k]);
    }
    if (pct === null) {
      pct = logisticScore(shrunkRate, ds.median, ds.scale);
    }

    // Allow >100 overcap (up to 135) so top high-diff players differentiate without ceiling compression
    const comparableScore = clamp(pct * qualityMultiplier, 5, 135);

    dims[k] = {
      key: k,
      name: DIM_META[k].name,
      officialTotal: raw.officialTotals[k],
      effPoints: Math.round(raw.effPoints[k] * 10) / 10,
      effPerGame: Math.round(raw.effPerGame[k] * 100) / 100,
      shrunkRate: Math.round(shrunkRate * 100) / 100,
      highTierRatio: Math.round(raw.highTierRatio[k] * 1000) / 10, // %
      percentile: Math.round(pct * 10) / 10,
      comparableScore: Math.round(comparableScore * 10) / 10,
      baselineScore: 50,
    };
  }

  // 5. Compositional Data (CLR) pure playstyle shape (centered at 50)
  // Uses ratio to baseline median so inherent dimension difficulty doesn't distort style
  const relVals = DIM_KEYS.map((k) => {
    const ds = baseline.dimStats[k] || DEFAULT_BASELINE.dimStats[k];
    return Math.max(shrunkRates[k] / Math.max(ds.median, 0.05), 0.05);
  });
  const geomMean = Math.pow(relVals.reduce((a, b) => a * b, 1), 1 / DIM_KEYS.length);
  DIM_KEYS.forEach((k, idx) => {
    const clr = Math.log(relVals[idx] / geomMean);
    // Map CLR in [-1, +1] smoothly around 50
    const styleScore = clamp(50 + clr * 35, 10, 95);
    dims[k].styleScore = Math.round(styleScore * 10) / 10;
  });

  // 6. Tier badge & playstyle tags
  const tier = getSkillTier(skillRating);
  const tags = buildPlaystyleTags(data, raw, dims);

  return {
    ok: true,
    code: 'OK',
    warnings: v.warnings,
    baselineMode: baseline.mode,
    sampleCount: baseline.sampleCount,
    liveThreshold: baseline.liveThreshold ?? LIVE_THRESHOLD,
    summary: {
      nickname: data.nickname || '匿名博士',
      totalGames: N,
      wins: data.wins,
      winRatePct: Math.round(raw.winRate * 1000) / 10,
      avgTrophies: Math.round(raw.avgTrophies * 100) / 100,
      highDiffRatioPct: Math.round(raw.highDiffRatio * 1000) / 10,
      avgLikes: Math.round(raw.avgLikes * 100) / 100,
      qualityMultiplier: Math.round(qualityMultiplier * 1000) / 1000,
      skillRating,
      tier,
      tags,
    },
    dims,
    rawInput: data,
  };
}

function getSkillTier(rating) {
  if (rating >= 90) return { code: 'EX', label: '卫戍宗师', color: '#ffcf5c' };
  if (rating >= 80) return { code: 'S+', label: '终极王牌', color: '#3ef2c6' };
  if (rating >= 70) return { code: 'S',  label: '绝境主力', color: '#39d8ff' };
  if (rating >= 58) return { code: 'A',  label: '稳健核心', color: '#7ee787' };
  if (rating >= 45) return { code: 'B',  label: '进阶卫士', color: '#9ecbff' };
  return { code: 'C', label: '潜力新锐', color: '#b1bac4' };
}

function buildPlaystyleTags(data, raw, dims) {
  const tags = [];
  const N = data.totalGames;

  if (data.wins >= 10 && data.ultimateClears / Math.max(data.wins, 1) >= 0.7) {
    tags.push('终极常客');
  } else if (data.wins >= 10 && raw.highDiffRatio >= 0.7) {
    tags.push('高难专精');
  }

  if (dims.covenant.highTierRatio >= 70 && dims.covenant.effPerGame >= 1.1) {
    tags.push('不朽叠层大师');
  }
  if (data.dims.boss.sp >= 8 && data.dims.boss.sp / Math.max(data.dims.boss.t1 + data.dims.boss.t2 + data.dims.boss.sp, 1) >= 0.22) {
    tags.push('幕后拐王');
  }
  if (dims.boss.highTierRatio >= 45 && dims.boss.effPerGame >= 0.65) {
    tags.push('领袖大C');
  }
  if (data.dims.rescue.sp / N >= 0.2 || dims.rescue.styleScore >= 68) {
    tags.push('野排救火队长');
  }
  if (dims.manpower.highTierRatio >= 55 && dims.manpower.effPerGame >= 1.0) {
    tags.push('精锐海指挥官');
  }
  if (data.dims.economy.sp / N >= 0.12) {
    tags.push('富贵散财童子');
  }
  if (raw.avgLikes >= 1.3 && N >= 20) {
    tags.push('队友最爱');
  }

  if (tags.length === 0) {
    // Pick top style dimension
    const topDim = DIM_KEYS.reduce((a, b) => (dims[a].styleScore >= dims[b].styleScore ? a : b));
    tags.push(`${DIM_META[topDim].name}偏科`);
  }
  return tags.slice(0, 4);
}

/**
 * Compute live baseline from an array of validated raw metric rows.
 * Used by both Cloudflare Workers (/api/baseline) and local server.
 */
export function buildLiveBaseline(rows, threshold = LIVE_THRESHOLD) {
  const count = rows.length;
  if (count < threshold) {
    return {
      ...DEFAULT_BASELINE,
      mode: 'cold_start',
      sampleCount: count,
      liveThreshold: threshold,
      updatedAt: new Date().toISOString(),
    };
  }

  const quantile = (sorted, q) => {
    const pos = (sorted.length - 1) * q;
    const base = Math.floor(pos);
    const rest = pos - base;
    if (sorted[base + 1] !== undefined) {
      return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
    }
    return sorted[base];
  };

  const avgTrophiesArr = rows.map((r) => r.avgTrophies).sort((a, b) => a - b);
  const winRateArr = rows.map((r) => r.winRate).sort((a, b) => a - b);
  const highDiffArr = rows.map((r) => r.highDiffRatio).sort((a, b) => a - b);

  const dimStats = {};
  const quantiles = {};
  for (const k of DIM_KEYS) {
    const arr = rows.map((r) => r.effPerGame[k]).sort((a, b) => a - b);
    const med = quantile(arr, 0.5);
    const iqr = Math.max(quantile(arr, 0.75) - quantile(arr, 0.25), 0.1);
    dimStats[k] = {
      median: Math.round(med * 1000) / 1000,
      scale: Math.round((iqr / 1.35) * 1000) / 1000,
    };
    const qTable = [];
    for (let i = 0; i <= 20; i++) {
      qTable.push(Math.round(quantile(arr, i / 20) * 1000) / 1000);
    }
    quantiles[k] = qTable;
  }

  return {
    mode: 'live',
    sampleCount: count,
    liveThreshold: threshold,
    updatedAt: new Date().toISOString(),
    priorGames: 15,
    dimStats,
    avgTrophiesMedian: Math.round(quantile(avgTrophiesArr, 0.5) * 1000) / 1000,
    winRateMedian: Math.round(quantile(winRateArr, 0.5) * 1000) / 1000,
    highDiffRatioMedian: Math.round(quantile(highDiffArr, 0.5) * 1000) / 1000,
    quantiles,
  };
}
