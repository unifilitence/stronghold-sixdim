/**
 * High-DPI Canvas Dual-Layer Radar Chart + Exportable Share Card PNG generator.
 */
import { DIM_KEYS, DIM_META } from './validator.js';

const ORDER = ['economy', 'rescue', 'boss', 'covenant', 'manpower', 'equip'];

/**
 * Draw dual-layer hexagonal radar chart onto a canvas.
 * - Dashed gray polygon at 50 = population median baseline
 * - Cyan polygon = current player
 * - Optional Gold polygon = compared friend
 */
export function drawRadarChart(canvas, evalResult, options = {}) {
  const mode = options.mode || 'comparable'; // 'comparable' | 'style'
  const compareResult = options.compareResult || null;
  const size = options.size || 420;
  const dpr = options.dpr || (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 2);

  canvas.width = size * dpr;
  canvas.height = size * dpr;
  if (canvas.style) {
    // Fix A1: do NOT hardcode inline height in px so CSS aspect-ratio: 1 scales cleanly on mobile
    canvas.style.width = '100%';
    canvas.style.height = '';
  }

  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, size, size);

  const cx = size / 2;
  const cy = size / 2;
  const maxR = size * 0.34;
  const angles = ORDER.map((_, i) => -Math.PI / 2 + (i * Math.PI * 2) / 6);

  // 1. Background rings (20, 40, 60, 80, 100)
  for (let ring = 1; ring <= 5; ring++) {
    const r = (maxR * ring) / 5;
    ctx.beginPath();
    angles.forEach((a, i) => {
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.strokeStyle = ring === 5 ? 'rgba(139, 155, 176, 0.35)' : 'rgba(139, 155, 176, 0.16)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Axis spokes
  angles.forEach((a) => {
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * maxR, cy + Math.sin(a) * maxR);
    ctx.strokeStyle = 'rgba(139, 155, 176, 0.18)';
    ctx.lineWidth = 1;
    ctx.stroke();
  });

  // 2. Population Median Reference Polygon (50)
  ctx.save();
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  angles.forEach((a, i) => {
    const r = maxR * 0.5;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.strokeStyle = 'rgba(200, 214, 229, 0.65)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.fillStyle = 'rgba(200, 214, 229, 0.05)';
  ctx.fill();
  ctx.restore();

  const getScore = (res, k) =>
    mode === 'style' ? res.dims[k].styleScore : res.dims[k].comparableScore;

  // 3. Optional Compared Friend Polygon (Coral-Orange #ff7a59, keeping Gold exclusively for >100 overcap)
  if (compareResult) {
    drawPolygon(
      ctx,
      cx,
      cy,
      maxR,
      angles,
      ORDER.map((k) => getScore(compareResult, k)),
      'rgba(255, 122, 89, 0.92)',
      'rgba(255, 122, 89, 0.16)'
    );
  }

  // 4. Current Player Polygon OR Empty-State Placeholder
  if (evalResult) {
    const scores = ORDER.map((k) => getScore(evalResult, k));
    drawPolygon(ctx, cx, cy, maxR, angles, scores, '#33e6b8', 'rgba(51, 230, 184, 0.24)');

    // Vertex dots (gold glow when > 100)
    scores.forEach((s, i) => {
      const r = (maxR * mapVisualRadius(s)) / 100;
      const x = cx + Math.cos(angles[i]) * r;
      const y = cy + Math.sin(angles[i]) * r;
      ctx.beginPath();
      ctx.arc(x, y, s > 100 ? 4.8 : 3.8, 0, Math.PI * 2);
      ctx.fillStyle = s > 100 ? '#ffcf5c' : '#33e6b8';
      ctx.fill();
    });
  } else if (!compareResult) {
    // C5 Empty state: faint placeholder polygon + friendly prompt
    drawPolygon(ctx, cx, cy, maxR, angles, [64, 52, 70, 76, 60, 58], 'rgba(51, 230, 184, 0.25)', 'rgba(51, 230, 184, 0.06)');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '600 13px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#9fb2c7';
    ctx.fillText('上传截图或点击「示例数据」', cx, cy);
  }

  // 5. Axis labels + scores (clean vertex display; friend compare numbers shown in detail cards)
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ORDER.forEach((k, i) => {
    const a = angles[i];
    const labelR = maxR + 36;
    const lx = cx + Math.cos(a) * labelR;
    const ly = cy + Math.sin(a) * labelR;

    ctx.font = '700 13px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#eef3f8';
    ctx.fillText(DIM_META[k].name, lx, ly - 8);

    if (evalResult) {
      const sc = getScore(evalResult, k);
      ctx.font = '800 13px "Segoe UI", sans-serif';
      ctx.fillStyle = sc > 100 ? '#ffcf5c' : '#33e6b8';
      const suffix = sc > 100 ? ' ★' : '';
      ctx.fillText(`${sc.toFixed(1)}${suffix}`, lx, ly + 10);
    }
  });

  // Subtle ring scale ticks (20 / 40 / 60 / 80) along top-right diagonal to avoid overlapping text
  ctx.font = '500 10px "Segoe UI", sans-serif';
  ctx.fillStyle = 'rgba(159, 178, 199, 0.55)';
  ctx.textAlign = 'left';
  for (const val of [20, 40, 60, 80]) {
    const r = (maxR * val) / 100;
    ctx.fillText(String(val), cx + 4, cy - r + 1);
  }

  ctx.restore();
}

function mapVisualRadius(s) {
  if (s <= 100) return Math.max(0, s);
  // Scores > 100 break slightly outside the 100 ring (up to 109%) for dramatic overcap feel
  return 100 + Math.min(9, (s - 100) * 0.28);
}

function drawPolygon(ctx, cx, cy, maxR, angles, scores, stroke, fill) {
  ctx.beginPath();
  scores.forEach((s, i) => {
    const r = (maxR * mapVisualRadius(s)) / 100;
    const x = cx + Math.cos(angles[i]) * r;
    const y = cy + Math.sin(angles[i]) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2.4;
  ctx.stroke();
}

/**
 * Render a 900x1140 tactical share card PNG dataURL for downloading & posting to NGA/QQ/Bilibili.
 */
export function renderShareCardDataURL(evalResult, compareResult = null, mode = 'comparable') {
  const W = 900;
  const H = 1140;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');

  // Background
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, '#0c161d');
  grad.addColorStop(1, '#080c10');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Subtle tactical border
  ctx.strokeStyle = '#243847';
  ctx.lineWidth = 2;
  ctx.strokeRect(20, 20, W - 40, H - 40);

  // Header
  ctx.fillStyle = '#33e6b8';
  ctx.fillRect(48, 48, 8, 42);
  ctx.font = '800 30px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillStyle = '#e6edf3';
  ctx.fillText('卫戍协议 · 新六维战绩评估卡', 70, 74);

  ctx.font = '500 16px "Segoe UI", "PingFang SC", sans-serif';
  ctx.fillStyle = '#8b9bb0';
  const modeLabel = mode === 'style' ? '纯风格偏科图 (CLR)' : '综合可比六维 (实力×风格)';
  const baseLabel =
    evalResult.baselineMode === 'live'
      ? `全服实时分位基准 · ${evalResult.sampleCount} 份样本`
      : `内测经验基准 · 已收录 ${evalResult.sampleCount}/${evalResult.liveThreshold} 份`;
  ctx.fillText(`${modeLabel}  |  ${baseLabel}`, 70, 102);

  // Player Name + Rating + Tier
  const s = evalResult.summary;
  ctx.font = '700 28px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(s.nickname, 52, 162);

  ctx.font = '800 64px "Segoe UI", sans-serif';
  ctx.fillStyle = '#33e6b8';
  ctx.textAlign = 'right';
  ctx.fillText(s.skillRating.toFixed(1), W - 180, 178);

  ctx.font = '800 22px "PingFang SC", sans-serif';
  ctx.fillStyle = s.tier.color;
  ctx.textAlign = 'left';
  ctx.fillText(`${s.tier.code} ${s.tier.label}`, W - 165, 162);
  ctx.font = '500 14px "PingFang SC", sans-serif';
  ctx.fillStyle = '#8b9bb0';
  ctx.fillText(`含金量 Q = ${s.qualityMultiplier}`, W - 165, 184);

  // Tags
  let tx = 52;
  ctx.font = '600 15px "PingFang SC", sans-serif';
  for (const tag of s.tags) {
    const tw = ctx.measureText(tag).width + 24;
    ctx.fillStyle = 'rgba(51, 230, 184, 0.14)';
    ctx.fillRect(tx, 182, tw, 30);
    ctx.strokeStyle = 'rgba(51, 230, 184, 0.45)';
    ctx.strokeRect(tx, 182, tw, 30);
    ctx.fillStyle = '#cde8e1';
    ctx.fillText(tag, tx + 12, 202);
    tx += tw + 10;
  }

  // 4 KPI boxes
  const kpis = [
    ['总模拟数', `${s.totalGames} 局`],
    ['场均杯数', `${s.avgTrophies} 杯`],
    ['联合胜率', `${s.winRatePct}%`],
    ['高难通关占比', `${s.highDiffRatioPct}%`],
  ];
  const kpiW = (W - 104 - 36) / 4;
  kpis.forEach(([lbl, val], idx) => {
    const x = 52 + idx * (kpiW + 12);
    const y = 234;
    ctx.fillStyle = '#111922';
    ctx.fillRect(x, y, kpiW, 74);
    ctx.strokeStyle = '#233240';
    ctx.strokeRect(x, y, kpiW, 74);
    ctx.textAlign = 'center';
    ctx.font = '800 24px "Segoe UI", sans-serif';
    ctx.fillStyle = '#e6edf3';
    ctx.fillText(val, x + kpiW / 2, y + 36);
    ctx.font = '500 13px "PingFang SC", sans-serif';
    ctx.fillStyle = '#8b9bb0';
    ctx.fillText(lbl, x + kpiW / 2, y + 60);
  });
  ctx.textAlign = 'left';

  // Radar chart embedded in center
  const radarCanvas = document.createElement('canvas');
  drawRadarChart(radarCanvas, evalResult, { mode, compareResult, size: 460, dpr: 1 });
  ctx.drawImage(radarCanvas, (W - 460) / 2, 326);

  // 6-dim detail grid at bottom
  const cardW = (W - 104 - 16) / 2;
  ORDER.forEach((k, idx) => {
    const d = evalResult.dims[k];
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = 52 + col * (cardW + 16);
    const y = 804 + row * 94;

    ctx.fillStyle = '#111922';
    ctx.fillRect(x, y, cardW, 82);
    ctx.strokeStyle = '#233240';
    ctx.strokeRect(x, y, cardW, 82);

    ctx.font = '700 18px "PingFang SC", sans-serif';
    ctx.fillStyle = '#e6edf3';
    ctx.fillText(d.name, x + 16, y + 30);

    const shownScore = mode === 'style' ? d.styleScore : d.comparableScore;
    ctx.textAlign = 'right';
    ctx.font = '800 24px "Segoe UI", sans-serif';
    ctx.fillStyle = shownScore > 100 ? '#ffcf5c' : '#33e6b8';
    ctx.fillText(
      shownScore > 100 ? `${shownScore.toFixed(1)} ★` : shownScore.toFixed(1),
      x + cardW - 16,
      y + 32
    );

    ctx.textAlign = 'left';
    ctx.font = '500 13px "PingFang SC", sans-serif';
    ctx.fillStyle = '#8b9bb0';
    ctx.fillText(
      `场均有效 ${d.effPerGame}  |  高档占比 ${d.highTierRatio}%  |  分位 P${Math.round(d.percentile)}`,
      x + 16,
      y + 60
    );
  });

  // Footer
  ctx.textAlign = 'center';
  ctx.font = '500 13px "PingFang SC", sans-serif';
  ctx.fillStyle = '#62758a';
  ctx.fillText(
    '场均归一化 × 杯数/胜率/高难占比参考 · 虚线为中位数基准 · 仅供玩家横向对比交流',
    W / 2,
    H - 36
  );

  return c.toDataURL('image/png');
}
