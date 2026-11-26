/**
 * Cloudflare Pages Function: GET /api/baseline
 * Uses Cloudflare Edge Cache (5 min TTL) + LIMIT 5000 to protect D1 read quota under traffic spikes.
 */
import { buildLiveBaseline } from '../../public/js/engine.js';

export async function onRequestGet({ request, env, waitUntil }) {
  try {
    const cache = typeof caches !== 'undefined' ? caches.default : null;
    const cacheKey = new Request(new URL('/api/baseline', request.url).toString(), { method: 'GET' });

    if (cache) {
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
    }

    if (!env?.DB) {
      return jsonResp(buildLiveBaseline([]), 200);
    }

    const { results } = await env.DB.prepare(
      `SELECT win_rate, avg_trophies, high_diff_ratio,
              eff_covenant, eff_rescue, eff_equip, eff_economy, eff_manpower, eff_boss
       FROM submissions
       WHERE total_games >= 5
       ORDER BY updated_at DESC
       LIMIT 5000`
    ).all();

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

    const baseline = buildLiveBaseline(rows);
    const resp = jsonResp(baseline, 200, {
      'Cache-Control': 'public, max-age=300, s-maxage=300',
    });

    if (cache && waitUntil) {
      waitUntil(cache.put(cacheKey, resp.clone()));
    }
    return resp;
  } catch (err) {
    return jsonResp({ ok: false, code: 'ERR_DB_READ', message: err.message }, 500);
  }
}

function jsonResp(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}
