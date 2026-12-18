const {
  DEFAULTS,
  PRESETS,
  computeCost,
  trimNum,
  money,
  unit,
  MAX_COUPON_TYPES,
  MAX_COUPON_QTY,
  MAX_QTY_PER_TYPE
} = require('../../utils/calc.js');

const KEY_STATE = 'phd_state';
const KEY_PRESETS = 'phd_custom_presets';
const KEY_RECORDS = 'phd_records';
const KEY_THEME = 'phd_theme';

const THEME_PAGE_STYLE = {
  light: 'background-color:#f1f5f9;color:#0f172a;',
  dark: 'background-color:#0b1220;color:#e2e8f0;'
};

function getSystemTheme() {
  try {
    if (wx.getAppBaseInfo) {
      const info = wx.getAppBaseInfo();
      if (info && (info.theme === 'dark' || info.theme === 'light')) return info.theme;
    }
  } catch (e) {}
  try {
    const sys = wx.getSystemInfoSync();
    if (sys && sys.theme === 'dark') return 'dark';
  } catch (e) {}
  return 'light';
}

function storageGet(key, fallback) {
  try {
    const v = wx.getStorageSync(key);
    return (v === '' || v === undefined || v === null) ? fallback : v;
  } catch (e) {
    return fallback;
  }
}

function storageSet(key, val) {
  try {
    wx.setStorageSync(key, val);
  } catch (e) {
    // 存储失败不影响当前计算
  }
}

function toast(title) {
  wx.showToast({ title: String(title).slice(0, 30), icon: 'none', duration: 2000 });
}

function clampInt(v) {
  const n = parseFloat(v);
  if (isNaN(n)) return 0;
  return Math.min(100, Math.max(0, Math.round(n)));
}

function pad2(n) {
  return n < 10 ? '0' + n : '' + n;
}

function formatTime(d) {
  return d.getFullYear() + '/' + pad2(d.getMonth() + 1) + '/' + pad2(d.getDate()) + ' ' +
    pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}

function makeId(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
}

// 券包行（页面编辑态，含失焦标红标记）
function makeCouponRow(c) {
  const src = (c && typeof c === 'object') ? c : {};
  const strOr = (v, dv) => (v === undefined || v === null) ? dv : String(v);
  return {
    id: src.id ? String(src.id) : makeId('cp'),
    threshold: strOr(src.threshold, ''),
    cut: strOr(src.cut, ''),
    qty: (src.qty === undefined || src.qty === null || src.qty === '') ? '1' : String(src.qty),
    errThreshold: false,
    errCut: false,
    errQty: false
  };
}

function normalizeCoupons(list) {
  const arr = Array.isArray(list) ? list : [];
  return arr.slice(0, MAX_COUPON_TYPES + 2).map(c => makeCouponRow((c && typeof c === 'object') ? c : {}));
}

// 分享参数（短 key，避免依赖 base64）
function encodeCoupons(coupons) {
  return (coupons || []).map(c => c.threshold + '-' + c.cut + 'x' + c.qty).join(',');
}

function decodeCoupons(str) {
  const out = [];
  if (!str) return out;
  String(str).split(',').forEach(part => {
    const m = part.trim().match(/^([0-9.]+)-([0-9.]+)x([0-9]+)$/);
    if (m) out.push({ threshold: m[1], cut: m[2], qty: m[3] });
  });
  return out;
}

function buildShareQuery(form) {
  const map = {
    p: form.preset || 'su7',
    b: form.battery,
    sf: form.socFrom,
    st: form.socTo,
    l: form.loss,
    pm: form.priceMode,
    pr: form.price,
    ep: form.elecPrice,
    sp: form.serviceFee,
    co: form.couponOn ? '1' : '0',
    sm: form.splitMode === 'split' ? 'split' : 'single',
    cp: encodeCoupons(form.coupons),
    cs: form.consumption,
    rd: form.roundTenth ? '1' : '0'
  };
  return Object.keys(map).map(k => k + '=' + encodeURIComponent(map[k])).join('&');
}

function parseShare(options) {
  if (!options || options.b === undefined || options.b === '') return null;
  const pick = (key, fallback) => (options[key] === undefined || options[key] === '') ? fallback : String(options[key]);
  return {
    preset: pick('p', DEFAULTS.preset),
    battery: String(options.b),
    socFrom: pick('sf', DEFAULTS.socFrom),
    socTo: pick('st', DEFAULTS.socTo),
    loss: pick('l', DEFAULTS.loss),
    priceMode: options.pm === 'split' ? 'split' : 'combined',
    price: pick('pr', DEFAULTS.price),
    elecPrice: pick('ep', DEFAULTS.elecPrice),
    serviceFee: pick('sp', DEFAULTS.serviceFee),
    couponOn: String(options.co) === '1',
    splitMode: options.sm === 'split' ? 'split' : 'single',
    coupons: decodeCoupons(options.cp),
    consumption: pick('cs', DEFAULTS.consumption),
    roundTenth: String(options.rd) === '1'
  };
}

function csvCell(v) {
  const s = (v === null || v === undefined) ? '' : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function normalizeForm(source) {
  const src = (source && typeof source === 'object') ? source : {};
  const out = {};
  Object.keys(DEFAULTS).forEach(k => {
    const dv = DEFAULTS[k];
    const val = src[k];
    if (typeof dv === 'boolean') out[k] = !!val;
    else out[k] = (val === undefined || val === null) ? dv : String(val);
  });
  if (out.priceMode !== 'split') out.priceMode = 'combined';
  if (out.splitMode !== 'split') out.splitMode = 'single';

  // 券包：新格式 coupons[]；兼容旧版本单券字段 threshold/cut/count
  let coupons = normalizeCoupons(src.coupons);
  if (!Array.isArray(src.coupons) && src.couponOn && src.threshold !== undefined && src.cut !== undefined) {
    coupons = [makeCouponRow({ threshold: src.threshold, cut: src.cut, qty: src.count || '1' })];
  }
  out.coupons = coupons;
  return out;
}

Page({
  data: Object.assign({}, DEFAULTS, {
    myPresetName: '',
    sliderFrom: 20,
    sliderTo: 100,
    priceSumText: '0.6898',
    coupons: [],
    presetButtons: [],
    invalid: {},

    themeMode: 'auto',
    isDark: false,
    themeClass: 'theme-light',
    pageStyle: THEME_PAGE_STYLE.light,

    noticeMode: '',
    noticeTitle: '',
    noticeText: '',

    summaryItems: [],
    energyCards: [],
    netCostText: '',
    grossCostText: '',
    couponTag: '',
    couponTagClass: 'tag-muted',
    feeMetrics: [],
    roundNote: '',

    hasCompare: false,
    compareColTitle: '使用优惠券',
    compareRows: [],
    compareEmptyText: '',

    adviceItems: [],

    recordsView: [],
    recordsCountText: '',
    hasRecords: false
  }),

  onLoad(options) {
    this.customPresets = storageGet(KEY_PRESETS, []);
    if (!Array.isArray(this.customPresets)) this.customPresets = [];
    this.records = storageGet(KEY_RECORDS, []);
    if (!Array.isArray(this.records)) this.records = [];
    this._lastResult = null;
    this._lastData = null;

    const saved = storageGet(KEY_STATE, null);
    let source = Object.assign({}, DEFAULTS, (saved && typeof saved === 'object') ? saved : {});
    const shared = parseShare(options);
    if (shared) source = Object.assign({}, DEFAULTS, shared);

    const form = normalizeForm(source);
    form.preset = this.resolvePresetKey(form.preset, parseFloat(form.battery));
    form.invalid = {};
    form.myPresetName = '';

    // 主题：默认跟随系统；可手动切浅色 / 深色并持久化
    let themeMode = storageGet(KEY_THEME, 'auto');
    if (themeMode !== 'light' && themeMode !== 'dark' && themeMode !== 'auto') themeMode = 'auto';
    this.themeMode = themeMode;
    this.systemTheme = getSystemTheme();
    const isDark = themeMode === 'dark' || (themeMode === 'auto' && this.systemTheme === 'dark');
    form.themeMode = themeMode;
    form.isDark = isDark;
    form.themeClass = isDark ? 'theme-dark' : 'theme-light';
    form.pageStyle = isDark ? THEME_PAGE_STYLE.dark : THEME_PAGE_STYLE.light;

    // 监听系统深浅色变化（自动模式下生效）
    this._themeHandler = res => {
      this.systemTheme = (res && res.theme === 'dark') ? 'dark' : 'light';
      if (this.themeMode === 'auto') this.applyTheme();
    };
    if (wx.onThemeChange) wx.onThemeChange(this._themeHandler);

    this.setData(form, () => {
      this.renderPresets();
      this.refreshRecords();
      this.applyTheme();
      this.recalc();
    });
  },

  onUnload() {
    if (wx.offThemeChange && this._themeHandler) {
      try { wx.offThemeChange(this._themeHandler); } catch (e) {}
    }
  },

  // ---------- 主题 ----------
  onThemeMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (mode !== 'auto' && mode !== 'light' && mode !== 'dark') return;
    if (mode === this.themeMode) return;
    this.themeMode = mode;
    storageSet(KEY_THEME, mode);
    this.applyTheme();
  },

  applyTheme() {
    const isDark = this.themeMode === 'dark' || (this.themeMode === 'auto' && this.systemTheme === 'dark');
    this.setData({
      themeMode: this.themeMode,
      isDark,
      themeClass: isDark ? 'theme-dark' : 'theme-light',
      pageStyle: isDark ? THEME_PAGE_STYLE.dark : THEME_PAGE_STYLE.light
    }, () => {
      if (this._lastData) this.drawCharts(this._lastData);
    });
    try {
      wx.setNavigationBarColor({
        frontColor: isDark ? '#ffffff' : '#000000',
        backgroundColor: isDark ? '#0b1220' : '#ffffff',
        animation: false,
        fail: () => {}
      });
    } catch (e) {}
  },

  onShareAppMessage() {
    return {
      title: '拼好电计算器｜算算这单充电能省多少',
      path: '/pages/index/index?' + buildShareQuery(this.getForm())
    };
  },

  onShareTimeline() {
    return {
      title: '拼好电计算器｜充电满减电费计算',
      query: buildShareQuery(this.getForm())
    };
  },

  // ---------- 表单读取 ----------
  getForm() {
    const d = this.data;
    return {
      preset: d.preset,
      battery: d.battery,
      socFrom: d.socFrom,
      socTo: d.socTo,
      loss: d.loss,
      priceMode: d.priceMode,
      price: d.price,
      elecPrice: d.elecPrice,
      serviceFee: d.serviceFee,
      couponOn: !!d.couponOn,
      splitMode: d.splitMode === 'split' ? 'split' : 'single',
      coupons: (d.coupons || []).map(c => ({ threshold: c.threshold, cut: c.cut, qty: c.qty })),
      consumption: d.consumption,
      roundTenth: !!d.roundTenth
    };
  },

  // ---------- 常用配置 ----------
  getPresetDef(key) {
    if (PRESETS[key]) return PRESETS[key];
    const cp = this.customPresets.find(p => 'my:' + p.id === key);
    return cp ? { name: cp.name, battery: cp.battery } : null;
  },

  getPresetLabel() {
    const key = this.data.preset;
    if (key === 'custom') return '自定义';
    const def = this.getPresetDef(key);
    return def ? def.name : '自定义';
  },

  matchPresetByBattery(v) {
    if (Math.abs(PRESETS.su7.battery - v) < 1e-9) return 'su7';
    const cp = this.customPresets.find(p => Math.abs(p.battery - v) < 1e-9);
    return cp ? 'my:' + cp.id : 'custom';
  },

  resolvePresetKey(pref, batteryVal) {
    if (pref && pref !== 'custom') {
      const def = this.getPresetDef(pref);
      if (def && (def.battery === null || Math.abs(def.battery - batteryVal) < 1e-9)) return pref;
    }
    if (!isNaN(batteryVal)) return this.matchPresetByBattery(batteryVal);
    return 'custom';
  },

  renderPresets() {
    const activeKey = this.data.preset;
    const items = [
      { key: 'su7', name: '新一代 SU7 标准版', sub: '73 kWh · 磷酸铁锂' },
      { key: 'custom', name: '自定义', sub: '手动输入电池度数' }
    ];
    this.customPresets.forEach(p => {
      items.push({
        key: 'my:' + p.id,
        name: p.name,
        sub: trimNum(p.battery) + ' kWh · 我的车型',
        removable: true,
        id: p.id
      });
    });
    items.forEach(it => { it.active = it.key === activeKey; });
    this.setData({ presetButtons: items });
  },

  onPresetTap(e) {
    const key = e.currentTarget.dataset.key;
    const def = this.getPresetDef(key);
    if (!def) return;
    const patch = { preset: key };
    if (def.battery !== null) {
      patch.battery = String(def.battery);
      patch['invalid.battery'] = false;
    }
    this.setData(patch, () => {
      this.renderPresets();
      this.recalc();
    });
  },

  syncPresetByBattery() {
    const raw = String(this.data.battery).trim();
    const v = parseFloat(raw);
    const matched = (raw !== '' && !isNaN(v)) ? this.matchPresetByBattery(v) : 'custom';
    if (matched !== this.data.preset) {
      this.setData({ preset: matched });
    }
    this.renderPresets();
  },

  onBatteryInput(e) {
    this.setData({ battery: e.detail.value, 'invalid.battery': false }, () => {
      this.syncPresetByBattery();
      this.recalc();
    });
  },

  onMyPresetNameInput(e) {
    this.setData({ myPresetName: e.detail.value });
  },

  onSavePreset() {
    const battery = parseFloat(this.data.battery);
    if (!(battery > 0)) {
      toast('请先填写有效的电池总度数');
      return;
    }
    if (this.customPresets.length >= 6) {
      toast('最多保存 6 个自定义车型');
      return;
    }
    const rawName = String(this.data.myPresetName || '').trim();
    const name = (rawName || ('我的车型 ' + trimNum(battery) + ' kWh')).slice(0, 20);
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    this.customPresets.push({ id, name, battery });
    storageSet(KEY_PRESETS, this.customPresets);
    this.setData({ preset: 'my:' + id, myPresetName: '' }, () => {
      this.renderPresets();
      this.recalc();
      toast('已保存为「' + name + '」');
    });
  },

  onRemovePreset(e) {
    const id = e.currentTarget.dataset.id;
    this.customPresets = this.customPresets.filter(p => p.id !== id);
    storageSet(KEY_PRESETS, this.customPresets);
    const patch = {};
    if (this.data.preset === 'my:' + id) patch.preset = 'custom';
    this.setData(patch, () => {
      this.renderPresets();
      this.recalc();
      toast('已删除该自定义配置');
    });
  },

  // ---------- 普通输入事件 ----------
  onFieldInput(e) {
    const field = e.currentTarget.dataset.field;
    const patch = {};
    patch[field] = e.detail.value;
    patch['invalid.' + field] = false;
    this.setData(patch, () => this.recalc());
  },

  onFieldBlur(e) {
    const field = e.currentTarget.dataset.field;
    const v = String(e.detail.value || '').trim();
    if (v === '') {
      const patch = {};
      patch['invalid.' + field] = true;
      this.setData(patch);
    }
  },

  onFromSlider(e) {
    this.setData({ socFrom: String(e.detail.value), 'invalid.socFrom': false }, () => this.recalc());
  },

  onToSlider(e) {
    this.setData({ socTo: String(e.detail.value), 'invalid.socTo': false }, () => this.recalc());
  },

  onLossQuick(e) {
    this.setData({ loss: String(e.currentTarget.dataset.value), 'invalid.loss': false }, () => this.recalc());
  },

  onElecQuick(e) {
    this.setData({ elecPrice: String(e.currentTarget.dataset.value), 'invalid.elecPrice': false }, () => this.recalc());
  },

  onPriceMode(e) {
    const mode = e.currentTarget.dataset.mode === 'split' ? 'split' : 'combined';
    if (mode === this.data.priceMode) return;
    this.setData({ priceMode: mode }, () => this.recalc());
  },

  onRoundSwitch(e) {
    this.setData({ roundTenth: !!e.detail.value }, () => this.recalc());
  },

  // ---------- 优惠券：券包与结算方式 ----------
  onCouponSwitch(e) {
    const on = !!e.detail.value;
    this.setData({ couponOn: on }, () => {
      this.recalc();
      if (on && this.data.coupons.length === 0) {
        toast('券包为空，请在下方点击快捷按钮添加优惠券');
      }
    });
  },

  onSplitMode(e) {
    const mode = e.currentTarget.dataset.mode === 'split' ? 'split' : 'single';
    if (mode === this.data.splitMode) return;
    this.setData({ splitMode: mode }, () => this.recalc());
  },

  addCoupon(threshold, cut) {
    const list = this.data.coupons.slice();
    const t = String(threshold);
    const c = String(cut);
    let found = -1;
    list.forEach((item, i) => {
      if (found < 0 &&
        Math.abs(parseFloat(item.threshold) - parseFloat(t)) < 1e-9 &&
        Math.abs(parseFloat(item.cut) - parseFloat(c)) < 1e-9) {
        found = i;
      }
    });
    if (found >= 0) {
      const curQty = parseInt(list[found].qty, 10);
      const nextQty = (isNaN(curQty) || curQty < 1) ? 1 : curQty + 1;
      if (nextQty > MAX_QTY_PER_TYPE) {
        toast('单种券最多 ' + MAX_QTY_PER_TYPE + ' 张');
        return;
      }
      const patch = { couponOn: true };
      patch['coupons[' + found + '].qty'] = String(nextQty);
      this.setData(patch, () => this.recalc());
    } else {
      if (list.length >= MAX_COUPON_TYPES) {
        toast('最多添加 ' + MAX_COUPON_TYPES + ' 种优惠券');
        return;
      }
      list.push(makeCouponRow({ threshold: t, cut: c, qty: '1' }));
      this.setData({ coupons: list, couponOn: true }, () => this.recalc());
    }
    toast('已添加「满 ' + trimNum(parseFloat(t)) + ' 减 ' + trimNum(parseFloat(c)) + '」');
  },

  onAddCoupon1615() {
    this.addCoupon(16, 15);
  },

  onAddCoupon102() {
    this.addCoupon(10, 2);
  },

  onAddCouponCustom() {
    const list = this.data.coupons.slice();
    if (list.length >= MAX_COUPON_TYPES) {
      toast('最多添加 ' + MAX_COUPON_TYPES + ' 种优惠券');
      return;
    }
    list.push(makeCouponRow({ threshold: '20', cut: '5', qty: '1' }));
    this.setData({ coupons: list, couponOn: true }, () => {
      this.recalc();
      toast('已添加自定义券，可修改满/减金额与张数');
    });
  },

  onRemoveCoupon(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const list = this.data.coupons.slice();
    if (!list[idx]) return;
    list.splice(idx, 1);
    this.setData({ coupons: list }, () => this.recalc());
    toast('已删除该优惠券');
  },

  onCouponFieldInput(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const field = e.currentTarget.dataset.field;
    if (field !== 'threshold' && field !== 'cut') return;
    if (!this.data.coupons[idx]) return;
    const patch = {};
    patch['coupons[' + idx + '].' + field] = e.detail.value;
    patch['coupons[' + idx + '].err' + (field === 'threshold' ? 'Threshold' : 'Cut')] = false;
    this.setData(patch, () => this.recalc());
  },

  onCouponFieldBlur(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const field = e.currentTarget.dataset.field;
    if (field !== 'threshold' && field !== 'cut') return;
    if (!this.data.coupons[idx]) return;
    const v = String(e.detail.value || '').trim();
    const patch = {};
    patch['coupons[' + idx + '].err' + (field === 'threshold' ? 'Threshold' : 'Cut')] = (v === '');
    this.setData(patch);
  },

  onCouponQtyInput(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    if (!this.data.coupons[idx]) return;
    const patch = {};
    patch['coupons[' + idx + '].qty'] = e.detail.value;
    patch['coupons[' + idx + '].errQty'] = false;
    this.setData(patch, () => this.recalc());
  },

  onCouponQtyBlur(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    if (!this.data.coupons[idx]) return;
    const v = String(e.detail.value || '').trim();
    const patch = {};
    patch['coupons[' + idx + '].errQty'] = (v === '');
    this.setData(patch);
  },

  onCouponQtyStep(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const delta = Number(e.currentTarget.dataset.delta) || 0;
    if (!this.data.coupons[idx]) return;
    const cur = parseInt(this.data.coupons[idx].qty, 10);
    let next = (isNaN(cur) ? 1 : cur) + delta;
    if (next < 1) next = 1;
    if (next > MAX_QTY_PER_TYPE) {
      next = MAX_QTY_PER_TYPE;
      toast('单种券最多 ' + MAX_QTY_PER_TYPE + ' 张');
    }
    const patch = {};
    patch['coupons[' + idx + '].qty'] = String(next);
    patch['coupons[' + idx + '].errQty'] = false;
    this.setData(patch, () => this.recalc());
  },

  // ---------- 计算与视图 ----------
  recalc() {
    const form = this.getForm();
    storageSet(KEY_STATE, form);

    const e = parseFloat(form.elecPrice);
    const s = parseFloat(form.serviceFee);
    const priceSumText = (!isNaN(e) && !isNaN(s)) ? trimNum(e + s) : '—';
    const base = {
      priceSumText,
      sliderFrom: clampInt(form.socFrom),
      sliderTo: clampInt(form.socTo)
    };

    const res = computeCost(form);
    if (res.missing.length) {
      this._lastResult = null;
      this._lastData = null;
      this.setData(Object.assign({}, base, {
        noticeMode: 'missing',
        noticeTitle: '参数未填完整',
        noticeText: '请补全以下参数后查看结果：' + res.missing.join('、')
      }));
      return;
    }
    if (res.errors.length) {
      this._lastResult = null;
      this._lastData = null;
      this.setData(Object.assign({}, base, {
        noticeMode: 'error',
        noticeTitle: '请检查输入参数',
        noticeText: res.errors.map(x => '· ' + x).join('\n')
      }));
      return;
    }

    const d = res.data;
    this._lastData = d;
    this._lastResult = {
      addedKWh: +d.addedKWh.toFixed(4),
      lossKWh: +d.lossKWh.toFixed(4),
      chargedKWh: +d.chargedKWh.toFixed(4),
      billedKWh: +d.billedKWh.toFixed(4),
      addedRangeKm: d.addedRange === null ? null : +d.addedRange.toFixed(1),
      grossCost: +d.grossCost.toFixed(4),
      usedCoupons: d.usedCount,
      usedList: d.usedList.map(u => ({ threshold: u.threshold, cut: u.cut, qty: u.qty })),
      splitMode: d.splitMode,
      discount: +d.discount.toFixed(4),
      netCost: +d.netCost.toFixed(4),
      netPerKWh: +d.netPerKWh.toFixed(4),
      costPer100: +d.costPer100.toFixed(4),
      netCostPer100: +d.netCostPer100.toFixed(4),
      costPerKm: +d.costPerKm.toFixed(4),
      netCostPerKm: +d.netCostPerKm.toFixed(4)
    };

    const presetLabel = this.getPresetLabel();
    const usedText = d.usedList.map(u => '满' + trimNum(u.threshold) + '减' + trimNum(u.cut) + '×' + u.qty).join(' + ');
    const heldText = d.coupons.map(c => '满' + trimNum(c.threshold) + '减' + trimNum(c.cut) + '×' + c.qty).join('、');
    const couponSummary = d.couponValid
      ? (d.eligible ? usedText : d.heldTotal + ' 张券')
      : '未使用';
    const couponSub = !d.couponValid
      ? '未启用'
      : (d.eligible
        ? ('已用 ' + d.usedCount + ' 张 / 持有 ' + d.heldTotal + ' 张' + (d.splitMode === 'split' && d.usedCount > 1 ? '（拆 ' + d.usedCount + ' 单）' : ''))
        : ('持有 ' + d.heldTotal + ' 张 · 未达门槛'));

    const summaryItems = [
      { label: '电池总度数', value: trimNum(d.battery) + ' kWh', sub: presetLabel },
      { label: '电量区间', value: trimNum(d.socFrom) + '% → ' + trimNum(d.socTo) + '%', sub: '充电损耗 ' + trimNum(d.lossPct) + '%' },
      { label: '电价', value: trimNum(d.price) + ' 元/度', sub: d.isSplit ? ('电费 ' + trimNum(d.elecP) + ' + 服务费 ' + trimNum(d.serviceP)) : '电费 + 服务费合计' },
      { label: '优惠券', value: couponSummary, sub: couponSub },
      { label: '百公里电耗', value: trimNum(d.consumption) + ' kWh', sub: d.roundTenth ? '按 0.1 度进位计费' : '按实际度数计费' },
      { label: '本次增加续航', value: d.addedRange === null ? '—' : Math.round(d.addedRange) + ' km', sub: '按百公里电耗估算' }
    ];

    const roundNoteOnCard = d.roundTenth && Math.abs(d.roundDiff) > 1e-9;
    const energyCards = [
      {
        label: '电池增加电量',
        value: d.addedKWh.toFixed(2) + ' kWh',
        sub: trimNum(d.battery) + ' × (' + trimNum(d.socTo) + '% − ' + trimNum(d.socFrom) + '%)',
        highlight: false
      },
      {
        label: '充电损耗电量',
        value: d.lossKWh.toFixed(2) + ' kWh',
        sub: '损耗率 ' + trimNum(d.lossPct) + '%',
        highlight: false
      },
      {
        label: '实际充电度数（桩端计量）',
        value: d.chargedKWh.toFixed(2) + ' kWh',
        sub: d.addedKWh.toFixed(2) + ' ÷ (1 − ' + trimNum(d.lossPct) + '%)' +
          (roundNoteOnCard ? '；计费 ' + d.billedKWh.toFixed(2) + ' kWh' : ''),
        highlight: true
      },
      {
        label: '本次增加续航',
        value: d.addedRange === null ? '—' : Math.round(d.addedRange) + ' km',
        sub: d.addedRange === null ? '百公里电耗为 0' : d.addedKWh.toFixed(2) + ' ÷ ' + trimNum(d.consumption) + ' × 100',
        highlight: false
      }
    ];

    const netCostText = money(d.netCost) + ' 元';
    const grossCostText = money(d.grossCost) + ' 元';
    let couponTag = '';
    let couponTagClass = 'tag-muted';
    if (!d.couponValid) {
      couponTag = '未使用优惠券';
      couponTagClass = 'tag-muted';
    } else if (d.eligible) {
      couponTag = '已用：' + usedText + (d.splitMode === 'split' && d.usedCount > 1 ? '（拆 ' + d.usedCount + ' 单）' : '');
      couponTagClass = 'tag-ok';
    } else {
      couponTag = '当前金额未达券门槛，本次未抵扣';
      couponTagClass = 'tag-warn';
    }

    const feeMetrics = [
      { label: '优惠券抵扣', value: d.discount > 0 ? '− ' + money(d.discount) + ' 元' : '0.00 元', highlight: false },
      { label: '算上优惠券的电单价', value: unit(d.netPerKWh) + ' 元/度', highlight: true },
      { label: '百公里费用', value: money(d.costPer100) + ' 元', highlight: false },
      { label: '算上优惠券的百公里费用', value: money(d.netCostPer100) + ' 元', highlight: true },
      { label: '每公里费用', value: d.costPerKm.toFixed(3) + ' 元', highlight: false },
      { label: '算上优惠券的每公里费用', value: d.netCostPerKm.toFixed(3) + ' 元', highlight: true }
    ];
    const roundNote = d.roundTenth
      ? ('已开启 0.1 度进位计费：实际 ' + d.chargedKWh.toFixed(2) + ' 度，计费 ' + d.billedKWh.toFixed(2) + ' 度。')
      : '';

    let hasCompare = false;
    let compareColTitle = '使用优惠券';
    let compareRows = [];
    let compareEmptyText = '';
    if (d.discount > 0) {
      hasCompare = true;
      compareColTitle = (d.splitMode === 'split' && d.usedCount > 1)
        ? ('使用 ' + d.usedCount + ' 张券（拆 ' + d.usedCount + ' 单）')
        : '使用优惠券';
      compareRows = [
        {
          label: '充电金额',
          before: money(d.grossCost) + ' 元',
          after: money(d.netCost) + ' 元',
          save: money(d.grossCost - d.netCost) + ' 元'
        },
        {
          label: '电单价（按计费度数）',
          before: unit(d.perKWhRaw) + ' 元/度',
          after: unit(d.netPerKWh) + ' 元/度',
          save: unit(d.perKWhRaw - d.netPerKWh) + ' 元/度'
        },
        {
          label: '百公里费用',
          before: money(d.costPer100) + ' 元',
          after: money(d.netCostPer100) + ' 元',
          save: money(d.costPer100 - d.netCostPer100) + ' 元'
        },
        {
          label: '每公里费用',
          before: d.costPerKm.toFixed(3) + ' 元',
          after: d.netCostPerKm.toFixed(3) + ' 元',
          save: (d.costPerKm - d.netCostPerKm).toFixed(3) + ' 元'
        }
      ];
    } else {
      compareEmptyText = d.couponOn
        ? '本次充电金额未达到任何优惠券门槛，未产生抵扣，暂无对比。'
        : '未启用优惠券，添加优惠券并打开「使用优惠券」后可查看用券前后对比。';
    }

    // ---------- 建议 ----------
    const advice = [];
    if (!d.couponValid) {
      advice.push('本次未使用优惠券，实付 ' + money(d.netCost) + ' 元，电单价 ' + unit(d.perKWhRaw) + ' 元/度，百公里费用 ' + money(d.costPer100) + ' 元（每公里 ' + d.costPerKm.toFixed(3) + ' 元）。');
      advice.push('可在上方「满减优惠券」里点「+ 满16减15」或「+ 满10减2」添加券，并打开「使用优惠券」查看券后价格。');
    } else if (!d.eligible) {
      advice.push('本次充电所需金额 ' + money(d.grossCost) + ' 元，持有 ' + heldText + '（共 ' + d.heldTotal + ' 张），但都未达到使用门槛，本次暂不能用券。');
      if (d.price > 0) {
        const lossFactor = 1 - d.lossPct / 100;
        const cands = d.coupons.filter(c => c.qty >= 1).map(c => {
          const gap = c.threshold - d.grossCost;
          const extraCharged = gap / d.price;
          const extraBattery = extraCharged * lossFactor;
          const extraPct = d.battery > 0 ? extraBattery / d.battery * 100 : 0;
          const overflow = d.socTo + extraPct > 100 + 1e-6;
          return {
            threshold: c.threshold, cut: c.cut, gap, extraCharged, extraBattery, extraPct, overflow,
            benefit: c.cut - gap
          };
        }).filter(c => c.gap > 0);
        const worth = cands.filter(c => c.benefit > 0 && !c.overflow).sort((a, b) => b.benefit - a.benefit);
        if (worth.length) {
          const pick = worth[0];
          advice.push('距「满 ' + trimNum(pick.threshold) + ' 减 ' + trimNum(pick.cut) + '」门槛还差 ' + money(pick.gap) + ' 元，按当前电价需多充约 ' + pick.extraCharged.toFixed(2) + ' 度（桩端计量，电池侧约 ' + pick.extraBattery.toFixed(2) + ' 度 / ' + pick.extraPct.toFixed(1) + '% 电量）；多花 ' + money(pick.gap) + ' 元可减 ' + money(pick.cut) + ' 元，实付反而少 ' + money(pick.benefit) + ' 元且多得电量，值得凑单。');
        } else {
          const nearest = cands.sort((a, b) => a.gap - b.gap)[0];
          if (nearest) {
            let t = '距最近的门槛「满 ' + trimNum(nearest.threshold) + ' 减 ' + trimNum(nearest.cut) + '」还差 ' + money(nearest.gap) + ' 元，需多充约 ' + nearest.extraCharged.toFixed(2) + ' 度（桩端计量，电池侧约 ' + nearest.extraBattery.toFixed(2) + ' 度 / ' + nearest.extraPct.toFixed(1) + '% 电量）';
            if (nearest.overflow) {
              t += '，但已超出 100% 上限，单次充电无法凑到门槛。';
            } else if (nearest.benefit < -1e-9) {
              t += '；凑单需多花 ' + money(nearest.gap) + ' 元、仅减 ' + money(nearest.cut) + ' 元，不建议硬凑。';
            } else {
              t += '；凑单多花的钱与减免相当，可自行权衡。';
            }
            advice.push(t);
          }
        }
      }
      advice.push('本次实付 ' + money(d.grossCost) + ' 元，电单价 ' + unit(d.perKWhRaw) + ' 元/度，百公里费用 ' + money(d.costPer100) + ' 元（每公里 ' + d.costPerKm.toFixed(3) + ' 元）。');
    } else {
      if (d.splitMode === 'split') {
        if (d.usedCount > 1) {
          const plan = d.usedList.map(u => '「满' + trimNum(u.threshold) + '减' + trimNum(u.cut) + '」× ' + u.qty + ' 单（每单约 ' + trimNum(u.threshold) + ' 元）').join('、');
          advice.push('可拆单结算（最优组合）：本次充电所需金额 ' + money(d.grossCost) + ' 元，使用 ' + usedText + '，共 ' + d.usedCount + ' 张券，合计抵扣 ' + money(d.discount) + ' 元，实付 ' + money(d.netCost) + ' 元。');
          advice.push('建议拆成 ' + d.usedCount + ' 单：' + plan +
            (d.leftover > 0.005 ? '；剩余 ' + money(d.leftover) + ' 元并入任意一单即可（不影响优惠）。' : '。') +
            '拆单需运营商支持或中途停止重新下单，不支持时请切换为「单笔结算」。');
        } else {
          const u = d.usedList[0];
          advice.push('可拆单结算：在当前券包下，即使允许拆单，最优也只用 1 张「满 ' + trimNum(u.threshold) + ' 减 ' + trimNum(u.cut) + '」，抵扣 ' + money(d.discount) + ' 元，实付 ' + money(d.netCost) + ' 元。');
        }
      } else {
        const u = d.usedList[0];
        advice.push('单笔结算：一单只能核销 1 张券，自动选用减免最大的「满 ' + trimNum(u.threshold) + ' 减 ' + trimNum(u.cut) + '」，抵扣 ' + money(d.discount) + ' 元，实付 ' + money(d.netCost) + ' 元。');
      }
      advice.push('算上优惠券的电单价 ' + unit(d.netPerKWh) + ' 元/度（原价 ' + trimNum(d.price) + ' 元/度），百公里费用由 ' + money(d.costPer100) + ' 元降至 ' + money(d.netCostPer100) + ' 元（每公里 ' + d.costPerKm.toFixed(3) + ' → ' + d.netCostPerKm.toFixed(3) + ' 元），百公里省 ' + money(d.costPer100 - d.netCostPer100) + ' 元。');

      const usedMap = {};
      d.usedList.forEach(u => {
        const key = u.threshold + '-' + u.cut;
        usedMap[key] = (usedMap[key] || 0) + u.qty;
      });
      const remainParts = [];
      d.coupons.forEach(c => {
        const key = c.threshold + '-' + c.cut;
        const rem = c.qty - (usedMap[key] || 0);
        if (rem <= 0) return;
        let reason;
        if (d.grossCost + 1e-9 < c.threshold) {
          reason = '未达门槛（差 ' + money(c.threshold - d.grossCost) + ' 元）';
        } else if (d.splitMode !== 'split') {
          reason = '单笔只能核销 1 张';
        } else {
          reason = '金额不足再拆一单或未选入最优组合';
        }
        remainParts.push('满' + trimNum(c.threshold) + '减' + trimNum(c.cut) + ' 剩 ' + rem + ' 张（' + reason + '）');
      });
      if (remainParts.length) {
        advice.push('本次未用券：' + remainParts.join('；') + '。');
      }
    }
    const adviceItems = advice.map((text, i) => ({ n: i + 1, text }));

    this.setData(Object.assign({}, base, {
      noticeMode: '',
      noticeTitle: '',
      noticeText: '',
      summaryItems,
      energyCards,
      netCostText,
      grossCostText,
      couponTag,
      couponTagClass,
      feeMetrics,
      roundNote,
      hasCompare,
      compareColTitle,
      compareRows,
      compareEmptyText,
      adviceItems
    }), () => {
      this.drawCharts(d);
    });
  },

  // ---------- 图表（Canvas 2D 自绘） ----------
  drawCharts(d) {
    const query = this.createSelectorQuery();
    query.select('#trendCanvas').fields({ node: true, size: true });
    query.select('#donutCanvas').fields({ node: true, size: true });
    query.exec(res => {
      let pixelRatio = 2;
      try {
        const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
        pixelRatio = info.pixelRatio || 2;
      } catch (err) {
        pixelRatio = 2;
      }
      if (res && res[0] && res[0].node) this.paintTrend(res[0], d, pixelRatio);
      if (res && res[1] && res[1].node) this.paintDonut(res[1], d, pixelRatio);
    });
  },

  paintTrend(info, d, dpr) {
    const canvas = info.node;
    const width = info.width;
    const height = info.height;
    if (!width || !height) return;
    const ctx = canvas.getContext('2d');
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const dark = !!this.data.isDark;
    const gridColor = dark ? '#1e293b' : '#e2e8f0';
    const legendColor = dark ? '#cbd5e1' : '#64748b';

    const labels = d.trend.labels;
    if (!labels.length) return;
    const gross = d.trend.gross;
    const net = d.trend.net;
    const n = labels.length;

    const padL = 44;
    const padR = 12;
    const padT = 30;
    const padB = 24;
    const plotW = Math.max(1, width - padL - padR);
    const plotH = Math.max(1, height - padT - padB);

    const maxV = Math.max.apply(null, gross.concat(net).concat([1]));
    const niceCeil = (val) => {
      if (val <= 0) return 1;
      const exp = Math.pow(10, Math.floor(Math.log(val) / Math.LN10));
      const f = val / exp;
      let nf;
      if (f <= 1) nf = 1;
      else if (f <= 2) nf = 2;
      else if (f <= 2.5) nf = 2.5;
      else if (f <= 5) nf = 5;
      else nf = 10;
      return nf * exp;
    };
    const yMax = niceCeil(maxV);
    const px = (i) => (n === 1 ? padL + plotW / 2 : padL + (plotW * i) / (n - 1));
    const py = (val) => padT + plotH * (1 - val / yMax);

    // 网格与 Y 轴刻度
    ctx.font = '11px sans-serif';
    ctx.textBaseline = 'middle';
    for (let g = 0; g <= 4; g++) {
      const val = (yMax * g) / 4;
      const yy = py(val);
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, yy);
      ctx.lineTo(width - padR, yy);
      ctx.stroke();
      ctx.fillStyle = '#94a3b8';
      ctx.textAlign = 'right';
      const valText = Math.abs(val - Math.round(val)) < 1e-9 ? String(Math.round(val)) : val.toFixed(1);
      ctx.fillText(valText, padL - 6, yy);
    }

    // X 轴刻度
    const tickIdx = [];
    const tickCount = Math.min(4, n);
    for (let k = 0; k < tickCount; k++) {
      const idx = tickCount === 1 ? 0 : Math.round((k * (n - 1)) / (tickCount - 1));
      if (tickIdx.indexOf(idx) < 0) tickIdx.push(idx);
    }
    ctx.fillStyle = '#94a3b8';
    ctx.textBaseline = 'top';
    tickIdx.forEach(i => {
      ctx.textAlign = n === 1 ? 'center' : (i === 0 ? 'left' : (i === n - 1 ? 'right' : 'center'));
      ctx.fillText(labels[i], px(i), height - padB + 7);
    });

    // 图例
    let lx = padL;
    const legendY = 12;
    const legendItem = (color, text, dash) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash(dash || []);
      ctx.beginPath();
      ctx.moveTo(lx, legendY);
      ctx.lineTo(lx + 14, legendY);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = legendColor;
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, lx + 19, legendY);
      lx += 19 + ctx.measureText(text).width + 16;
    };
    if (d.couponValid) {
      legendItem('#f59e0b', '用券前金额', [5, 4]);
      legendItem('#10b981', '券后实付', []);
    } else {
      legendItem('#10b981', '充电所需金额', []);
    }

    const fillUnder = (arr, color) => {
      if (n < 2) return;
      ctx.beginPath();
      arr.forEach((v, i) => {
        if (i === 0) ctx.moveTo(px(i), py(v));
        else ctx.lineTo(px(i), py(v));
      });
      ctx.lineTo(px(n - 1), py(0));
      ctx.lineTo(px(0), py(0));
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };

    const strokeLine = (arr, color, dash) => {
      if (n >= 2) {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.lineJoin = 'round';
        ctx.setLineDash(dash || []);
        ctx.beginPath();
        arr.forEach((v, i) => {
          if (i === 0) ctx.moveTo(px(i), py(v));
          else ctx.lineTo(px(i), py(v));
        });
        ctx.stroke();
        ctx.restore();
      }
      if (n <= 2) {
        ctx.fillStyle = color;
        arr.forEach((v, i) => {
          ctx.beginPath();
          ctx.arc(px(i), py(v), 3.5, 0, Math.PI * 2);
          ctx.fill();
        });
      }
    };

    if (d.couponValid) {
      fillUnder(net, 'rgba(16, 185, 129, 0.10)');
      strokeLine(gross, '#f59e0b', [5, 4]);
      strokeLine(net, '#10b981', []);
    } else {
      fillUnder(gross, 'rgba(16, 185, 129, 0.10)');
      strokeLine(gross, '#10b981', []);
    }
  },

  paintDonut(info, d, dpr) {
    const canvas = info.node;
    const width = info.width;
    const height = info.height;
    if (!width || !height) return;
    const ctx = canvas.getContext('2d');
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const cx = width / 2;
    const cy = height / 2 - 14;
    const r = Math.max(24, Math.min(width, height - 30) * 0.29);
    const ring = 20;
    const total = d.netCost + d.discount;

    const segs = [];
    if (d.discount > 0) {
      segs.push({ v: d.netCost, color: '#10b981' });
      segs.push({ v: d.discount, color: '#f59e0b' });
    } else {
      segs.push({ v: d.netCost, color: '#10b981' });
    }
    let start = -Math.PI / 2;
    segs.forEach(seg => {
      const ang = Math.PI * 2 * (total > 0 ? seg.v / total : 1);
      ctx.beginPath();
      ctx.strokeStyle = seg.color;
      ctx.lineWidth = ring;
      ctx.arc(cx, cy, r, start, start + ang);
      ctx.stroke();
      start += ang;
    });

    // 中心文字
    const dark = !!this.data.isDark;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = dark ? '#94a3b8' : '#64748b';
    ctx.font = '12px sans-serif';
    ctx.fillText('实付金额', cx, cy - 14);
    ctx.fillStyle = dark ? '#f1f5f9' : '#0f172a';
    ctx.font = 'bold 18px sans-serif';
    ctx.fillText(money(d.netCost) + ' 元', cx, cy + 12);

    // 底部图例
    const items = d.discount > 0
      ? [
        { color: '#10b981', text: '实付 ' + money(d.netCost) + ' 元' },
        { color: '#f59e0b', text: '优惠抵扣 ' + money(d.discount) + ' 元' }
      ]
      : [{ color: '#10b981', text: '实付 ' + money(d.netCost) + ' 元' }];
    ctx.font = '12px sans-serif';
    ctx.textBaseline = 'middle';
    const gap = 16;
    const widths = items.map(it => 15 + ctx.measureText(it.text).width);
    const totalW = widths.reduce((a, b) => a + b, 0) + gap * (items.length - 1);
    let lx = Math.max(8, (width - totalW) / 2);
    const ly = height - 12;
    items.forEach((it, i) => {
      ctx.fillStyle = it.color;
      ctx.beginPath();
      ctx.arc(lx + 5, ly, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = dark ? '#cbd5e1' : '#475569';
      ctx.textAlign = 'left';
      ctx.fillText(it.text, lx + 15, ly);
      lx += widths[i] + gap;
    });
  },

  // ---------- 充电记录 ----------
  refreshRecords() {
    const list = this.records.map((r, i) => {
      const s = r.state || {};
      const res = r.result || {};
      const couponNote = s.couponOn
        ? (res.usedCoupons > 0 ? '用券 ' + res.usedCoupons + ' 张，减 ' + money(res.discount || 0) + ' 元' : '未达用券门槛')
        : '未用券';
      const batteryText = (s.battery === undefined || s.battery === '') ? '?' : s.battery;
      const fromText = (s.socFrom === undefined || s.socFrom === '') ? '?' : s.socFrom;
      const toText = (s.socTo === undefined || s.socTo === '') ? '?' : s.socTo;
      const lossText = (s.loss === undefined || s.loss === '') ? '?' : s.loss;
      return {
        idx: i,
        main: (r.presetName || '自定义') + ' · ' + batteryText + ' kWh · ' + fromText + '% → ' + toText + '%',
        sub: '损耗 ' + lossText + '% · ' + couponNote + ' · ' + (r.time || ''),
        netText: money(res.netCost || 0) + ' 元',
        perKWhText: unit(res.netPerKWh || 0) + ' 元/度'
      };
    });
    this.setData({
      recordsView: list,
      hasRecords: list.length > 0,
      recordsCountText: list.length ? '（最近 ' + list.length + ' 条）' : ''
    });
  },

  onSaveRecord() {
    if (!this._lastResult) {
      toast('参数不完整或有误，请修正后再保存');
      return;
    }
    const r = this._lastResult;
    const rec = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      time: formatTime(new Date()),
      presetName: this.getPresetLabel(),
      state: this.getForm(),
      result: {
        chargedKWh: r.chargedKWh,
        grossCost: r.grossCost,
        usedCoupons: r.usedCoupons,
        discount: r.discount,
        netCost: r.netCost,
        netPerKWh: r.netPerKWh
      }
    };
    this.records.unshift(rec);
    this.records = this.records.slice(0, 10);
    storageSet(KEY_RECORDS, this.records);
    this.refreshRecords();
    toast('已保存到充电记录');
  },

  onRestoreRecord(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const rec = this.records[idx];
    if (!rec || !rec.state) return;
    const form = normalizeForm(rec.state);
    form.preset = this.resolvePresetKey(form.preset, parseFloat(form.battery));
    form.invalid = {};
    this.setData(form, () => {
      this.renderPresets();
      this.recalc();
      toast('已回填该条记录');
      wx.pageScrollTo({ scrollTop: 0, duration: 250 });
    });
  },

  onDeleteRecord(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    this.records.splice(idx, 1);
    storageSet(KEY_RECORDS, this.records);
    this.refreshRecords();
    toast('已删除该条记录');
  },

  onClearRecords() {
    if (!this.records.length) {
      toast('暂无记录可清空');
      return;
    }
    wx.showModal({
      title: '清空充电记录',
      content: '确定清空全部充电记录？',
      confirmText: '清空',
      confirmColor: '#dc2626',
      success: res => {
        if (res.confirm) {
          this.records = [];
          storageSet(KEY_RECORDS, this.records);
          this.refreshRecords();
          toast('已清空充电记录');
        }
      }
    });
  },

  // ---------- 导出 / 复制 ----------
  onExportTap() {
    if (!this._lastResult) {
      toast('参数不完整或有误，无法导出');
      return;
    }
    wx.showActionSheet({
      itemList: ['复制 JSON', '复制 CSV', '复制计算摘要'],
      success: res => {
        if (res.tapIndex === 0) {
          wx.setClipboardData({ data: JSON.stringify(this.buildExportData(), null, 2) });
        } else if (res.tapIndex === 1) {
          wx.setClipboardData({ data: this.buildCSV() });
        } else {
          wx.setClipboardData({ data: this.buildSummaryText() });
        }
      }
    });
  },

  buildExportData() {
    const inp = this.getForm();
    const isSplit = inp.priceMode === 'split';
    const price = isSplit
      ? parseFloat(inp.elecPrice) + parseFloat(inp.serviceFee)
      : parseFloat(inp.price);
    const r = this._lastResult;
    return {
      time: formatTime(new Date()),
      inputs: {
        preset: this.getPresetLabel(),
        batteryKWh: parseFloat(inp.battery),
        socFromPercent: parseFloat(inp.socFrom),
        socToPercent: parseFloat(inp.socTo),
        lossPercent: parseFloat(inp.loss),
        priceMode: isSplit ? 'split' : 'combined',
        pricePerKWh: isFinite(price) ? Number(price.toFixed(4)) : null,
        elecPricePerKWh: isSplit ? parseFloat(inp.elecPrice) : null,
        serviceFeePerKWh: isSplit ? parseFloat(inp.serviceFee) : null,
        couponOn: !!inp.couponOn,
        splitMode: inp.splitMode === 'split' ? 'split' : 'single',
        coupons: inp.couponOn ? inp.coupons.map(c => ({
          threshold: parseFloat(c.threshold),
          cut: parseFloat(c.cut),
          qty: parseFloat(c.qty)
        })) : [],
        consumptionPer100km: parseFloat(inp.consumption),
        roundToTenthKWh: !!inp.roundTenth
      },
      result: {
        addedKWh: r.addedKWh,
        lossKWh: r.lossKWh,
        chargedKWh: r.chargedKWh,
        billedKWh: r.billedKWh,
        addedRangeKm: r.addedRangeKm,
        grossCost: r.grossCost,
        usedCoupons: r.usedCoupons,
        couponDetails: r.usedList || [],
        discount: r.discount,
        netCost: r.netCost,
        netPerKWh: r.netPerKWh,
        costPer100: r.costPer100,
        netCostPer100: r.netCostPer100,
        costPerKm: r.costPerKm,
        netCostPerKm: r.netCostPerKm
      }
    };
  },

  buildCSV() {
    const d = this.buildExportData();
    const i = d.inputs;
    const r = d.result;
    const rows = [['分类', '项目', '数值', '单位']];
    rows.push(['输入', '车型配置', i.preset, '']);
    rows.push(['输入', '电池总度数', i.batteryKWh, 'kWh']);
    rows.push(['输入', '当前电量', i.socFromPercent, '%']);
    rows.push(['输入', '充到电量', i.socToPercent, '%']);
    rows.push(['输入', '充电损耗', i.lossPercent, '%']);
    rows.push(['输入', '电价（合计）', i.pricePerKWh, '元/度']);
    if (i.priceMode === 'split') {
      rows.push(['输入', '电费', i.elecPricePerKWh, '元/度']);
      rows.push(['输入', '服务费', i.serviceFeePerKWh, '元/度']);
    }
    rows.push(['输入', '使用优惠券', i.couponOn ? '是' : '否', '']);
    if (i.couponOn) {
      rows.push(['输入', '结算方式', i.splitMode === 'split' ? '可拆单' : '单笔', '']);
      i.coupons.forEach((c, idx) => {
        rows.push(['输入', '优惠券' + (idx + 1), '满' + c.threshold + '减' + c.cut, '元']);
        rows.push(['输入', '优惠券' + (idx + 1) + '持有张数', c.qty, '张']);
      });
    }
    rows.push(['输入', '百公里电耗', i.consumptionPer100km, 'kWh/100km']);
    rows.push(['输入', '按 0.1 度进位计费', i.roundToTenthKWh ? '是' : '否', '']);
    rows.push(['结果', '电池增加电量', r.addedKWh, 'kWh']);
    rows.push(['结果', '充电损耗电量', r.lossKWh, 'kWh']);
    rows.push(['结果', '实际充电度数（桩端计量）', r.chargedKWh, 'kWh']);
    rows.push(['结果', '计费度数', r.billedKWh, 'kWh']);
    rows.push(['结果', '本次增加续航', r.addedRangeKm, 'km']);
    rows.push(['结果', '充电所需金额（用券前）', r.grossCost, '元']);
    rows.push(['结果', '使用券数', r.usedCoupons, '张']);
    if (r.couponDetails && r.couponDetails.length) {
      r.couponDetails.forEach((c, idx) => {
        rows.push(['结果', '用券明细' + (idx + 1), '满' + c.threshold + '减' + c.cut + ' ×' + c.qty, '张']);
      });
    }
    rows.push(['结果', '优惠券抵扣', r.discount, '元']);
    rows.push(['结果', '算上优惠券的金额', r.netCost, '元']);
    rows.push(['结果', '算上优惠券的电单价', r.netPerKWh, '元/度']);
    rows.push(['结果', '百公里费用', r.costPer100, '元']);
    rows.push(['结果', '算上优惠券的百公里费用', r.netCostPer100, '元']);
    rows.push(['结果', '每公里费用', r.costPerKm, '元']);
    rows.push(['结果', '算上优惠券的每公里费用', r.netCostPerKm, '元']);
    rows.push(['信息', '导出时间', d.time, '']);
    return rows.map(row => row.map(csvCell).join(',')).join('\r\n');
  },

  buildSummaryText() {
    const d = this._lastData;
    const lines = [];
    lines.push('拼好电计算器 · 充电费用估算');
    lines.push('车型：' + this.getPresetLabel() + '（' + trimNum(d.battery) + ' kWh）');
    lines.push('电量：' + trimNum(d.socFrom) + '% → ' + trimNum(d.socTo) + '% · 损耗 ' + trimNum(d.lossPct) + '% · 电价 ' + trimNum(d.price) + ' 元/度');
    let couponLine = '未使用';
    if (d.couponValid) {
      if (d.usedCount > 0) {
        couponLine = '已用 ' +
          d.usedList.map(u => '满' + trimNum(u.threshold) + '减' + trimNum(u.cut) + '×' + u.qty).join(' + ') +
          '（共 ' + d.usedCount + ' 张，' + (d.splitMode === 'split' ? '可拆单结算' : '单笔结算') + '）';
      } else {
        couponLine = '持有 ' + d.heldTotal + ' 张，未达门槛';
      }
    }
    lines.push('优惠券：' + couponLine);
    lines.push('实际充电：' + d.chargedKWh.toFixed(2) + ' 度（含损耗 ' + d.lossKWh.toFixed(2) + ' 度）');
    lines.push('充电所需金额：' + money(d.grossCost) + ' 元');
    lines.push('优惠券抵扣：' + money(d.discount) + ' 元');
    lines.push('算上优惠券的金额：' + money(d.netCost) + ' 元');
    lines.push('券后电单价：' + unit(d.netPerKWh) + ' 元/度');
    lines.push('百公里费用：' + money(d.costPer100) + ' 元 → 券后 ' + money(d.netCostPer100) + ' 元');
    lines.push('每公里费用：' + d.costPerKm.toFixed(3) + ' 元 → 券后 ' + d.netCostPerKm.toFixed(3) + ' 元');
    lines.push('本次增加续航：' + (d.addedRange === null ? '—' : Math.round(d.addedRange) + ' km'));
    return lines.join('\n');
  }
});
