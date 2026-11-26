/**
 * Cloudflare Pages Function: POST /api/submit
 * Security & deduplication gates:
 *  1) Same-origin check (blocks cross-site script spam)
 *  2) Payload size cap <= 8KB
 *  3) Exact-state validator (blocks physically impossible stats)
 *  4) Exact 24-number fingerprint deduplication (cross-device identical re-uploads)
 *  5) Same-IP monotonic progression merge (updates old snapshot in place when same account plays more games)
 *  6) Privacy-preserving SHA-256 IP-hash rate limit (max 5 distinct submissions / IP / hour)
 */
import { DIM_KEYS, validateStats } from '../../public/js/validator.js';
import { computeRawMetrics, buildLiveBaseline } from '../../public/js/engine.js';

const MAX_BODY_BYTES = 8192;
const MAX_PER_IP_PER_HOUR = 5;

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function buildStatCanonicalString(data) {
  const parts = [
    data.totalGames,
    data.wins,
    data.despairClears,
    data.ultimateClears,
    data.trophies,
    data.likes,
  ];
  for (const k of DIM_KEYS) {
    parts.push(data.dims[k].t1, data.dims[k].t2, data.dims[k].sp);
  }
  return parts.join(',');
}

/**
 * Returns true if every cumulative counter in `hi` is >= `lo`.
 */
function isMonotonicGE(hi, lo) {
  if (
    hi.totalGames < lo.totalGames ||
    hi.wins < lo.wins ||
    hi.despairClears < lo.despairClears ||
    hi.ultimateClears < lo.ultimateClears ||
    hi.trophies < lo.trophies ||
    hi.likes < lo.likes
  ) {
    return false;
  }
  for (const k of DIM_KEYS) {
    const a = hi.dims?.[k];
    const b = lo.dims?.[k];
    if (!a || !b) return false;
    if (a.t1 < b.t1 || a.t2 < b.t2 || a.sp < b.sp) return false;
  }
  return true;
}

function isAllowedOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  try {
    const reqUrl = new URL(request.url);
    const origUrl = new URL(origin);
    if (origUrl.origin === reqUrl.origin) return true;
    if (origUrl.hostname.endsWith('.stronghold-sixdim.pages.dev')) return true;
    if (origUrl.hostname === 'localhost' || origUrl.hostname === '127.0.0.1') return true;
    return false;
  } catch {
    return false;
  }
}

export async function onRequestPost({ request, env }) {
  if (!isAllowedOrigin(request)) {
    return jsonResp({ ok: false, code: 'ERR_ORIGIN_FORBIDDEN', message: '不允许的跨站请求来源' }, 403);
  }

  const contentLen = Number(request.headers.get('Content-Length') || 0);
  if (contentLen > MAX_BODY_BYTES) {
    return jsonResp({ ok: false, code: 'ERR_PAYLOAD_TOO_LARGE', message: '请求体积超出限制' }, 413);
  }

  let rawText;
  try {
    rawText = await request.text();
  } catch {
    return jsonResp({ ok: false, code: 'ERR_READ_BODY', message: '无法读取请求体' }, 400);
  }
  if (rawText.length > MAX_BODY_BYTES) {
    return jsonResp({ ok: false, code: 'ERR_PAYLOAD_TOO_LARGE', message: '请求体积超出限制' }, 413);
  }

  let body;
  try {
    body = JSON.parse(rawText);
  } catch {
    return jsonResp({ ok: false, code: 'ERR_INVALID_JSON', message: '请求体不是合法 JSON' }, 400);
  }

  const v = validateStats(body);
  if (!v.ok) {
    return jsonResp({ ok: false, code: v.code, message: v.message }, 400);
  }

  if (!env?.DB) {
    return jsonResp({ ok: false, code: 'ERR_DB_NOT_BOUND', message: 'D1 数据库未绑定' }, 503);
  }

  const data = v.data;
  const raw = computeRawMetrics(data);
  const rawIp = request.headers.get('CF-Connecting-IP') || 'unknown';
  const ipHash = await sha256Hex(`sh-ip-v1:${rawIp}`);

  const clientSeed =
    typeof body.clientId === 'string' && body.clientId.length >= 8
      ? body.clientId.slice(0, 64)
      : rawIp;
  let targetDedupeHash = await sha256Hex(`sh-v1:${clientSeed}`);
  const statFingerprint = await sha256Hex(`sh-fp-v1:${buildStatCanonicalString(data)}`);
  const inputSource = ['ocr', 'ocr_edited', 'manual'].includes(body.inputSource)
    ? body.inputSource
    : 'manual';

  const nowDate = new Date();
  const now = nowDate.toISOString();
  const oneHourAgo = new Date(nowDate.getTime() - 3600 * 1000).toISOString();

  let action = 'upserted';

  try {
    // 1. Exact 24-field fingerprint dedupe (even across different browsers/devices)
    const exactHit = await env.DB.prepare(
      `SELECT dedupe_hash FROM submissions WHERE stat_fingerprint = ? LIMIT 1`
    )
      .bind(statFingerprint)
      .first();

    if (exactHit?.dedupe_hash) {
      targetDedupeHash = exactHit.dedupe_hash;
      action = 'deduped_exact';
    } else if (data.totalGames >= 10) {
      // 2. Same-IP monotonic progression detection (require >= 10 games to avoid false merges on shared Wi-Fi)
      const ipRows = await env.DB.prepare(
        `SELECT dedupe_hash, total_games, wins, despair_clears, ultimate_clears, trophies, likes, raw_dims_json
         FROM submissions
         WHERE ip_hash = ? AND total_games >= 10
         ORDER BY updated_at DESC
         LIMIT 20`
      )
        .bind(ipHash)
        .all();

      for (const prev of ipRows?.results || []) {
        if (prev.dedupe_hash === targetDedupeHash) continue;
        let prevDims;
        try {
          prevDims = JSON.parse(prev.raw_dims_json);
        } catch {
          continue;
        }
        const prevObj = {
          totalGames: prev.total_games,
          wins: prev.wins,
          despairClears: prev.despair_clears,
          ultimateClears: prev.ultimate_clears,
          trophies: prev.trophies,
          likes: prev.likes,
          dims: prevDims,
        };

        // Case A: incoming is a monotonic progression of prev (within +100 games)
        if (
          data.totalGames - prevObj.totalGames >= 0 &&
          data.totalGames - prevObj.totalGames <= 100 &&
          isMonotonicGE(data, prevObj)
        ) {
          targetDedupeHash = prev.dedupe_hash;
          action = 'merged_progression';
          break;
        }

        // Case B: user accidentally re-uploaded an older screenshot after a newer one
        if (
          prevObj.totalGames - data.totalGames > 0 &&
          prevObj.totalGames - data.totalGames <= 100 &&
          isMonotonicGE(prevObj, data)
        ) {
          const baseline = await fetchBaseline(env.DB);
          return jsonResp(
            { ok: true, code: 'OK', action: 'kept_newer', sampleCount: baseline.sampleCount, baseline },
            200
          );
        }
      }
    }

    // 3. Rate limit: max 5 other distinct records per IP hash within the last hour
    const rl = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM submissions
       WHERE ip_hash = ? AND updated_at >= ? AND dedupe_hash != ?`
    )
      .bind(ipHash, oneHourAgo, targetDedupeHash)
      .first();

    if ((rl?.cnt ?? 0) >= MAX_PER_IP_PER_HOUR) {
      return jsonResp(
        {
          ok: false,
          code: 'ERR_RATE_LIMITED',
          message: '提交过于频繁，同一网络每小时最多提交 5 份不同战绩，请稍后再试',
        },
        429
      );
    }

    await env.DB.prepare(
      `INSERT INTO submissions (
        dedupe_hash, total_games, wins, despair_clears, ultimate_clears, trophies, likes,
        win_rate, avg_trophies, high_diff_ratio,
        eff_covenant, eff_rescue, eff_equip, eff_economy, eff_manpower, eff_boss,
        raw_dims_json, input_source, ip_hash, stat_fingerprint, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(dedupe_hash) DO UPDATE SET
        total_games = excluded.total_games,
        wins = excluded.wins,
        despair_clears = excluded.despair_clears,
        ultimate_clears = excluded.ultimate_clears,
        trophies = excluded.trophies,
        likes = excluded.likes,
        win_rate = excluded.win_rate,
        avg_trophies = excluded.avg_trophies,
        high_diff_ratio = excluded.high_diff_ratio,
        eff_covenant = excluded.eff_covenant,
        eff_rescue = excluded.eff_rescue,
        eff_equip = excluded.eff_equip,
        eff_economy = excluded.eff_economy,
        eff_manpower = excluded.eff_manpower,
        eff_boss = excluded.eff_boss,
        raw_dims_json = excluded.raw_dims_json,
        input_source = excluded.input_source,
        ip_hash = excluded.ip_hash,
        stat_fingerprint = excluded.stat_fingerprint,
        updated_at = excluded.updated_at`
    )
      .bind(
        targetDedupeHash,
        data.totalGames,
        data.wins,
        data.despairClears,
        data.ultimateClears,
        data.trophies,
        data.likes,
        raw.winRate,
        raw.avgTrophies,
        raw.highDiffRatio,
        raw.effPerGame.covenant,
        raw.effPerGame.rescue,
        raw.effPerGame.equip,
        raw.effPerGame.economy,
        raw.effPerGame.manpower,
        raw.effPerGame.boss,
        JSON.stringify(data.dims),
        inputSource,
        ipHash,
        statFingerprint,
        now,
        now
      )
      .run();

    const baseline = await fetchBaseline(env.DB);
    return jsonResp({ ok: true, code: 'OK', action, sampleCount: baseline.sampleCount, baseline }, 200);
  } catch (err) {
    return jsonResp({ ok: false, code: 'ERR_DB_WRITE', message: err.message }, 500);
  }
}

async function fetchBaseline(db) {
  const { results } = await db
    .prepare(
      `SELECT win_rate, avg_trophies, high_diff_ratio,
              eff_covenant, eff_rescue, eff_equip, eff_economy, eff_manpower, eff_boss
       FROM submissions
       WHERE total_games >= 5
       ORDER BY updated_at DESC
       LIMIT 5000`
    )
    .all();

  const rows = (results || []).map((r) => ({
    winRate: r.win_rate,
    avgTrophies: r.avg_trophies,
    highDiffRatio: r.high_diff_ratio,
    effPerGame: {
      covenant: r.eff_covenant,
      rescue: r.eff_rescue,
      equip: r.eff_equip,
      economy: r.eff_economy,
      manpower: r.eff_manpower,
      boss: r.eff_boss,
    },
  }));

  return buildLiveBaseline(rows);
}

function jsonResp(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}
