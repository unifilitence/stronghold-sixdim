import test from 'node:test';
import assert from 'node:assert/strict';
import { validateStats } from '../public/js/validator.js';
import { evaluatePlayer, buildLiveBaseline, computeRawMetrics } from '../public/js/engine.js';

// Real sample from user's screenshots (183825, 183831, 183836)
const REAL_USER_SAMPLE = {
  nickname: '实测博士',
  totalGames: 165,
  wins: 86,
  despairClears: 3,
  ultimateClears: 81,
  trophies: 764,
  likes: 241,
  dims: {
    covenant: { t1: 17, t2: 112, sp: 0 },
    rescue:   { t1: 27, t2: 5,   sp: 44 },
    equip:    { t1: 50, t2: 44,  sp: 0 },
    economy:  { t1: 73, t2: 12,  sp: 26 },
    manpower: { t1: 51, t2: 76,  sp: 1 },
    boss:     { t1: 27, t2: 26,  sp: 21 },
  },
};

test('validator accepts valid real sample with exact OK code', () => {
  const res = validateStats(REAL_USER_SAMPLE);
  assert.equal(res.ok, true);
  assert.equal(res.code, 'OK');
});

test('validator rejects garbage/cheated payloads with exact reason codes', () => {
  const r1 = validateStats({ ...REAL_USER_SAMPLE, totalGames: 0 });
  assert.equal(r1.ok, false);
  assert.equal(r1.code, 'ERR_INVALID_GAMES');

  const r2 = validateStats({ ...REAL_USER_SAMPLE, wins: 200 });
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'ERR_WINS_EXCEED_GAMES');

  const r3 = validateStats({ ...REAL_USER_SAMPLE, ultimateClears: 90 });
  assert.equal(r3.ok, false);
  assert.equal(r3.code, 'ERR_HIGH_DIFF_EXCEED_WINS');

  const r4 = validateStats({ ...REAL_USER_SAMPLE, trophies: 99999 });
  assert.equal(r4.ok, false);
  assert.equal(r4.code, 'ERR_TROPHIES_OUT_OF_RANGE');

  const r5 = validateStats({
    ...REAL_USER_SAMPLE,
    dims: { ...REAL_USER_SAMPLE.dims, covenant: { t1: 100, t2: 100, sp: 0 } },
  });
  assert.equal(r5.ok, false);
  assert.equal(r5.code, 'ERR_TITLE_EXCEED_GAMES');
});

test('engine differentiates high-diff ace vs standard-mode farmer vs early-death grinder', () => {
  const ace = evaluatePlayer(REAL_USER_SAMPLE);
  assert.equal(ace.ok, true);

  // Standard-mode farmer: 100% win rate in standard (3 trophies/game, 0 despair/ultimate)
  const stdFarmer = evaluatePlayer({
    totalGames: 165,
    wins: 165,
    despairClears: 0,
    ultimateClears: 0,
    trophies: 165 * 3,
    likes: 100,
    dims: REAL_USER_SAMPLE.dims,
  });

  // Early-death low-trophy player: 20% win rate, 1.5 trophies/game
  const earlyDeath = evaluatePlayer({
    totalGames: 165,
    wins: 33,
    despairClears: 5,
    ultimateClears: 0,
    trophies: 248,
    likes: 30,
    dims: {
      covenant: { t1: 30, t2: 10, sp: 0 },
      rescue:   { t1: 40, t2: 10, sp: 20 },
      equip:    { t1: 20, t2: 5,  sp: 0 },
      economy:  { t1: 25, t2: 2,  sp: 30 },
      manpower: { t1: 30, t2: 5,  sp: 0 },
      boss:     { t1: 15, t2: 5,  sp: 0 },
    },
  });

  // Small-sample 3-game 100% fluke
  const fluke3 = evaluatePlayer({
    totalGames: 3,
    wins: 3,
    despairClears: 0,
    ultimateClears: 3,
    trophies: 21,
    likes: 9,
    dims: {
      covenant: { t1: 0, t2: 3, sp: 0 },
      rescue:   { t1: 0, t2: 3, sp: 3 },
      equip:    { t1: 0, t2: 3, sp: 0 },
      economy:  { t1: 0, t2: 3, sp: 0 },
      manpower: { t1: 0, t2: 3, sp: 0 },
      boss:     { t1: 0, t2: 3, sp: 0 },
    },
  });

  assert.ok(
    ace.summary.skillRating > stdFarmer.summary.skillRating,
    `High-diff ace (${ace.summary.skillRating}) should beat standard-mode farmer (${stdFarmer.summary.skillRating})`
  );
  assert.ok(
    ace.summary.skillRating > earlyDeath.summary.skillRating,
    `High-diff ace (${ace.summary.skillRating}) should beat early-death (${earlyDeath.summary.skillRating})`
  );
  assert.ok(
    ace.summary.skillRating > fluke3.summary.skillRating,
    `165-game ace (${ace.summary.skillRating}) should beat 3-game fluke (${fluke3.summary.skillRating}) due to Bayesian shrinkage`
  );
  assert.ok(ace.summary.tags.includes('终极常客'));
  assert.ok(ace.summary.tags.includes('不朽叠层大师'));
  assert.ok(ace.summary.tags.includes('幕后拐王'));
});

test('buildLiveBaseline switches from cold_start to live at threshold', () => {
  const sampleRow = computeRawMetrics(REAL_USER_SAMPLE);
  const cold = buildLiveBaseline(Array(10).fill(sampleRow), 100);
  assert.equal(cold.mode, 'cold_start');
  assert.equal(cold.sampleCount, 10);

  const live = buildLiveBaseline(Array(100).fill(sampleRow), 100);
  assert.equal(live.mode, 'live');
  assert.equal(live.sampleCount, 100);
  assert.ok(Array.isArray(live.quantiles.covenant));
  assert.equal(live.quantiles.covenant.length, 21);
});
