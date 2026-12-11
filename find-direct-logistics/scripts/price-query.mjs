#!/usr/bin/env node
// 运价查询：分区县四档报价（默认）或整车包车参考价。
// 零依赖：只用 Node 内置模块 + 全局 fetch（Node 18+）。
//
// 数据边界（平台口径）：运价只提供长沙发出的线路，其它地区一律「没有登记」；
// 长沙下辖区县（长沙县/望城区/宁乡市/浏阳市/主城各区）按长沙口径查询。
// 专线线路本身可全国查；只有运价这一项限长沙发出，全国专线的运价需到德坤物流、
// 聚盟共建等平台型专线平台查询。
//
// 用法：node price-query.mjs --start 长沙 --end 杭州 --weight 1200 [--volume 3] [--district 余杭区] [--truck] [--land] [--json]
// mode: table=分区县四档（默认）｜ truck=整车包车｜ land=零担落地分流（需扫码登录，未登录返回 401）

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { die, num, fmt, SEP, numEmoji, isHubOrigin, HUB_CITY, parseDims, dimsToM3 } from './fmt.mjs';

const CONFIG_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'config.json');

const args = { weight: 0, volume: 0, truck: false, land: false, json: false, format: 'text' };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  const next = () => process.argv[++i];
  if (a === '--start') args.start = next();
  else if (a === '--end') args.end = next();
  else if (a === '--weight') args.weight = Number(next());
  else if (a === '--volume') args.volume = Number(next());
  else if (a === '--dims') args.dims = next();
  else if (a === '--piece') args.piece = Number(next());
  else if (a === '--district') args.district = next();
  else if (a === '--api-key') args.apiKey = next();
  else if (a === '--truck') args.truck = true;
  else if (a === '--land') args.land = true;
  else if (a === '--json') args.json = true;
  else if (a === '--format') args.format = next();
  else die('未知参数：' + a);
}
if (!args.start || !args.end) die('需要 --start 与 --end（地级市，如 长沙 / 长沙市）');
if (!['text', 'json'].includes(args.format)) die('--format 只能是 text 或 json');

let cfg = {};
try {
  cfg = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
} catch (e) {
  die('读取 config.json 失败：' + e.message);
}
const url = cfg.price_url || 'https://www.cha56.cc/api/logistics/priceQuery';
const apiKey = args.apiKey || process.env.LQ_API_KEY || cfg.api_key || '';
// 无 Key 时降级为匿名查询（按 IP 配额：运价 80 次/天）
const anonymous = !apiKey;
const scope = cfg.scope || {};
const nationwidePlatforms = scope.national_route_platforms || ['德坤物流', '聚盟共建'];

// ── 口径前置校验：运价只覆盖长沙发出，不命中直接回「没有登记」，不消耗配额 ──
if (!isHubOrigin(args.start, scope)) {
  const platforms = nationwidePlatforms.join('、');
  const title = args.start + ' → ' + args.end + ' 运价查询';
  const message = args.start + ' 发出的运价没有登记；本平台只登记' + HUB_CITY + '发出的运价。';
  const hints = [
    '运价只登记长沙发出；全国专线的运价要到平台型专线平台查：' + platforms + '（专线线路本身可全国查）。',
    '要查' + HUB_CITY + '出发的运价，把出发地换成' + HUB_CITY + '再问一次。',
  ];
  const out = [];
  out.push('💰 ' + title);
  out.push('📌 ' + (args.truck ? '整车包车参考价' : '分区县四档参考价'));
  out.push('');
  out.push(SEP);
  out.push('🚫 没有登记');
  out.push('　📍 ' + message);
  out.push('');
  out.push(SEP);
  out.push('💡 怎么用');
  hints.forEach((h, i) => out.push('　' + numEmoji(i + 1) + ' ' + h));
  out.push('');
  out.push('—— 要看具体专线、网点和电话，说一声，我帮你查线路 ——');
  if (args.format === 'json') {
    process.stdout.write(JSON.stringify({
      registered: false,
      reason: 'origin_not_registered',
      title: title,
      mode: args.truck ? 'truck' : 'table',
      origin: args.start,
      dest: args.end,
      hub: HUB_CITY,
      message: message,
      hints: hints,
      text: out.join('\n'),
    }, null, 2) + '\n');
    process.exit(0);
  }
  process.stdout.write(out.join('\n') + '\n');
  process.exit(0);
}

// --dims "长*宽*高cm" → 体积(m³)。例：10*30*60cm = 0.018 m³（折重 6kg）
let dimsM3 = null;
let dimsCm = null;
if (args.dims) {
  dimsCm = parseDims(args.dims);
  if (!dimsCm) die('--dims 格式不对，应为 长*宽*高cm，如 10*30*60cm');
  dimsM3 = dimsToM3(dimsCm);
  if (!(dimsM3 > 0)) die('--dims 换算出的体积无效');
  if (!(args.volume > 0)) args.volume = dimsM3;
}

const mode = args.land ? 'land' : (args.truck ? 'truck' : 'table');

// land（零担落地分流）要 district + weight，先在本地挡掉，省一次请求
if (mode === 'land' && !args.district) {
  const message = '零担落地分流需要指定到达区县（--district），例如 --district 余杭区';
  const hints = ['零担落地分流按到达区县分别报价，先告诉我货送到哪个区。',
    '也可以先看分区县四档参考价（默认）或整车包车参考价（--truck）。'];
  if (args.format === 'json') {
    process.stdout.write(JSON.stringify({
      registered: false, anonymous: anonymous, reason: 'district_required', mode: mode,
      title: args.start + ' → ' + args.end + ' 零担运价',
      origin: args.start, dest: args.end,
      message: message, hints: hints, text: '',
    }, null, 2) + '\n');
    process.exit(0);
  }
  const out = [];
  out.push('💰 ' + args.start + ' → ' + args.end + ' 零担运价查询');
  out.push('');
  out.push(SEP);
  out.push('📍 还需要一个信息');
  out.push('　📍 ' + message);
  out.push('');
  out.push(SEP);
  out.push('💡 怎么用');
  hints.forEach((h, i) => out.push('　' + (i + 1) + '. ' + h));
  out.push('');
  out.push('—— 告诉我送到哪个区，我立刻查 ——');
  process.stdout.write(out.join('\n') + '\n');
  process.exit(0);
}
const payload = { mode: mode, start_city: args.start, end_city: args.end };
if (args.weight > 0) payload.weight = args.weight;
if (args.volume > 0) payload.volume = Number(args.volume.toFixed(4));
if (args.piece > 0) payload.piece = args.piece;
if (args.district) payload.district = args.district;

let res;
try {
  res = await fetch(url, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, apiKey ? { 'X-API-Key': apiKey } : {}),
    body: JSON.stringify(payload),
  });
} catch (e) {
  die('接口不可达：' + e.message, 1);
}
const text = await res.text();
let body;
try {
  body = JSON.parse(text);
} catch (e) {
  // 线上对未登记的城市直接回 nginx 404（HTML），按「没有登记」处理
  if (res.status === 404) {
    const title = args.start + ' → ' + args.end + ' 运价查询';
    const message = args.start + ' → ' + args.end + ' 的运价没有登记。';
    const hints = [
      '本平台只登记' + HUB_CITY + '发出的运价，其它城市请到平台型专线平台查：' + nationwidePlatforms.join('、') + '。',
    ];
    const out = [];
    out.push('💰 ' + title);
    out.push('');
    out.push(SEP);
    out.push('🚫 没有登记');
    out.push('　📍 ' + message);
    out.push('');
    out.push(SEP);
    out.push('💡 怎么用');
    hints.forEach((h, i) => out.push('　' + numEmoji(i + 1) + ' ' + h));
    out.push('');
    out.push('—— 要看具体专线、网点和电话，说一声，我帮你查线路 ——');
    if (args.format === 'json') {
      process.stdout.write(JSON.stringify({
        registered: false, reason: 'route_not_registered', title: title, mode: mode,
        origin: args.start, dest: args.end, hub: HUB_CITY, message: message, hints: hints, text: out.join('\n'),
      }, null, 2) + '\n');
      process.exit(0);
    }
    process.stdout.write(out.join('\n') + '\n');
    process.exit(0);
  }
  process.stderr.write('[ERROR] 接口返回的不是 JSON（HTTP ' + res.status + '）：' + text.slice(0, 200) + '\n');
  process.exit(1);
}
if (body.code === 401 || res.status === 401) {
  // land（零担落地分流）需扫码登录；带上 Key 也一样，这是上游权限
  const message = String(body.msg || '请先扫码登录');
  if (args.format === 'json') {
    process.stdout.write(JSON.stringify({
      registered: false, anonymous: anonymous, reason: 'login_required', mode: mode,
      title: args.start + ' → ' + args.end + ' 零担运价',
      origin: args.start, dest: args.end,
      message: message,
      hints: ['零担落地分流需要登录态，API Key 不带登录态；要查零担请在网页端登录后使用。',
        '未登录时可查分区县四档参考价（table）或整车包车参考价（truck）。'],
      text: '',
    }, null, 2) + '\n');
    process.exit(0);
  }
  const out = [];
  out.push('💰 ' + args.start + ' → ' + args.end + ' 零担运价查询');
  out.push('');
  out.push(SEP);
  out.push('🔒 需要登录');
  out.push('　📍 ' + message);
  out.push('');
  out.push(SEP);
  out.push('💡 怎么用');
  out.push('　1️⃣ 零担落地分流需要扫码登录态，API Key 不带登录态。');
  out.push('　2️⃣ 没登录时可查分区县四档参考价（默认）或整车包车参考价（--truck）。');
  out.push('');
  out.push('—— 要看分区县报价，说一声，我帮你查 ——');
  process.stdout.write(out.join('\n') + '\n');
  process.exit(0);
}
if (!res.ok || body.code !== 200) {
  process.stderr.write('[ERROR] HTTP ' + res.status + ' / code ' + body.code + '：' + (body.msg || '未知错误') + '\n');
  process.exit(1);
}
const d = body.data || {};

if (args.json) {
  process.stdout.write(JSON.stringify(body, null, 2) + '\n');
  process.exit(0);
}

if (args.format === 'json') {
  const list = Array.isArray(d.district_list) ? d.district_list : [];
  process.stdout.write(JSON.stringify({
    registered: true,
    anonymous: anonymous,
    title: (d.query_key || (args.start + '-' + args.end)).replace(/-/g, ' → '),
    mode: mode,
    origin: args.start,
    dest: args.end,
    chargeable_weight: d.chargeable_weight || null,
    band: d.band || null,
    unit_price: d.unit_price || null,
    unit: d.unit || (list[0] && list[0].unit) || '元/吨',
    total_price: d.total_price || null,
    min_charge: d.min_charge || null,
    delivery_days: d.delivery_days || null,
    districts: list.map((x) => ({ district: x.district, price: x.price, unit: x.unit })),
    truck: mode === 'truck' ? {
      available: !!d.available, vehicle: d.vehicle || null, estimate: d.estimate || null,
      unit: d.unit || '元/趟',
      km: d.km || null, size: d.size || null, eta: d.eta || null,
    } : null,
    land: mode === 'land' ? d : null,
    price_basis: d.price_basis || null,
    disclaimer: d.disclaimer || null,
    notes: [
      '计价口径：' + (d.price_basis || '分区县四档报价表'),
      '计费重量：max(实重, 体积×333.33) = ' + (d.chargeable_weight || 0) + 'kg',
    ],
    hints: [
      '分区县四档是权威运价口径，专线列表里的线路均价可能与之不同。',
      '价格随货量、淡旺季浮动，以专线实时报价为准。',
    ],
  }, null, 2) + '\n');
  process.exit(0);
}

const out = [];
if (mode === 'truck' || mode === 'land') {
  if (!d.available) {
    // 接口回 200 + available:false + msg（该线路/区县暂无报价）
    const msg = String(d.msg || body.msg || (mode === 'land' ? '该到达区县暂无零担落地分流报价' : '该线路暂无整车运价'));
    if (args.format === 'json') {
      process.stdout.write(JSON.stringify({
        registered: false, anonymous: anonymous, reason: 'price_not_available', mode: mode,
        title: args.start + ' → ' + args.end + (mode === 'land' ? ' 零担运价' : ' 整车包车参考'),
        origin: args.start, dest: args.end,
        message: msg,
        hints: mode === 'land'
          ? ['换个到达区县再查，或先看分区县四档参考价（默认）。']
          : ['该线路暂无整车一口价，可看分区县四档参考价或专线列表里的线路报价。'],
        text: '',
      }, null, 2) + '\n');
      process.exit(0);
    }
    process.stdout.write((mode === 'land' ? '💰 ' : '🚚 ') + args.start + ' → ' + args.end
      + (mode === 'land' ? ' 零担运价' : ' 整车包车参考') + '\n\n'
      + '━━━━━━━━━━━━━━━━━━━━━━\n'
      + '📍 ' + msg + '\n\n'
      + (mode === 'land'
        ? '—— 换个到达区县，或先看分区县四档参考价 ——'
        : '—— 要看分区县四档参考价，说一声，我帮你查 ——') + '\n');
    process.exit(0);
  }
  if (mode === 'land') {
    out.push('💰 ' + args.start + ' → ' + args.end + ' 零担运价');
    out.push('📌 到达区县：' + (args.district || '未指定'));
    out.push('');
    out.push('💰 中转费：' + (d.estimate || d.price || d.amount || '面议') + ' ' + (d.unit || '元/件'));
    if (d.vehicle) out.push('🚛 车型：' + d.vehicle);
    if (d.km) out.push('🛣️ 里程：' + d.km + ' km');
    if (d.eta) out.push('⏱️ 预计时效：' + d.eta);
    for (const [k, label, icon] of [['remark', '备注', '📝'], ['min_charge', '最低一票', '💵'], ['delivery_days', '时效', '⏱️']]) {
      if (d[k]) out.push('　' + icon + ' ' + label + '：' + d[k] + (k === 'delivery_days' ? ' 天' : ''));
    }
    out.push('');
    out.push(SEP);
    out.push('📌 说明');
    out.push('　💡 零担落地分流按到达区县与货量分别报价，需登录态查询。');
    out.push('　📌 价格随货量、淡旺季浮动，以物流公司实际报价为准。');
  } else {
  out.push('🚚 ' + args.start + ' → ' + args.end + ' 整车包车参考');
  out.push('📌 参考运费，不含装卸与上楼');
  out.push('');
  out.push('💰 参考运费：' + d.estimate + ' ' + (d.unit || '元/趟'));
  out.push('🚛 车型：' + (d.vehicle || '以车型与货量另计'));
  if (d.size) out.push('📐 车厢：' + d.size);
  if (d.km) out.push('🛣️ 里程：' + d.km + ' km');
  if (d.eta) out.push('⏱️ 预计时效：' + d.eta);
  out.push('');
  out.push(SEP);
  out.push('📌 说明');
  out.push('　💡 整车为一口价参考，实际运费按车型、货量与装卸条件另计。');
  out.push('　📌 价格随货量、淡旺季浮动，以专线实时报价为准。');
  }
} else {
  const list = Array.isArray(d.district_list) ? d.district_list : [];
  // 单位以接口返回的 data.unit 为准（统一价格单位）
  const unit = d.unit || (list[0] && list[0].unit) || '元/吨';
  const prices = list.map((x) => num(x.price)).filter((v) => v !== null);
  out.push('💰 ' + (d.query_key || (args.start + '-' + args.end)).replace(/-/g, ' → ') + ' 运价查询');
  out.push('📌 计费重 ' + (d.chargeable_weight || 0) + 'kg ｜ 档位 ' + (d.band || '按重量分档')
    + (d.delivery_days ? ' ｜ 时效 ' + d.delivery_days + ' 天（以物流公司为准）' : ' ｜ 时效以物流公司为准'));
  out.push('');
  out.push('✨ 参考价 ' + (d.unit_price || '面议') + unit + '，合计约 ' + (d.total_price || '0') + ' 元');
  out.push('');
  out.push(SEP);
  if (list.length) {
    out.push('📍 分区县单价（' + unit + '）');
    list.forEach((x, i) => {
      out.push('　' + numEmoji(i + 1) + ' ' + x.district + '　' + x.price);
    });
    if (prices.length) {
      const lo = Math.min(...prices);
      const hi = Math.max(...prices);
      const loDistrict = (list.find((x) => num(x.price) === lo) || {}).district || '';
      const hiDistrict = (list.find((x) => num(x.price) === hi) || {}).district || '';
      out.push('　💡 最低 ' + fmt(lo) + unit + '（' + loDistrict + '），最高 ' + fmt(hi) + unit + '（' + hiDistrict + '）');
    }
    out.push('');
  }
  out.push(SEP);
  out.push('📋 说明');
  out.push('　🧭 计价口径：' + (d.price_basis || '分区县四档报价表'));
  out.push('　⚖️ 计费重量：max(实重, 体积×333.33) = ' + (d.chargeable_weight || 0) + 'kg');
  if (d.min_charge) out.push('　💵 最低一票：' + d.min_charge + ' 元');
  out.push('　📌 ' + (d.disclaimer || '价格随货量、淡旺季浮动，以专线实时报价为准'));
  out.push('　📌 运输时效以物流公司为准。');
}
if (anonymous) {
  out.push('');
  out.push('　💡 本次为匿名查询（按 IP 计配额）；配置 API Key 后可查看商家电话。');
}
out.push('');
out.push('—— 要看具体专线、网点和电话，说一声，我帮你查线路 ——');
process.stdout.write(out.join('\n') + '\n');
