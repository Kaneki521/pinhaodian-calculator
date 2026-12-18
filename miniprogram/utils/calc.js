/**
 * 拼好电计算器 · 核心计算（纯 JS，无平台 API）
 *
 * 优惠券模型（多券种券包）：
 *   coupons: [{ threshold, cut, qty }]  每种券：满 threshold 减 cut，持有 qty 张
 *   splitMode:
 *     'single' 单笔结算 —— 一单只能核销 1 张券，选减免最大的可用券
 *     'split'  可拆单结算 —— 金额可拆成多单，每单达到门槛用 1 张券，
 *              按「各单门槛之和 ≤ 总金额」约束做有界背包，求总减免最大组合
 */

const DEFAULTS = {
  preset: 'su7',
  battery: '73',
  socFrom: '20',
  socTo: '100',
  loss: '8',
  priceMode: 'combined',
  price: '0.6898',
  elecPrice: '0.2898',
  serviceFee: '0.4',
  couponOn: false,
  splitMode: 'single',
  consumption: '13',
  roundTenth: false
};

// 常用配置：新一代小米 SU7 标准版电池容量（官方参数配置表）
const PRESETS = {
  su7: { name: '新一代 SU7 标准版', battery: 73 },
  custom: { name: '自定义', battery: null }
};

// 券包上限
const MAX_COUPON_TYPES = 8;
const MAX_COUPON_QTY = 50;
const MAX_QTY_PER_TYPE = 99;

function trimNum(n) {
  return isFinite(n) ? String(Number(n.toFixed(4))) : '0';
}

function money(n) {
  return n.toFixed(2);
}

function unit(n) {
  return n.toFixed(4);
}

function str(raw, key) {
  const v = raw[key];
  if (v === undefined || v === null) return '';
  return String(v).trim();
}

// 单笔结算：一单只能核销 1 张券 → 选减免最大的可用券（同减免取门槛低者）
function optimizeSingle(gross, coupons) {
  let best = null;
  coupons.forEach(c => {
    if (c.qty >= 1 && gross + 1e-9 >= c.threshold) {
      if (!best || c.cut > best.cut + 1e-9 ||
        (Math.abs(c.cut - best.cut) <= 1e-9 && c.threshold < best.threshold)) {
        best = c;
      }
    }
  });
  if (!best) return { usedList: [], usedCount: 0, discount: 0 };
  return {
    usedList: [{ threshold: best.threshold, cut: best.cut, qty: 1 }],
    usedCount: 1,
    discount: Math.min(best.cut, gross)
  };
}

// 可拆单结算：有界背包（以分为单位），求总减免最大组合，并回溯各券使用张数
function optimizeSplit(gross, coupons) {
  const cap = Math.floor(gross * 100 + 1e-6);
  if (cap <= 0) return { usedList: [], usedCount: 0, discount: 0 };

  let prev = new Int32Array(cap + 1);
  const stages = [];
  coupons.forEach(cp => {
    const w = Math.round(cp.threshold * 100);
    const v = Math.round(cp.cut * 100);
    const qMax = w > 0 ? Math.min(cp.qty, Math.floor(cap / w)) : 0;
    const cur = new Int32Array(cap + 1);
    cur.set(prev);
    const ch = new Uint8Array(cap + 1);
    if (qMax > 0) {
      for (let c = w; c <= cap; c++) {
        const maxK = Math.min(qMax, Math.floor(c / w));
        let bestVal = prev[c];
        let bestK = 0;
        for (let k = 1; k <= maxK; k++) {
          const val = prev[c - k * w] + k * v;
          if (val > bestVal) {
            bestVal = val;
            bestK = k;
          }
        }
        cur[c] = bestVal;
        ch[c] = bestK;
      }
    }
    prev = cur;
    stages.push({ w, v, threshold: cp.threshold, cut: cp.cut, ch });
  });

  // 回溯最优组合
  let rem = cap;
  const usedList = [];
  for (let s = stages.length - 1; s >= 0; s--) {
    const st = stages[s];
    const k = st.ch[rem];
    if (k > 0) {
      usedList.unshift({ threshold: st.threshold, cut: st.cut, qty: k });
      rem -= k * st.w;
    }
  }
  const usedCount = usedList.reduce((sum, item) => sum + item.qty, 0);
  const discount = prev[cap] / 100;
  return { usedList, usedCount, discount: Math.min(discount, gross) };
}

// 仅求最大抵扣（用于折线图各目标电量点，无需回溯）；二进制拆分 + 一维 0/1 背包
function maxDiscountCents(capCents, coupons) {
  if (capCents <= 0) return 0;
  const items = [];
  coupons.forEach(c => {
    let remain = c.qty;
    let block = 1;
    while (remain > 0) {
      const take = Math.min(block, remain);
      items.push({
        w: Math.round(c.threshold * 100) * take,
        v: Math.round(c.cut * 100) * take
      });
      remain -= take;
      block <<= 1;
    }
  });
  const dp = new Int32Array(capCents + 1);
  items.forEach(it => {
    if (it.w > capCents) return;
    for (let c = capCents; c >= it.w; c--) {
      const cand = dp[c - it.w] + it.v;
      if (cand > dp[c]) dp[c] = cand;
    }
  });
  return dp[capCents];
}

function discountAtAmount(gross, coupons, splitMode) {
  if (gross <= 0 || !coupons.length) return 0;
  if (splitMode !== 'split') {
    let best = 0;
    coupons.forEach(c => {
      if (c.qty >= 1 && gross + 1e-9 >= c.threshold) best = Math.max(best, c.cut);
    });
    return Math.min(best, gross);
  }
  const cap = Math.floor(gross * 100 + 1e-6);
  return Math.min(maxDiscountCents(cap, coupons) / 100, gross);
}

/**
 * 校验并计算。raw 中的券包为 coupons: [{threshold, cut, qty}]（字符串或数字）
 * 返回 { missing: [], errors: [], data: null | {...} }
 */
function computeCost(raw) {
  const couponOn = !!raw.couponOn;
  const splitMode = raw.splitMode === 'split' ? 'split' : 'single';
  const roundTenth = !!raw.roundTenth;
  const isSplit = raw.priceMode === 'split';

  const v = {
    battery: str(raw, 'battery'),
    socFrom: str(raw, 'socFrom'),
    socTo: str(raw, 'socTo'),
    loss: str(raw, 'loss'),
    consumption: str(raw, 'consumption'),
    price: str(raw, 'price'),
    elecPrice: str(raw, 'elecPrice'),
    serviceFee: str(raw, 'serviceFee')
  };
  const rawCoupons = Array.isArray(raw.coupons) ? raw.coupons : [];

  // 1) 缺失字段
  const missing = [];
  const need = (val, label) => {
    if (val === '') missing.push(label);
  };
  need(v.battery, '电池总度数');
  need(v.socFrom, '当前电量');
  need(v.socTo, '充到电量');
  need(v.loss, '充电损耗');
  if (isSplit) {
    need(v.elecPrice, '电费');
    need(v.serviceFee, '服务费');
  } else {
    need(v.price, '电价');
  }
  need(v.consumption, '百公里电耗');

  if (couponOn) {
    if (rawCoupons.length === 0) {
      missing.push('优惠券（请先添加至少一张，或关闭「使用优惠券」）');
    } else {
      rawCoupons.forEach((c, i) => {
        const item = (c && typeof c === 'object') ? c : {};
        need(str(item, 'threshold'), '第 ' + (i + 1) + ' 张券的满额');
        need(str(item, 'cut'), '第 ' + (i + 1) + ' 张券的减免金额');
        need(str(item, 'qty'), '第 ' + (i + 1) + ' 张券的持有张数');
      });
    }
  }
  if (missing.length) return { missing, errors: [], data: null };

  const battery = parseFloat(v.battery);
  const socFrom = parseFloat(v.socFrom);
  const socTo = parseFloat(v.socTo);
  const lossPct = parseFloat(v.loss);
  const consumption = parseFloat(v.consumption);
  const elecP = isSplit ? parseFloat(v.elecPrice) : 0;
  const serviceP = isSplit ? parseFloat(v.serviceFee) : 0;
  const price = isSplit ? elecP + serviceP : parseFloat(v.price);

  const couponList = couponOn ? rawCoupons.map((c, i) => ({
    index: i,
    threshold: parseFloat(str(c, 'threshold')),
    cut: parseFloat(str(c, 'cut')),
    qty: parseFloat(str(c, 'qty'))
  })) : [];

  // 2) 数值合法性
  const errors = [];
  if (!(battery > 0)) errors.push('电池总度数需大于 0');
  if (socFrom < 0 || socFrom > 100) errors.push('当前电量需在 0% ~ 100% 之间');
  if (socTo < 0 || socTo > 100) errors.push('充到电量需在 0% ~ 100% 之间');
  if (socFrom >= 0 && socFrom <= 100 && socTo >= 0 && socTo <= 100 && socTo <= socFrom) {
    errors.push('充到电量需大于当前电量');
  }
  if (lossPct < 0 || lossPct >= 100) errors.push('充电损耗需在 0% ~ 99.9% 之间');
  if (isSplit) {
    if (elecP < 0 || serviceP < 0) errors.push('电费和服务费不能为负数');
  } else if (price < 0) {
    errors.push('电价不能为负数');
  }
  if (consumption < 0) errors.push('百公里电耗不能为负数');

  if (couponOn) {
    if (couponList.length > MAX_COUPON_TYPES) {
      errors.push('最多添加 ' + MAX_COUPON_TYPES + ' 种优惠券');
    }
    let totalQty = 0;
    couponList.forEach(c => {
      const name = '第 ' + (c.index + 1) + ' 张券（满 ' +
        (isFinite(c.threshold) ? trimNum(c.threshold) : '?') + ' 减 ' +
        (isFinite(c.cut) ? trimNum(c.cut) : '?') + '）';
      if (!(c.threshold > 0)) errors.push(name + '满额需大于 0');
      if (!(c.cut > 0)) errors.push(name + '减免金额需大于 0');
      if (c.threshold > 0 && c.cut > c.threshold + 1e-9) errors.push(name + '减免金额不能大于满额');
      if (!(c.qty >= 1) || Math.abs(c.qty - Math.round(c.qty)) > 1e-9) {
        errors.push(name + '持有张数需为大于 0 的整数');
      } else if (c.qty > MAX_QTY_PER_TYPE) {
        errors.push(name + '持有张数不能超过 ' + MAX_QTY_PER_TYPE);
      } else {
        totalQty += Math.round(c.qty);
      }
    });
    if (totalQty > MAX_COUPON_QTY) {
      errors.push('券包总张数不能超过 ' + MAX_COUPON_QTY + ' 张');
    }
  }
  if (errors.length) return { missing: [], errors, data: null };

  // 3) 计算
  const deltaPct = socTo - socFrom;
  const addedKWh = (battery * deltaPct) / 100; // 电池实际充入度数
  const lossRate = lossPct / 100;
  const chargedKWh = addedKWh / (1 - lossRate); // 桩端计量度数
  const lossKWh = chargedKWh - addedKWh; // 损耗掉的度数
  const billedKWh = roundTenth ? Math.ceil(chargedKWh * 10 - 1e-9) / 10 : chargedKWh;

  const grossCost = billedKWh * price; // 充电所需金额（用券前）

  const numericCoupons = couponOn
    ? couponList.map(c => ({ threshold: c.threshold, cut: c.cut, qty: Math.round(c.qty) }))
    : [];
  const couponValid = couponOn;

  let usedList = [];
  let usedCount = 0;
  let discount = 0;
  let thresholdTotal = 0;
  let leftover = 0;
  if (couponValid) {
    const opt = splitMode === 'split'
      ? optimizeSplit(grossCost, numericCoupons)
      : optimizeSingle(grossCost, numericCoupons);
    usedList = opt.usedList;
    usedCount = opt.usedCount;
    discount = Math.min(opt.discount, grossCost);
    thresholdTotal = usedList.reduce((sum, u) => sum + u.threshold * u.qty, 0);
    leftover = Math.max(0, grossCost - thresholdTotal);
  }
  const netCost = grossCost - discount;
  const eligible = discount > 0;
  const heldTotal = numericCoupons.reduce((sum, c) => sum + c.qty, 0);

  const perKWhRaw = price; // 用券前电单价（按计费度数）
  const netPerKWh = billedKWh > 0 ? netCost / billedKWh : 0;
  const costPer100 = addedKWh > 0 ? (consumption * grossCost) / addedKWh : 0;
  const netCostPer100 = addedKWh > 0 ? (consumption * netCost) / addedKWh : 0;
  const costPerKm = costPer100 / 100;
  const netCostPerKm = netCostPer100 / 100;
  const addedRange = consumption > 0 ? (addedKWh / consumption) * 100 : null;

  // 折线：实付金额随充到电量变化（优惠券门槛形成阶梯）
  const labels = [];
  const trendGross = [];
  const trendNet = [];
  const startPct = Math.floor(socFrom) + 1;
  for (let p = startPct; p <= 100; p++) {
    const added = (battery * (p - socFrom)) / 100;
    const charged = added / (1 - lossRate);
    const billed = roundTenth ? Math.ceil(charged * 10 - 1e-9) / 10 : charged;
    const g = billed * price;
    const disc = couponValid ? discountAtAmount(g, numericCoupons, splitMode) : 0;
    labels.push(p + '%');
    trendGross.push(g);
    trendNet.push(g - disc);
  }

  return {
    missing: [],
    errors: [],
    data: {
      battery,
      socFrom,
      socTo,
      lossPct,
      consumption,
      isSplit,
      elecP,
      serviceP,
      price,
      roundTenth,
      deltaPct,
      addedKWh,
      lossKWh,
      chargedKWh,
      billedKWh,
      roundDiff: billedKWh - chargedKWh,
      grossCost,
      couponOn,
      couponValid,
      splitMode,
      coupons: numericCoupons,
      heldTotal,
      usedList,
      usedCount,
      discount,
      thresholdTotal,
      leftover,
      netCost,
      eligible,
      perKWhRaw,
      netPerKWh,
      costPer100,
      netCostPer100,
      costPerKm,
      netCostPerKm,
      addedRange,
      trend: {
        labels,
        gross: trendGross,
        net: trendNet
      }
    }
  };
}

module.exports = {
  DEFAULTS,
  PRESETS,
  computeCost,
  trimNum,
  money,
  unit,
  MAX_COUPON_TYPES,
  MAX_COUPON_QTY,
  MAX_QTY_PER_TYPE
};
