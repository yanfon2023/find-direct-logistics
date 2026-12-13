// pricing.mjs — 缺值兜底口径（与小程序「斐诺思专线速查」一致，2026-12-13）
//
// 为什么需要这套兜底：
//   网站「查运价」四档表（summary.price_range）只有长沙出发的线路有值，
//   其它城市本来就是空的；线路自身也可能没报价（track_wb 的线路就经常没价）。
//   这时不能只写「面议」，要按小程序的口径折一个参考价出来。
//
// 口径（与小程序运价页、AI 助手完全一致）：
//   · 兜底系数：服务端按目的省给（全国 0.48 元/吨·公里，偏远省份 0.3），拿不到用 0.48
//   · 兜底参考单价 = 系数 × 全程公里（元/吨）；泡货参考价 = 吨价 ÷ 3（元/方）
//   · 计费重 = max(实重 kg, 体积 m³ × 333.33)
//   · 小票（计费重 < 100kg）总价 ×1.3
//   · 最低一票 15 元：只对有直达线路的线路组生效（把总价区间下限抬到 15）
//   · 取价：去掉一个最高、一个最低后取均价（不足 3 条按平均）

export const FALLBACK_TON_KM = 0.48;      // 元/吨·公里（全国默认）
export const SMALL_BILL_KG = 100;          // 低于此计费重按小票算
export const SMALL_BILL_FACTOR = 1.3;      // 小票系数
export const MIN_SHIPMENT_YUAN = 15;       // 最低一票（元），只对直达线路
export const REMOTE_PROVINCES = ['新疆', '西藏', '内蒙古', '黑龙江', '吉林', '甘肃', '青海', '宁夏', '云南'];

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// 目的省是否属于偏远省份
export function isRemoteProvince(province) {
  const p = String(province || '').trim();
  if (!p) return false;
  return REMOTE_PROVINCES.some((name) => p.indexOf(name) === 0 || name.indexOf(p) === 0);
}

// 兜底系数：优先用服务端给的（后台可配、偏远省份按省覆盖），否则按目的省判断，最后回落 0.48
export function fallbackTonKm(province, serviceCoef) {
  const s = numOrNull(serviceCoef);
  if (s !== null && s > 0 && s <= 5) return s;
  return isRemoteProvince(province) ? 0.3 : FALLBACK_TON_KM;
}

// 兜底参考单价（元/吨）：系数 × 全程公里；泡货价 = 吨价 ÷ 3
export function fallbackPricePerTon(coef, km) {
  const k = numOrNull(km);
  if (!coef || !k || k <= 0) return null;
  return coef * k;
}

// 计费重（kg）
export function chargeableKg(weightKg, volumeC3) {
  const w = numOrNull(weightKg) || 0;
  const v = (numOrNull(volumeC3) || 0) * 333.33;
  return Math.max(w, v);
}

// 小票系数：计费重 < 100kg 才乘 1.3
export function smallBillFactor(weightKg, volumeC3) {
  const kg = chargeableKg(weightKg, volumeC3);
  return kg > 0 && kg < SMALL_BILL_KG ? SMALL_BILL_FACTOR : 1;
}

// 去掉一个最高、一个最低后取均价（不足 3 条按平均）
export function midAvg(values) {
  const a = (values || []).map(numOrNull).filter((v) => v !== null && v > 0).sort((x, y) => x - y);
  if (!a.length) return null;
  if (a.length < 3) return a.reduce((s, v) => s + v, 0) / a.length;
  const mid = a.slice(1, a.length - 1);
  return mid.reduce((s, v) => s + v, 0) / mid.length;
}

// 数值区间 → {lo, hi}；可叠加小票系数与最低一票下限
export function summarize(values, opts) {
  const o = opts || {};
  const list = (values || []).map(numOrNull).filter((v) => v !== null && v > 0);
  if (!list.length) return null;
  let lo = Math.min.apply(null, list);
  let hi = Math.max.apply(null, list);
  const f = o.factor && o.factor > 0 ? o.factor : 1;
  lo *= f;
  hi *= f;
  if (o.minTicket && o.minTicket > 0 && lo < o.minTicket) lo = o.minTicket;
  return { lo: lo, hi: hi };
}

// 单价区间文本（对外 skill 用）：优先用线路自身报价，没有则用线路统一价（四档表），
// 再没有则用兜底参考价（元/吨，方价 = 吨价 ÷ 3）。
// 只给金额 + 「参考价」标签，不讲取价方法。
export function unitPriceText(rawLines, unifiedPrice, refPerTon) {
  const heavyVals = [];
  const lightVals = [];
  (rawLines || []).forEach((x) => {
    const pr = (x && x.price_ref) || {};
    const h = numOrNull(pr.heavy_price);
    const l = numOrNull(pr.light_price);
    if (h !== null && h > 0) heavyVals.push(h);
    if (l !== null && l > 0) lightVals.push(l);
  });
  let heavy = summarize(heavyVals);
  let light = summarize(lightVals);
  if (!heavy && !light && unifiedPrice && unifiedPrice.min !== undefined) {
    const isM3 = String(unifiedPrice.unit || '').indexOf('方') >= 0;
    const one = {
      lo: numOrNull(unifiedPrice.min),
      hi: numOrNull(unifiedPrice.max) === null ? numOrNull(unifiedPrice.min) : numOrNull(unifiedPrice.max),
    };
    if (isM3) light = one; else heavy = one;
  }
  if (!heavy && !light) {
    const ref = numOrNull(refPerTon);
    if (ref !== null && ref > 0) {
      heavy = { lo: ref, hi: ref };
      light = { lo: Math.round(ref / 3 * 100) / 100, hi: Math.round(ref / 3 * 100) / 100 };
    }
  }
  if (!heavy && !light) return '';
  let s = '本批参考单价';
  if (heavy) s += '：重货 ' + fmtRange(heavy) + ' 元/吨';
  if (light) s += (heavy ? '、' : '：') + '泡货 ' + fmtRange(light) + ' 元/方';
  return s;
}

// 区间格式化（与原来 range() 的输出格式一致：整数则不带小数，区间用 ~ 连接）
export function fmtNum(n) {
  return String(Number(Number(n).toFixed(2)));
}

export function fmtRange(r) {
  if (!r) return null;
  return r.lo === r.hi ? fmtNum(r.lo) : fmtNum(r.lo) + '~' + fmtNum(r.hi);
}

// 向小程序的服务端接口要「本线路目的省生效的兜底系数 + 全程公里 + 直达/中转口径」。
// 公开接口、不需要 Key；拿不到就由调用方回落（系数 0.48、里程用接口 summary 里的）。
export async function fetchTransitInfo(mpApiBase, startCity, endCity) {
  const base = String(mpApiBase || '').replace(/\/+$/, '');
  if (!base || !startCity || !endCity) return null;
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    const res = await fetch(base + '/transitRoute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start_city: startCity, end_city: endCity, weight_ton: 0, volume_cbm: 0 }),
      signal: ctl.signal,
    });
    clearTimeout(timer);
    const body = await res.json();
    if (!body || body.code !== 200 || !body.data) return null;
    const d = body.data;
    return {
      km: numOrNull(d.distance_km) || 0,
      coef: numOrNull(d.fallback_ton_km),
      province: String(d.dest_province || ''),
      directLabel: String((d.direct && d.direct.label) || ''),
      transferLabel: String((d.transfer && d.transfer.label) || ''),
      summaryText: String(d.summary_text || ''),
    };
  } catch (e) {
    return null;
  }
}
