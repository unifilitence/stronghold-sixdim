import { DIM_KEYS, DIM_META, validateStats } from './validator.js';
import { DEFAULT_BASELINE, evaluatePlayer } from './engine.js?v=7';
import { recognizeScreenshotInBrowser } from './ocr.js?v=5';
import { drawRadarChart, renderShareCardDataURL } from './radar.js?v=7';

const DEMO_SAMPLE = {
  nickname: '示例博士',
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

let currentBaseline = DEFAULT_BASELINE;
let currentResult = null;
let compareResult = null;
let currentMode = 'comparable';
let inputSource = 'manual'; // 'manual' | 'ocr' | 'ocr_edited'
let isDemoData = false;

const $ = (id) => document.getElementById(id);

function initDimInputs() {
  const host = $('dimInputs');
  host.innerHTML = '';
  for (const k of DIM_KEYS) {
    const m = DIM_META[k];
    const row = document.createElement('div');
    row.className = 'dim-row';
    row.innerHTML = `
      <div class="dim-label">${m.name}<small id="sum_${k}">旧六维: 0</small></div>
      <div class="field">
        <label for="d_${k}_t1">${m.t1} (×1)</label>
        <input id="d_${k}_t1" type="number" min="0" value="0" />
      </div>
      <div class="field">
        <label for="d_${k}_t2">${m.t2} (×2)</label>
        <input id="d_${k}_t2" type="number" min="0" value="0" />
      </div>
      <div class="field">
        <label for="d_${k}_sp">${m.sp} (${m.spPositive ? '×1.5' : '整活'})</label>
        <input id="d_${k}_sp" type="number" min="0" value="0" />
      </div>
    `;
    host.appendChild(row);
  }
  host.addEventListener('input', updateLivePreview);
}

function readFormPayload() {
  const dims = {};
  for (const k of DIM_KEYS) {
    dims[k] = {
      t1: Number($(`d_${k}_t1`).value || 0),
      t2: Number($(`d_${k}_t2`).value || 0),
      sp: Number($(`d_${k}_sp`).value || 0),
    };
  }
  return {
    nickname: $('nickname').value.trim(),
    totalGames: Number($('totalGames').value || 0),
    wins: Number($('wins').value || 0),
    despairClears: Number($('despairClears').value || 0),
    ultimateClears: Number($('ultimateClears').value || 0),
    trophies: Number($('trophies').value || 0),
    likes: Number($('likes').value || 0),
    dims,
  };
}

function fillFormPayload(p, markOcr = false) {
  const setVal = (id, val) => {
    if (val === undefined || val === null) return;
    const el = $(id);
    if (!el) return;
    el.value = val;
    if (markOcr) el.classList.add('ocr-filled');
    else el.classList.remove('ocr-filled');
  };
  if (p.nickname !== undefined) setVal('nickname', p.nickname);
  setVal('totalGames', p.totalGames);
  setVal('wins', p.wins);
  setVal('despairClears', p.despairClears);
  setVal('ultimateClears', p.ultimateClears);
  setVal('trophies', p.trophies);
  setVal('likes', p.likes);
  if (p.dims) {
    for (const k of DIM_KEYS) {
      if (!p.dims[k]) continue;
      setVal(`d_${k}_t1`, p.dims[k].t1);
      setVal(`d_${k}_t2`, p.dims[k].t2);
      setVal(`d_${k}_sp`, p.dims[k].sp);
    }
  }
  updateLivePreview();
}

function updateLivePreview() {
  const p = readFormPayload();
  for (const k of DIM_KEYS) {
    const sum = (p.dims[k].t1 || 0) + (p.dims[k].t2 || 0);
    $(`sum_${k}`).textContent = `旧六维: ${sum}`;
  }
  if (p.totalGames > 0) {
    const wr = ((p.wins / p.totalGames) * 100).toFixed(1);
    const at = (p.trophies / p.totalGames).toFixed(2);
    $('livePreview').textContent = `胜率 ${wr}% · 场均 ${at} 杯`;
  } else {
    $('livePreview').textContent = '等待输入...';
  }
}

function showAlert(type, msg) {
  const box = $('formAlert');
  box.className = `alert show ${type}`;
  box.textContent = msg;
}

function clearAlert() {
  $('formAlert').className = 'alert';
}

function renderResult(res) {
  currentResult = res;
  const s = res.summary;
  $('ratingNum').textContent = s.skillRating.toFixed(1);
  const badge = $('tierBadge');
  badge.textContent = `${s.tier.code} ${s.tier.label}`;
  badge.style.color = s.tier.color;
  badge.style.borderColor = s.tier.color;

  $('tagsRow').innerHTML = s.tags.map((t) => `<span class="tag-chip">${t}</span>`).join('');
  $('kpiTrophies').textContent = `${s.avgTrophies}`;
  $('kpiWinRate').textContent = `${s.winRatePct}%`;
  $('kpiHighDiff').textContent = `${s.highDiffRatioPct}%`;
  $('kpiQuality').textContent = `${s.qualityMultiplier}`;

  drawRadarChart($('radarCanvas'), res, {
    mode: currentMode,
    compareResult,
  });

  const order = ['economy', 'rescue', 'boss', 'covenant', 'manpower', 'equip'];
  $('dimCards').innerHTML = order
    .map((k) => {
      const d = res.dims[k];
      const shown = currentMode === 'style' ? d.styleScore : d.comparableScore;
      const isOvercap = shown > 100;
      const cmpVal = compareResult
        ? (currentMode === 'style' ? compareResult.dims[k].styleScore : compareResult.dims[k].comparableScore)
        : null;
      const cmpBadge = cmpVal !== null
        ? ` <span style="color:#ff7a59;font-size:12px;font-weight:700;">vs ${cmpVal.toFixed(1)}</span>`
        : '';
      return `
        <div class="dim-card"${isOvercap ? ' style="border-color:rgba(255,207,92,0.55);"' : ''}>
          <div class="dim-card-head">
            <span class="d-name">${d.name}${isOvercap ? ' <span style="color:#ffcf5c;font-size:11px;">★ 爆表</span>' : ''}</span>
            <span class="d-score"${isOvercap ? ' style="color:#ffcf5c;"' : ''}>${shown.toFixed(1)}${cmpBadge}</span>
          </div>
          <div class="dim-card-meta">
            旧六维 ${d.officialTotal} · 场均有效 ${d.effPerGame} · 高档 ${d.highTierRatio}% · P${Math.round(d.percentile)}
          </div>
        </div>
      `;
    })
    .join('');

  $('btnDownload').disabled = false;
  $('btnShareLink').disabled = false;
}

const HISTORY_KEY = 'sh_history_v1';
const MAX_HISTORY = 30;

function loadHistory() {
  try {
    const arr = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveHistoryEntry(res) {
  if (!res?.ok || isDemoData) return;
  const list = loadHistory();
  const s = res.summary;
  const now = new Date();
  const dateStr = `${now.getMonth() + 1}/${now.getDate()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const entry = {
    id: `${Date.now()}`,
    ts: now.getTime(),
    dateStr,
    totalGames: s.totalGames,
    winRatePct: s.winRatePct,
    avgTrophies: s.avgTrophies,
    skillRating: s.skillRating,
    tierCode: s.tier.code,
    rawInput: res.rawInput,
  };

  // Dedupe if latest record has exact same games & trophies
  if (
    list.length > 0 &&
    list[0].totalGames === entry.totalGames &&
    list[0].rawInput?.trophies === entry.rawInput?.trophies
  ) {
    list[0] = entry;
  } else {
    list.unshift(entry);
  }
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, MAX_HISTORY)));
  renderHistoryList();
}

function renderHistoryList() {
  const list = loadHistory();
  $('historyCount').textContent = String(list.length);
  const host = $('historyList');
  if (list.length === 0) {
    host.innerHTML = '<div style="color:var(--muted);font-size:12px;">暂无记录，计算一次你的真实战绩后会自动保存。</div>';
    return;
  }
  host.innerHTML = list
    .map((item, idx) => {
      const prev = list[idx + 1];
      let deltaHtml = '';
      if (prev) {
        const diff = Math.round((item.skillRating - prev.skillRating) * 10) / 10;
        if (diff > 0) deltaHtml = `<span class="history-delta-up">↑+${diff.toFixed(1)}</span>`;
        else if (diff < 0) deltaHtml = `<span class="history-delta-dn">↓${diff.toFixed(1)}</span>`;
      }
      return `
        <div class="history-item">
          <div class="history-meta">
            <span style="color:var(--muted);">${item.dateStr}</span>
            <span>${item.totalGames}局 · 场均${item.avgTrophies}杯</span>
            <span class="history-score">${item.skillRating.toFixed(1)} (${item.tierCode})</span>
            ${deltaHtml}
          </div>
          <div class="history-actions">
            <button type="button" class="btn btn-sm" data-h-compare="${idx}">叠图对比</button>
            <button type="button" class="btn btn-sm" data-h-load="${idx}">载入</button>
            <button type="button" class="btn btn-sm" data-h-del="${idx}" title="删除此条">×</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function runCalculation() {
  clearAlert();
  const payload = readFormPayload();
  const res = evaluatePlayer(payload, currentBaseline);
  if (!res.ok) {
    showAlert('error', `数据校验未通过 [${res.code}]：${res.message}`);
    return null;
  }
  if (res.warnings.length > 0) {
    showAlert('warn', res.warnings.join(' '));
  }
  renderResult(res);
  saveHistoryEntry(res);
  return { payload, res };
}

async function fetchBaseline() {
  try {
    const resp = await fetch('/api/baseline');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    currentBaseline = await resp.json();
  } catch {
    currentBaseline = DEFAULT_BASELINE;
  }
  updateBaselineBanner();
}

function updateBaselineBanner() {
  const pill = $('baselinePill');
  const txt = $('baselineText');
  const shortTxt = $('baselineShort');
  if (currentBaseline.mode === 'live') {
    pill.classList.add('live');
    txt.textContent = `全服实时分位基准 · 已收录 ${currentBaseline.sampleCount} 份战绩`;
    shortTxt.textContent = `实时 ${currentBaseline.sampleCount} 份`;
  } else {
    pill.classList.remove('live');
    txt.textContent = `冷启动经验基准 · 已收录 ${currentBaseline.sampleCount} / ${currentBaseline.liveThreshold} 份`;
    shortTxt.textContent = `基准 ${currentBaseline.sampleCount}/${currentBaseline.liveThreshold}`;
  }
}

async function getAnonClientId() {
  let id = localStorage.getItem('sh_anon_id');
  if (!id) {
    id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
    localStorage.setItem('sh_anon_id', id);
  }
  return id;
}

async function handleSubmitToCloud() {
  const calc = runCalculation();
  if (!calc) return;
  if (!$('consentCheck').checked) {
    showAlert('warn', '已完成本地计算。如需贡献至全服基准库，请先勾选匿名统计同意框。');
    return;
  }
  try {
    const clientId = await getAnonClientId();
    const resp = await fetch('/api/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...calc.payload, nickname: '', clientId, inputSource }),
    });
    const out = await resp.json();
    if (!resp.ok || !out.ok) {
      showAlert('error', `提交失败 [${out.code || resp.status}]：${out.message || '未知错误'}`);
      return;
    }
    if (out.baseline) {
      currentBaseline = out.baseline;
      updateBaselineBanner();
      renderResult(evaluatePlayer(calc.payload, currentBaseline));
    }
    showAlert(
      'ok',
      `已匿名收录至全服基准库（当前累计 ${out.sampleCount} 份有效样本）！再次提交将自动更新你的记录而非重复计数。`
    );
  } catch (err) {
    showAlert('error', `云端接口暂不可用（本地计算结果仍有效）：${err.message}`);
  }
}

async function handleImageFiles(files) {
  const list = Array.from(files || []).filter((f) => f.type.startsWith('image/'));
  if (list.length === 0) return;
  if (!window.Tesseract) {
    $('ocrStatus').textContent = 'OCR 引擎仍在加载中，请稍候 2 秒再试...';
    return;
  }

  const partialWarnings = [];
  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    $('ocrStatus').textContent = `正在识别第 ${i + 1}/${list.length} 张截图 (${file.name || '剪贴板图片'})...`;
    try {
      const res = await recognizeScreenshotInBrowser(file, window.Tesseract, (msg) => {
        $('ocrStatus').textContent = `[${i + 1}/${list.length}] ${msg}`;
      });
      if (res.ok) {
        isDemoData = false;
        fillFormPayload(res.fields, true);
        if (inputSource === 'manual') inputSource = 'ocr';
        const suffix = res.partial ? '部分识别（请补全）' : '已识别 ✓';
        if (res.screen === 'sequence') {
          $('tagSeq').classList.add('done');
          $('tagSeq').textContent = `① 序列数据：${suffix}`;
        } else if (res.screen === 'social') {
          $('tagSoc').classList.add('done');
          $('tagSoc').textContent = `② 社交数据：${suffix}`;
        } else if (res.screen === 'titles') {
          $('tagTit').classList.add('done');
          $('tagTit').textContent = `③ 称号一览：${suffix}`;
        }
        if (res.autoFixes?.length) {
          partialWarnings.push(`已自动校准：${res.autoFixes.join('；')}`);
        }
        if (res.crossCheckWarnings?.length) {
          partialWarnings.push(res.crossCheckWarnings.join('；'));
        }
        if (res.partial && res.missingFields?.length) {
          partialWarnings.push(`第 ${i + 1} 张（${res.screen}）已填入识别成功的项，未识别出：${res.missingFields.join('、')}`);
        }
      } else {
        partialWarnings.push(`第 ${i + 1} 张图未识别到有效青绿数字，请确认是否为游戏内战绩截图或手动填写。`);
      }
    } catch (err) {
      partialWarnings.push(`第 ${i + 1} 张图识别异常：${err.message}`);
    }
  }
  $('ocrStatus').textContent = '截图识别完成，请快速核对青色高亮数字后点击「计算新六维」。';
  if (partialWarnings.length > 0) {
    showAlert('warn', partialWarnings.join('；'));
  }
  const p = readFormPayload();
  if (p.totalGames > 0 && p.trophies >= 0) {
    runCalculation();
  }
}

function encodeSharePayload(p) {
  const compact = [
    p.nickname || '好友',
    p.totalGames,
    p.wins,
    p.despairClears,
    p.ultimateClears,
    p.trophies,
    p.likes,
    ...DIM_KEYS.flatMap((k) => [p.dims[k].t1, p.dims[k].t2, p.dims[k].sp]),
  ];
  const json = JSON.stringify(compact);
  return btoa(unescape(encodeURIComponent(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeSharePayload(str) {
  try {
    const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
    const arr = JSON.parse(decodeURIComponent(escape(atob(b64))));
    if (!Array.isArray(arr) || arr.length < 25) return null;
    const dims = {};
    DIM_KEYS.forEach((k, idx) => {
      const base = 7 + idx * 3;
      dims[k] = { t1: arr[base], t2: arr[base + 1], sp: arr[base + 2] };
    });
    return {
      nickname: arr[0],
      totalGames: arr[1],
      wins: arr[2],
      despairClears: arr[3],
      ultimateClears: arr[4],
      trophies: arr[5],
      likes: arr[6],
      dims,
    };
  } catch {
    return null;
  }
}

function checkCompareHash() {
  const hash = window.location.hash || '';
  const m = hash.match(/compare=([A-Za-z0-9_-]+)/);
  if (!m) return;
  const decoded = decodeSharePayload(m[1]);
  if (!decoded) return;
  const evalFriend = evaluatePlayer(decoded, currentBaseline);
  if (evalFriend.ok) {
    compareResult = evalFriend;
    $('compareBanner').classList.add('show');
    $('compareBannerText').textContent = `已加载好友「${evalFriend.summary.nickname}」(评分 ${evalFriend.summary.skillRating}) 的六维，填入你的数据即可同图对比！`;
    $('legendCompare').style.display = 'flex';
    drawRadarChart($('radarCanvas'), currentResult, { mode: currentMode, compareResult });
  }
}

function bindEvents() {
  const dz = $('dropzone');
  const fi = $('fileInput');
  dz.addEventListener('click', () => fi.click());
  fi.addEventListener('change', (e) => handleImageFiles(e.target.files));
  dz.addEventListener('dragover', (e) => {
    e.preventDefault();
    dz.classList.add('dragover');
  });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('dragover');
    handleImageFiles(e.dataTransfer.files);
  });
  window.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items || [];
    const imgs = [];
    for (const item of items) {
      if (item.type.startsWith('image/')) imgs.push(item.getAsFile());
    }
    if (imgs.length > 0) handleImageFiles(imgs);
  });

  ['totalGames', 'wins', 'despairClears', 'ultimateClears', 'trophies', 'likes'].forEach((id) => {
    $(id).addEventListener('input', () => {
      isDemoData = false;
      if (inputSource === 'ocr') inputSource = 'ocr_edited';
      updateLivePreview();
    });
  });

  $('dimInputs').addEventListener('input', () => {
    isDemoData = false;
    if (inputSource === 'ocr') inputSource = 'ocr_edited';
  });

  $('btnGuide').addEventListener('click', () => {
    $('screenshotGuide').classList.toggle('show');
  });

  $('btnDemo').addEventListener('click', () => {
    inputSource = 'manual';
    isDemoData = true;
    fillFormPayload(DEMO_SAMPLE, false);
    runCalculation();
  });

  $('btnReset').addEventListener('click', () => {
    inputSource = 'manual';
    isDemoData = false;
    fillFormPayload({
      nickname: '',
      totalGames: '',
      wins: '',
      despairClears: 0,
      ultimateClears: 0,
      trophies: '',
      likes: 0,
      dims: Object.fromEntries(DIM_KEYS.map((k) => [k, { t1: 0, t2: 0, sp: 0 }])),
    });
    clearAlert();
  });

  $('consentCheck').addEventListener('change', () => {
    $('submitHint').textContent = $('consentCheck').checked
      ? '本次计算将同步匿名贡献 24 项纯数字，重复提交自动覆盖更新'
      : '仅在本地浏览器计算，不提交任何数据';
  });

  $('btnCalc').addEventListener('click', async () => {
    if ($('consentCheck').checked && !isDemoData) {
      await handleSubmitToCloud();
    } else {
      runCalculation();
      if (isDemoData) {
        showAlert('ok', '当前为示例数据预览，仅在本地计算，不会计入全服基准库。');
      }
    }
    if (window.innerWidth <= 960 && currentResult) {
      $('resultCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  $('tabComparable').addEventListener('click', () => {
    currentMode = 'comparable';
    $('tabComparable').classList.add('btn-primary');
    $('tabStyle').classList.remove('btn-primary');
    $('modeExplain').innerHTML =
      '<strong>综合可比六维</strong>：结合场均表现与高难含金量（杯数、胜率、高难占比），六边形越大代表高难综合表现越强，虚线(50)为中位参考。';
    if (currentResult) renderResult(currentResult);
  });

  $('tabStyle').addEventListener('click', () => {
    currentMode = 'style';
    $('tabStyle').classList.add('btn-primary');
    $('tabComparable').classList.remove('btn-primary');
    $('modeExplain').innerHTML =
      '<strong>风格偏科图</strong>：剥离游玩场次与难度高低，只看你个人在六个维度上的打法倾向——50 代表均衡，高于 50 是你最突出的打法侧重点，低于 50 是较少走的路线（例如固定车队不漏怪时「补救能力」偏低很正常）。';
    if (currentResult) renderResult(currentResult);
  });

  $('btnDownload').addEventListener('click', () => {
    if (!currentResult) return;
    const url = renderShareCardDataURL(currentResult, compareResult, currentMode);
    const a = document.createElement('a');
    a.href = url;
    a.download = `卫戍新六维-${currentResult.summary.nickname}.png`;
    a.click();
  });

  $('btnShareLink').addEventListener('click', async () => {
    if (!currentResult) return;
    const code = encodeSharePayload(currentResult.rawInput);
    const link = `${window.location.origin}${window.location.pathname}#compare=${code}`;
    try {
      await navigator.clipboard.writeText(link);
      showAlert('ok', '对比链接已复制到剪贴板！发给好友打开即可将两人的六维叠在同一张图上比较。');
    } catch {
      showAlert('ok', `对比链接：${link}`);
    }
  });

  $('btnClearCompare').addEventListener('click', () => {
    compareResult = null;
    $('compareBanner').classList.remove('show');
    $('legendCompare').style.display = 'none';
    history.replaceState(null, '', window.location.pathname);
    drawRadarChart($('radarCanvas'), currentResult, { mode: currentMode, compareResult: null });
    if (currentResult) renderResult(currentResult);
  });

  $('btnClearHistory').addEventListener('click', () => {
    localStorage.removeItem(HISTORY_KEY);
    renderHistoryList();
  });

  $('historyList').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const list = loadHistory();
    if (btn.dataset.hCompare !== undefined) {
      const item = list[Number(btn.dataset.hCompare)];
      if (!item?.rawInput) return;
      const evalHist = evaluatePlayer(item.rawInput, currentBaseline);
      if (evalHist.ok) {
        compareResult = evalHist;
        $('compareBanner').classList.add('show');
        $('compareBannerText').textContent = `正在对比历史快照：${item.dateStr} (${item.totalGames}局 · 评分 ${item.skillRating.toFixed(1)})`;
        $('legendCompare').style.display = 'flex';
        if (currentResult) renderResult(currentResult);
        else drawRadarChart($('radarCanvas'), null, { mode: currentMode, compareResult });
      }
    } else if (btn.dataset.hLoad !== undefined) {
      const item = list[Number(btn.dataset.hLoad)];
      if (!item?.rawInput) return;
      isDemoData = false;
      fillFormPayload(item.rawInput, false);
      runCalculation();
    } else if (btn.dataset.hDel !== undefined) {
      list.splice(Number(btn.dataset.hDel), 1);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
      renderHistoryList();
    }
  });
}

async function boot() {
  initDimInputs();
  bindEvents();
  renderHistoryList();
  drawRadarChart($('radarCanvas'), null, { mode: 'comparable' });
  await fetchBaseline();
  checkCompareHash();
}

boot();
