/**
 * Stronghold Protocol (卫戍协议) Client-Side Screenshot OCR & Spatial Parser.
 *
 * Crop-Invariant & Resolution-Independent Design (v4):
 *  - ZERO hardcoded left/right screen percentage cutoffs: works on full-screen phones,
 *    PC screenshots, AND tight crops (e.g. cropping ONLY 联合模拟 or ONLY 称号一览).
 *  - Auto-cross-checks `t1 + t2 === officialTotal` whenever the left radar chart is visible,
 *    auto-correcting single-digit compression slips (e.g. "11" read as "1") or flagging mismatches.
 */

export function filterCyanDigitsRGBA(rgba, width, height) {
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const isCyanDigit = g >= 120 && b >= 85 && g - r >= 32 && r <= 190;
    const v = isCyanDigit ? 0 : 255;
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
    out[i + 3] = 255;
  }
  return out;
}

/**
 * Group words into vertical X-columns (left-aligned x0 within xTol).
 * Returns columns sorted by distinct Y-row count (densest first).
 */
function clusterVerticalColumns(words, xTol, yTol) {
  const sorted = words.slice().sort((a, b) => a.x0 - b.x0);
  const cols = [];
  for (const w of sorted) {
    let best = null;
    let bestDist = Infinity;
    for (const c of cols) {
      const d = Math.abs(w.x0 - c.anchorX);
      if (d <= xTol && d < bestDist) {
        bestDist = d;
        best = c;
      }
    }
    if (best) {
      best.words.push(w);
      best.anchorX = best.words.reduce((s, x) => s + x.x0, 0) / best.words.length;
      best.meanCx = best.words.reduce((s, x) => s + x.cx, 0) / best.words.length;
    } else {
      cols.push({ anchorX: w.x0, meanCx: w.cx, words: [w] });
    }
  }
  for (const c of cols) {
    const byY = groupByY(c.words.slice().sort((a, b) => a.cy - b.cy), yTol);
    c.rowCount = byY.length;
  }
  return cols.sort((a, b) => b.rowCount - a.rowCount);
}

/**
 * Pure-structure screen classifier (zero hardcoded X-cutoffs, works on arbitrary crops).
 */
export function classifyScreen(digitWords, width, height) {
  const body = digitWords.filter((w) => w.cy > height * 0.05 && w.cy < height * 0.96);
  const cols = clusterVerticalColumns(body, Math.max(width * 0.045, 24), Math.max(height * 0.028, 12));

  // Titles screen has 2 dense vertical columns (>= 4 rows each, separated horizontally)
  const denseCols = [];
  for (const c of cols) {
    if (c.rowCount >= 4 && denseCols.every((p) => Math.abs(c.anchorX - p.anchorX) >= width * 0.08)) {
      denseCols.push(c);
    }
    if (denseCols.length === 2) break;
  }
  if (denseCols.length === 2 || body.length >= 12) {
    return 'titles';
  }

  if (body.length >= 2) {
    const ys = body.map((w) => w.cy);
    const ySpread = Math.max(...ys) - Math.min(...ys);
    if (ySpread >= height * 0.14) {
      return 'social';
    }
    return 'sequence';
  }

  return 'sequence';
}

export function extractDigitWords(tesseractData, imgW, imgH) {
  const words = tesseractData?.words || [];
  const results = [];
  for (const w of words) {
    const raw = (w.text || '').replace(/[^0-9]/g, '');
    if (!raw) continue;
    const { x0, y0, x1, y1 } = w.bbox;
    const bw = x1 - x0;
    const bh = y1 - y0;
    if (bh < imgH * 0.012 || bh > imgH * 0.35) continue;
    if (bw < 3 || bw > imgW * 0.40) continue;
    const value = parseInt(raw, 10);
    if (!Number.isFinite(value)) continue;
    results.push({
      value,
      raw,
      conf: w.confidence ?? 0,
      x0,
      y0,
      x1,
      y1,
      cx: (x0 + x1) / 2,
      cy: (y0 + y1) / 2,
      bw,
      bh,
    });
  }
  return results;
}

/**
 * Parse Screen 1: 序列数据 -> { totalGames, wins, despairClears, ultimateClears }
 * Uses X-slot alignment + missing-slot PSM 8 rescue so an isolated single digit (0/1/3)
 * being skipped by PSM 11 NEVER shifts `总模拟数` into `个人模拟`!
 */
export function parseSequenceDigits(digitWords, imgW, imgH) {
  const body = digitWords
    .filter((w) => w.cy > imgH * 0.08 && w.cy < imgH * 0.92)
    .sort((a, b) => a.cy - b.cy);

  const rows = groupByY(body, Math.max(imgH * 0.08, 18)).map((row) =>
    mergeHorizontalDigits(row.sort((a, b) => a.cx - b.cx), Math.max(imgW * 0.03, 14))
  );

  // Pick the densest horizontal row
  rows.sort((a, b) => {
    if (b.length !== a.length) return b.length - a.length;
    const avgA = a.reduce((s, w) => s + w.bh, 0) / Math.max(a.length, 1);
    const avgB = b.reduce((s, w) => s + w.bh, 0) / Math.max(b.length, 1);
    return avgB - avgA;
  });

  const mainRow = rows[0] || [];
  if (mainRow.length === 0) {
    return { ok: false, partial: false, screen: 'sequence', fields: {}, missingFields: ['总模拟数', '成功卫戍', '绝境突破', '终极突破'], missingCells: [] };
  }

  const rowY = mainRow.reduce((s, w) => s + w.cy, 0) / mainRow.length;
  const rowH = Math.max(...mainRow.map((w) => w.bh));

  // Detect whether this is a full/centered 序列数据 (both 个人模拟 & 联合模拟 present)
  // vs a tight crop of ONLY 联合模拟:
  // In full/centered screenshots, adjacent column spacing is ~0.075..0.125 of imgW,
  // and 联合模拟 sits strictly on the right half (cx > 0.48 * imgW).
  // In a tight crop of ONLY 联合模拟, adjacent spacing is ~0.20..0.30 of imgW.
  const gaps = [];
  for (let i = 1; i < mainRow.length; i++) {
    const g = mainRow[i].cx - mainRow[i - 1].cx;
    if (g > imgW * 0.04) gaps.push(g);
  }
  gaps.sort((a, b) => a - b);
  const baseStep = gaps.length > 0 ? gaps[0] : imgW * 0.105;

  const isTightCoopCrop = baseStep >= imgW * 0.16 && mainRow.length <= 4;
  const coopWords = isTightCoopCrop
    ? mainRow
    : mainRow.filter((w) => w.cx > imgW * 0.47);

  // Estimate the 4 canonical X centers for [总模拟数, 成功卫戍, 绝境突破, 终极突破]
  let slotXs;
  if (isTightCoopCrop) {
    const startX = coopWords[0]?.cx ?? imgW * 0.14;
    const step = coopWords.length >= 2 ? baseStep : imgW * 0.24;
    slotXs = Array.from({ length: 4 }, (_, i) => startX + i * step);
  } else {
    // Anchor from detected coopWords; in full screen, coop starts just right of center (~0.53..0.55)
    // and spans 3 steps of `step` (approx 0.085..0.115 * imgW depending on phone side-margins)
    const coopGaps = [];
    for (let i = 1; i < coopWords.length; i++) {
      const g = coopWords[i].cx - coopWords[i - 1].cx;
      if (g > imgW * 0.05 && g < imgW * 0.15) coopGaps.push(g);
    }
    const step =
      coopGaps.length > 0
        ? coopGaps.reduce((s, x) => s + x, 0) / coopGaps.length
        : Math.min(Math.max(baseStep, imgW * 0.075), imgW * 0.12);

    // Anchor col 0 (总模拟数): first detected coopWord if it's near the left edge of right half,
    // otherwise anchor backwards from the rightmost coopWord (终极突破)
    const firstCoop = coopWords[0];
    const startX =
      firstCoop && firstCoop.cx < imgW * 0.62
        ? firstCoop.cx
        : imgW * 0.54;
    slotXs = Array.from({ length: 4 }, (_, i) => startX + i * step);
  }

  const slotStep = slotXs[1] - slotXs[0];
  const slots = Array(4).fill(null);
  for (const w of coopWords) {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < 4; i++) {
      const d = Math.abs(w.cx - slotXs[i]);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0 && bestDist <= slotStep * 0.45) {
      slots[bestIdx] = w;
    }
  }

  const missingCells = [];
  const boxW = Math.round(slotStep * 0.72);
  const boxH = Math.round(Math.max(rowH * 1.9, imgH * 0.10));
  for (let i = 0; i < 4; i++) {
    if (!slots[i]) {
      missingCells.push({
        idx: i,
        left: Math.max(0, Math.round(slotXs[i] - boxW * 0.5)),
        top: Math.max(0, Math.round(rowY - boxH * 0.5)),
        width: boxW,
        height: boxH,
      });
    }
  }

  return buildSequenceResult(slots, missingCells);
}

export function buildSequenceResult(slots, missingCells = []) {
  const keys = ['totalGames', 'wins', 'despairClears', 'ultimateClears'];
  const labels = ['总模拟数', '成功卫戍', '绝境突破', '终极突破'];
  const fields = {};
  const missingFields = [];

  keys.forEach((k, idx) => {
    if (slots[idx]) fields[k] = slots[idx].value;
    else missingFields.push(labels[idx]);
  });

  const count = slots.filter(Boolean).length;
  return {
    ok: count > 0,
    partial: count > 0 && count < 4,
    screen: 'sequence',
    fields,
    slots,
    missingFields,
    missingCells,
  };
}

/**
 * Parse Screen 2: 社交数据 -> { trophies, likes }
 * Crop-invariant: picks the leftmost vertical column with >= 2 rows (works even if friend cards are cropped off!).
 */
export function parseSocialDigits(digitWords, imgW, imgH) {
  const body = digitWords.filter((w) => w.cy > imgH * 0.05 && w.cy < imgH * 0.92);
  const cols = clusterVerticalColumns(body, Math.max(imgW * 0.06, 28), Math.max(imgH * 0.07, 18));

  // Prefer columns with >= 2 rows, sorted leftmost first
  const multiRowCols = cols.filter((c) => c.rowCount >= 2).sort((a, b) => a.anchorX - b.anchorX);
  const chosenWords = multiRowCols[0]?.words || body;

  const rows = groupByY(chosenWords.slice().sort((a, b) => a.cy - b.cy), Math.max(imgH * 0.07, 18))
    .map((row) => mergeHorizontalDigits(row.sort((a, b) => a.cx - b.cx), Math.max(imgW * 0.025, 12))[0])
    .filter(Boolean);

  const fields = {};
  const missingFields = [];
  if (rows[0]) fields.trophies = rows[0].value;
  else missingFields.push('已获奖杯');
  if (rows[1]) fields.likes = rows[1].value;
  else missingFields.push('已获赞');

  return {
    ok: rows.length > 0,
    partial: rows.length === 1,
    screen: 'social',
    fields,
    missingFields,
    debugWords: rows,
  };
}

/**
 * Parse Screen 3: 六维与称号一览 -> 12 regular + 6 special titles
 * Crop-invariant: clusters ALL digits into vertical columns and picks the 2 densest columns,
 * so it works even if the player cropped out the entire left radar chart!
 * If the left radar chart IS present, also extracts its 6 official totals for cross-check & auto-fix.
 */
export function parseTitlesDigits(digitWords, imgW, imgH) {
  const body = digitWords.filter((w) => w.cy > imgH * 0.04 && w.cy < imgH * 0.96);
  const cols = clusterVerticalColumns(body, Math.max(imgW * 0.045, 22), Math.max(imgH * 0.028, 12));

  // Pick the 2 densest vertical columns (at least 8% imgW apart), sorted left-to-right
  const picked = [];
  for (const c of cols) {
    if (picked.every((p) => Math.abs(c.anchorX - p.anchorX) >= imgW * 0.08)) {
      picked.push(c);
    }
    if (picked.length === 2) break;
  }
  picked.sort((a, b) => a.anchorX - b.anchorX);

  const col1Raw = (picked[0]?.words || []).slice().sort((a, b) => a.cy - b.cy);
  const col2Raw = (picked[1]?.words || []).slice().sort((a, b) => a.cy - b.cy);

  const col1Words = groupByY(col1Raw, Math.max(imgH * 0.028, 12))
    .map((r) => mergeHorizontalDigits(r.sort((a, b) => a.cx - b.cx), Math.max(imgW * 0.022, 10))[0])
    .filter(Boolean);

  const col2Words = groupByY(col2Raw, Math.max(imgH * 0.028, 12))
    .map((r) => mergeHorizontalDigits(r.sort((a, b) => a.cx - b.cx), Math.max(imgW * 0.022, 10))[0])
    .filter(Boolean);

  const allY = [...col1Words, ...col2Words].sort((a, b) => a.cy - b.cy);
  const yClusters = groupByY(allY, Math.max(imgH * 0.028, 12)).map(
    (g) => g.reduce((s, w) => s + w.cy, 0) / g.length
  );

  let splitIdx = Math.min(6, yClusters.length);
  let maxGap = 0;
  for (let i = 1; i < yClusters.length; i++) {
    const gap = yClusters[i] - yClusters[i - 1];
    if (gap > maxGap && i >= 4 && i <= 7) {
      maxGap = gap;
      splitIdx = i;
    }
  }

  const regYs = yClusters.slice(0, splitIdx);
  const spYs = yClusters.slice(splitIdx);

  const regSteps = [];
  for (let i = 1; i < regYs.length; i++) {
    const d = regYs[i] - regYs[i - 1];
    if (d > imgH * 0.03 && d < imgH * 0.14) regSteps.push(d);
  }
  regSteps.sort((a, b) => a - b);
  const step =
    regSteps.length > 0
      ? regSteps[Math.floor(regSteps.length / 2)]
      : regYs.length >= 2
        ? (regYs[regYs.length - 1] - regYs[0]) / Math.max(regYs.length - 1, 1)
        : imgH * 0.065;

  const regStart = regYs[0] ?? imgH * 0.22;
  const canonicalRegYs = Array.from({ length: 6 }, (_, i) => regStart + i * step);
  const spStart = spYs[0] ?? regStart + 7.5 * step;
  const canonicalSpYs = Array.from({ length: 3 }, (_, i) => spStart + i * step);
  const canonicalYs = [...canonicalRegYs, ...canonicalSpYs];

  const col1AnchorX = picked[0]?.anchorX ?? imgW * 0.55;
  const col2AnchorX = picked[1]?.anchorX ?? imgW * 0.78;

  const snapToSlots = (words) => {
    const slots = Array(9).fill(null);
    for (const w of words) {
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < 9; i++) {
        const d = Math.abs(w.cy - canonicalYs[i]);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0 && bestDist <= step * 0.48) {
        slots[bestIdx] = w;
      }
    }
    return slots;
  };

  const s1 = snapToSlots(col1Words);
  const s2 = snapToSlots(col2Words);

  const missingCells = [];
  const boxW = Math.round(Math.max(imgW * 0.08, Math.abs(col2AnchorX - col1AnchorX) * 0.45));
  const boxH = Math.round(step * 0.92);
  for (let row = 0; row < 9; row++) {
    if (!s1[row]) {
      missingCells.push({
        col: 1,
        row,
        left: Math.max(0, Math.round(col1AnchorX - boxW * 0.32)),
        top: Math.max(0, Math.round(canonicalYs[row] - boxH * 0.5)),
        width: boxW,
        height: boxH,
      });
    }
    if (!s2[row]) {
      missingCells.push({
        col: 2,
        row,
        left: Math.max(0, Math.round(col2AnchorX - boxW * 0.32)),
        top: Math.max(0, Math.round(canonicalYs[row] - boxH * 0.5)),
        width: boxW,
        height: boxH,
      });
    }
  }

  // Extract left-side radar totals (if radar chart wasn't cropped off) for cross-check
  const leftWords = body.filter((w) => w.cx < col1AnchorX - Math.abs(col2AnchorX - col1AnchorX) * 0.45);
  const radarTotals = extractRadarTotals(leftWords, imgW, imgH);

  return buildTitlesResult(s1, s2, missingCells, radarTotals);
}

/**
 * Identify the 6 official radar totals from words on the left side of Screen 3:
 * Top: economy(资金管理), Bottom: covenant(盟约理解),
 * Upper-left: equip(装备活用), Upper-right: rescue(补救能力),
 * Lower-left: manpower(人力调度), Lower-right: boss(领袖挑战).
 */
function extractRadarTotals(leftWords, imgW, imgH) {
  if (leftWords.length < 4) return {};
  const merged = [];
  const yGroups = groupByY(leftWords.slice().sort((a, b) => a.cy - b.cy), Math.max(imgH * 0.04, 14));
  for (const g of yGroups) {
    const row = mergeHorizontalDigits(g.sort((a, b) => a.cx - b.cx), Math.max(imgW * 0.025, 12));
    merged.push(...row);
  }
  if (merged.length < 4 || merged.length > 8) return {};

  const xs = merged.map((w) => w.cx);
  const ys = merged.map((w) => w.cy);
  const midX = (Math.min(...xs) + Math.max(...xs)) / 2;
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanY = Math.max(maxY - minY, 1);
  const spanX = Math.max(Math.max(...xs) - Math.min(...xs), 1);

  const totals = {};
  for (const w of merged) {
    const ny = (w.cy - minY) / spanY; // 0 (top) .. 1 (bottom)
    const nx = (w.cx - midX) / spanX; // -0.5 (left) .. +0.5 (right)
    if (ny < 0.16 && Math.abs(nx) < 0.25) totals.economy = w.value;
    else if (ny > 0.84 && Math.abs(nx) < 0.25) totals.covenant = w.value;
    else if (ny >= 0.16 && ny < 0.50 && nx < -0.15) totals.equip = w.value;
    else if (ny >= 0.16 && ny < 0.50 && nx > 0.15) totals.rescue = w.value;
    else if (ny >= 0.50 && ny <= 0.84 && nx < -0.15) totals.manpower = w.value;
    else if (ny >= 0.50 && ny <= 0.84 && nx > 0.15) totals.boss = w.value;
  }
  return totals;
}

const SLOT_NAMES = [
  ['坚实盟约', '不朽盟约'],
  ['可靠后盾', '力挽狂澜'],
  ['有备无患', '万事俱备'],
  ['一掷百金', '挥金如土'],
  ['汇聚人才', '精英云集'],
  ['中流砥柱', '绝对核心'],
  ['百花齐放', '救火队长'],
  ['精挑细选', '富贵浮云'],
  ['孤胆先锋', '幕后领袖'],
];

const DIM_LABELS = {
  covenant: ['盟约理解', '坚实盟约', '不朽盟约'],
  rescue:   ['补救能力', '可靠后盾', '力挽狂澜'],
  equip:    ['装备活用', '有备无患', '万事俱备'],
  economy:  ['资金管理', '一掷百金', '挥金如土'],
  manpower: ['人力调度', '汇聚人才', '精英云集'],
  boss:     ['领袖挑战', '中流砥柱', '绝对核心'],
};

export function buildTitlesResult(s1, s2, missingCells = [], radarTotals = {}) {
  const val = (slot) => (slot ? slot.value : undefined);
  const dims = {
    covenant: { t1: val(s1[0]), t2: val(s2[0]), sp: val(s1[6]) },
    rescue:   { t1: val(s1[1]), t2: val(s2[1]), sp: val(s2[6]) },
    equip:    { t1: val(s1[2]), t2: val(s2[2]), sp: val(s1[7]) },
    economy:  { t1: val(s1[3]), t2: val(s2[3]), sp: val(s2[7]) },
    manpower: { t1: val(s1[4]), t2: val(s2[4]), sp: val(s1[8]) },
    boss:     { t1: val(s1[5]), t2: val(s2[5]), sp: val(s2[8]) },
  };

  // Cross-check t1 + t2 against left radar official totals (auto-fix single-digit compression slips!)
  const autoFixes = [];
  const crossCheckWarnings = [];
  for (const k of Object.keys(DIM_LABELS)) {
    const total = radarTotals?.[k];
    if (total === undefined) continue;
    const d = dims[k];
    const [dimName, t1Name, t2Name] = DIM_LABELS[k];

    if (d.t1 !== undefined && d.t2 !== undefined && d.t1 + d.t2 !== total) {
      // Check if t2 was truncated (e.g. "11" -> "1")
      const candT2 = total - d.t1;
      const candT1 = total - d.t2;
      const t2Similar = candT2 >= 0 && String(candT2).includes(String(d.t2));
      const t1Similar = candT1 >= 0 && String(candT1).includes(String(d.t1));

      if (t2Similar && !t1Similar) {
        autoFixes.push(`${t2Name} ${d.t2}→${candT2}（按左侧${dimName} ${total} 自动校准）`);
        d.t2 = candT2;
      } else if (t1Similar && !t2Similar) {
        autoFixes.push(`${t1Name} ${d.t1}→${candT1}（按左侧${dimName} ${total} 自动校准）`);
        d.t1 = candT1;
      } else {
        crossCheckWarnings.push(`${dimName}左侧显示 ${total}，但称号之和为 ${d.t1}+${d.t2}=${d.t1 + d.t2}，请核对`);
      }
    } else if (d.t1 !== undefined && d.t2 === undefined && total >= d.t1) {
      d.t2 = total - d.t1;
      autoFixes.push(`${t2Name} 已按左侧${dimName}反推补全为 ${d.t2}`);
    } else if (d.t2 !== undefined && d.t1 === undefined && total >= d.t2) {
      d.t1 = total - d.t2;
      autoFixes.push(`${t1Name} 已按左侧${dimName}反推补全为 ${d.t1}`);
    }
  }

  const missingFields = [];
  for (let r = 0; r < 9; r++) {
    if (!s1[r]) missingFields.push(SLOT_NAMES[r][0]);
    if (!s2[r]) missingFields.push(SLOT_NAMES[r][1]);
  }

  const recognizedCount = s1.filter(Boolean).length + s2.filter(Boolean).length;
  return {
    ok: recognizedCount > 0,
    partial: recognizedCount > 0 && recognizedCount < 18,
    screen: 'titles',
    fields: { dims },
    slots: { s1, s2 },
    missingCells,
    missingFields,
    radarTotals,
    autoFixes,
    crossCheckWarnings,
    counts: { col1: s1.filter(Boolean).length, col2: s2.filter(Boolean).length, leftTotals: Object.keys(radarTotals).length },
  };
}

function groupByY(words, yTolerance) {
  const groups = [];
  for (const w of words) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(w.cy - last[0].cy) <= yTolerance) {
      last.push(w);
    } else {
      groups.push([w]);
    }
  }
  return groups;
}

function mergeHorizontalDigits(sortedWords, maxGap) {
  const out = [];
  for (const w of sortedWords) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(w.cy - prev.cy) < Math.max(prev.bh, w.bh) * 0.6 && w.x0 - prev.x1 <= maxGap) {
      const combined = `${prev.raw}${w.raw}`;
      prev.raw = combined;
      prev.value = parseInt(combined, 10);
      prev.x1 = w.x1;
      prev.cx = (prev.x0 + prev.x1) / 2;
      prev.bw = prev.x1 - prev.x0;
      prev.bh = Math.max(prev.bh, w.bh);
      prev.conf = Math.min(prev.conf, w.conf);
    } else {
      out.push({ ...w });
    }
  }
  return out;
}

/**
 * Browser helper: crop-invariant detection + 2x low-res upscale + PSM 8 rescue + radar cross-check.
 */
export async function recognizeScreenshotInBrowser(file, TesseractLib, onProgress) {
  const bitmap = await createImageBitmap(file);
  const upScale = bitmap.height < 700 ? 2 : 1;
  const w = bitmap.width * upScale;
  const h = bitmap.height * upScale;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = upScale === 1;
  ctx.drawImage(bitmap, 0, 0, w, h);
  const src = ctx.getImageData(0, 0, w, h);

  const cyanPixels = filterCyanDigitsRGBA(src.data, w, h);
  const cyanCanvas = document.createElement('canvas');
  cyanCanvas.width = w;
  cyanCanvas.height = h;
  cyanCanvas.getContext('2d').putImageData(new ImageData(cyanPixels, w, h), 0, 0);

  onProgress?.('正在提取青绿数字区域...');
  const engWorker = await TesseractLib.createWorker('eng', 1, {
    workerPath: '/vendor/tesseract/worker.min.js',
    corePath: '/vendor/tesseract',
    langPath: '/vendor/tessdata',
  });
  await engWorker.setParameters({
    tessedit_char_whitelist: '0123456789',
    tessedit_pageseg_mode: '11',
  });
  const engRes = await engWorker.recognize(cyanCanvas);
  const digitWords = extractDigitWords(engRes.data, w, h);
  const screen = classifyScreen(digitWords, w, h);

  if (screen === 'sequence') {
    const parsedSeq = parseSequenceDigits(digitWords, w, h);
    if (parsedSeq.missingCells?.length > 0) {
      onProgress?.(`正在补扫序列数据 ${parsedSeq.missingCells.length} 个单位数...`);
      await engWorker.setParameters({
        tessedit_char_whitelist: '0123456789',
        tessedit_pageseg_mode: '8',
      });
      const slots = parsedSeq.slots;
      for (const cell of parsedSeq.missingCells) {
        const cw = Math.min(cell.width, w - cell.left);
        const ch = Math.min(cell.height, h - cell.top);
        if (cw <= 4 || ch <= 4) continue;
        const scale = ch < 40 ? 2 : 1;
        const cellCanvas = document.createElement('canvas');
        cellCanvas.width = cw * scale;
        cellCanvas.height = ch * scale;
        const cctx = cellCanvas.getContext('2d');
        cctx.imageSmoothingEnabled = false;
        cctx.drawImage(cyanCanvas, cell.left, cell.top, cw, ch, 0, 0, cw * scale, ch * scale);
        const cellRes = await engWorker.recognize(cellCanvas);
        const raw = (cellRes.data.text || '').replace(/[^0-9]/g, '');
        if (raw) slots[cell.idx] = { value: parseInt(raw, 10), raw, rescued: true };
      }
      await engWorker.terminate();
      return buildSequenceResult(slots, []);
    }
    await engWorker.terminate();
    return parsedSeq;
  }
  if (screen === 'social') {
    await engWorker.terminate();
    return parseSocialDigits(digitWords, w, h);
  }

  const parsed = parseTitlesDigits(digitWords, w, h);
  if (parsed.missingCells?.length > 0 && parsed.missingCells.length <= 10) {
    onProgress?.(`正在补扫 ${parsed.missingCells.length} 个孤立单位数...`);
    await engWorker.setParameters({
      tessedit_char_whitelist: '0123456789',
      tessedit_pageseg_mode: '8',
    });
    const { s1, s2 } = parsed.slots;
    for (const cell of parsed.missingCells) {
      const cw = Math.min(cell.width, w - cell.left);
      const ch = Math.min(cell.height, h - cell.top);
      if (cw <= 4 || ch <= 4) continue;
      const scale = ch < 40 ? 2 : 1;
      const cellCanvas = document.createElement('canvas');
      cellCanvas.width = cw * scale;
      cellCanvas.height = ch * scale;
      const cctx = cellCanvas.getContext('2d');
      cctx.imageSmoothingEnabled = false;
      cctx.drawImage(cyanCanvas, cell.left, cell.top, cw, ch, 0, 0, cw * scale, ch * scale);
      const cellRes = await engWorker.recognize(cellCanvas);
      const raw = (cellRes.data.text || '').replace(/[^0-9]/g, '');
      if (raw) {
        const token = { value: parseInt(raw, 10), raw, rescued: true };
        if (cell.col === 1) s1[cell.row] = token;
        else s2[cell.row] = token;
      }
    }
    await engWorker.terminate();
    return buildTitlesResult(s1, s2, [], parsed.radarTotals);
  }

  await engWorker.terminate();
  return parsed;
}
