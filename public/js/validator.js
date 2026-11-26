/**
 * Shared validation gate for Stronghold Protocol (卫戍协议) stats.
 * Used by both frontend form/OCR cross-check and Cloudflare Workers /api/submit.
 * Returns exact { ok, code, message, warnings[] }.
 */

export const DIM_KEYS = ['covenant', 'rescue', 'equip', 'economy', 'manpower', 'boss'];

export const DIM_META = {
  covenant: {
    key: 'covenant',
    name: '盟约理解',
    t1: '坚实盟约',
    t2: '不朽盟约',
    sp: '百花齐放',
    spPositive: true,
  },
  rescue: {
    key: 'rescue',
    name: '补救能力',
    t1: '可靠后盾',
    t2: '力挽狂澜',
    sp: '救火队长',
    spPositive: true,
  },
  equip: {
    key: 'equip',
    name: '装备活用',
    t1: '有备无患',
    t2: '万事俱备',
    sp: '精挑细选',
    spPositive: true,
  },
  economy: {
    key: 'economy',
    name: '资金管理',
    t1: '一掷百金',
    t2: '挥金如土',
    sp: '富贵浮云',
    spPositive: false, // 反向整活成就，不计入正面资金管理分数
  },
  manpower: {
    key: 'manpower',
    name: '人力调度',
    t1: '汇聚人才',
    t2: '精英云集',
    sp: '孤胆先锋',
    spPositive: true,
  },
  boss: {
    key: 'boss',
    name: '领袖挑战',
    t1: '中流砥柱',
    t2: '绝对核心',
    sp: '幕后领袖',
    spPositive: true,
  },
};

function isNonNegInt(v) {
  return typeof v === 'number' && Number.isInteger(v) && Number.isFinite(v) && v >= 0;
}

export function normalizePayload(raw) {
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n) : NaN;
  };
  const dims = {};
  for (const k of DIM_KEYS) {
    const d = raw?.dims?.[k] || {};
    dims[k] = {
      t1: num(d.t1 ?? 0),
      t2: num(d.t2 ?? 0),
      sp: num(d.sp ?? 0),
    };
  }
  return {
    nickname: typeof raw?.nickname === 'string' ? raw.nickname.trim().slice(0, 24) : '',
    totalGames: num(raw?.totalGames),
    wins: num(raw?.wins),
    despairClears: num(raw?.despairClears ?? 0),
    ultimateClears: num(raw?.ultimateClears ?? 0),
    trophies: num(raw?.trophies),
    likes: num(raw?.likes ?? 0),
    dims,
  };
}

/**
 * Exact-state + exact-reason-code validator.
 * Blocks impossible / garbage submissions before entering D1 database.
 */
export function validateStats(raw) {
  const data = normalizePayload(raw);
  const warnings = [];

  if (!isNonNegInt(data.totalGames) || data.totalGames < 1 || data.totalGames > 50000) {
    return {
      ok: false,
      code: 'ERR_INVALID_GAMES',
      message: '总模拟数必须是 1 ~ 50000 之间的整数',
      warnings,
    };
  }

  const coreFields = [
    ['wins', data.wins],
    ['despairClears', data.despairClears],
    ['ultimateClears', data.ultimateClears],
    ['trophies', data.trophies],
    ['likes', data.likes],
  ];
  for (const [name, val] of coreFields) {
    if (!isNonNegInt(val)) {
      return {
        ok: false,
        code: 'ERR_NEGATIVE_VALUE',
        message: `字段 ${name} 必须是非负整数`,
        warnings,
      };
    }
  }

  if (data.wins > data.totalGames) {
    return {
      ok: false,
      code: 'ERR_WINS_EXCEED_GAMES',
      message: `成功卫戍 (${data.wins}) 不能超过总模拟数 (${data.totalGames})`,
      warnings,
    };
  }

  if (data.despairClears + data.ultimateClears > data.wins) {
    return {
      ok: false,
      code: 'ERR_HIGH_DIFF_EXCEED_WINS',
      message: `绝境突破 + 终极突破 (${data.despairClears + data.ultimateClears}) 不能超过成功卫戍 (${data.wins})`,
      warnings,
    };
  }

  // 绝境隐藏单局最高约 7 杯，留余量到 9 以兼容特殊加成但拦截刷子
  if (data.trophies > data.totalGames * 9) {
    return {
      ok: false,
      code: 'ERR_TROPHIES_OUT_OF_RANGE',
      message: `已获奖杯 (${data.trophies}) 超过总模拟数合理上限 (${data.totalGames * 9})`,
      warnings,
    };
  }

  if (data.likes > data.totalGames * 6) {
    return {
      ok: false,
      code: 'ERR_LIKES_OUT_OF_RANGE',
      message: `已获赞 (${data.likes}) 超过总模拟数合理上限 (${data.totalGames * 6})`,
      warnings,
    };
  }

  for (const k of DIM_KEYS) {
    const d = data.dims[k];
    const meta = DIM_META[k];
    if (!isNonNegInt(d.t1) || !isNonNegInt(d.t2) || !isNonNegInt(d.sp)) {
      return {
        ok: false,
        code: 'ERR_NEGATIVE_VALUE',
        message: `${meta.name} 的称号次数必须是非负整数`,
        warnings,
      };
    }
    if (d.t1 + d.t2 > data.totalGames) {
      return {
        ok: false,
        code: 'ERR_TITLE_EXCEED_GAMES',
        message: `${meta.name} 的常规称号之和 (${d.t1 + d.t2}) 不能超过总模拟数 (${data.totalGames})`,
        warnings,
      };
    }
    if (d.sp > data.totalGames) {
      return {
        ok: false,
        code: 'ERR_SPECIAL_EXCEED_GAMES',
        message: `特殊称号「${meta.sp}」(${d.sp}) 不能超过总模拟数 (${data.totalGames})`,
        warnings,
      };
    }
  }

  // 非阻塞提醒
  if (data.totalGames < 10) {
    warnings.push('总模拟数少于 10 局，系统已自动启用贝叶斯小样本收缩（分数会向全服中位数靠拢）。');
  }
  if (data.trophies === 0 && data.wins > 0) {
    warnings.push('已获奖杯为 0 但存在胜场，请确认是否漏填了「已获奖杯」。');
  }

  return {
    ok: true,
    code: 'OK',
    message: '校验通过',
    warnings,
    data,
  };
}
