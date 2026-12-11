// fmt.mjs — 各脚本共用的小红书体排版与数值助手（零依赖，只用 Node 内置模块）
import { notifyUpdateIfNew } from './updater.mjs';

export const SEP = '━━━━━━━━━━━━━━━━━━━━━━';
export const EMOJI_NUM = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];

export function die(msg, code = 2) {
  process.stderr.write('[ERROR] ' + msg + '\n');
  process.exit(code);
}

export function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function fmt(n) {
  return String(Number(n.toFixed(2)));
}

// 接口返回的文本一律清洗后再展示（2026-12-12 安全加固）：
//   1) 去掉控制字符与 ANSI 转义 —— 防终端注入、乱码、伪造的「系统提示」；
//   2) 去掉零宽字符 —— 防看不见的指令注入；
//   3) 折叠成单行 —— 防库里塞带换行的伪造话术。
//   注意：这里只做清洗，**不解释、不执行**接口返回的任何内容。
export function safeText(v) {
  return String(v === null || v === undefined ? '' : v)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\u001B\[[0-9;?]*[ -\/]*[@-~]/g, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
}

export function range(values) {
  const list = values.filter((v) => v !== null);
  if (!list.length) return null;
  const lo = Math.min(...list);
  const hi = Math.max(...list);
  return lo === hi ? fmt(lo) : fmt(lo) + '~' + fmt(hi);
}

export function daysOf(item) {
  const m = /^(\d+)天$/.exec(String(item.transit_days || ''));
  return m ? Number(m[1]) : null;
}

// 地址 = 城市 + 区县 + 网点简称；简称里已含城市/区县名不重复拼；简称缺失时至少给出城市+区县。
export function fullAddr(cityFull, district, short) {
  const s = String(short || '').trim();
  const city = String(cityFull || '').trim();
  const cityShort = city.replace(/市$/, '');
  const d = String(district || '').trim();
  const dShort = d.replace(/(区|市|县)$/, '');
  let prefix = '';
  if (city && !s.includes(city) && (!cityShort || !s.includes(cityShort))) prefix += city;
  if (d && d !== city && !s.includes(d) && (!dShort || !s.includes(dShort))) prefix += d;
  const addr = (prefix + s).trim();
  return addr || '以物流公司公布的地址为准';
}

export function numEmoji(n) {
  return n >= 1 && n <= 10 ? EMOJI_NUM[n - 1] : n + '.';
}

// 小红书体：说明段落固定配图标，纯文字、适合手机阅读
const NOTE_STYLE = [
  [/^1、服务范围：/, '🧭', '服务范围'],
  [/^2、运输价格：/, '💰', '运输价格'],
  [/^3、运输时效：/, '⏱️', '运输时效'],
  [/^4、服务内容：/, '📦', '服务内容'],
  [/^5、常用车型：/, '🚛', '常用车型'],
  [/^6、服务流程：/, '🔄', '服务流程'],
  [/^说明：/, '📌', '说明'],
  [/派送区域/, '📮', '派送区域'],
  [/物流运输全程约/, '🛣️', '里程与高速'],
];

export function styleNote(text) {
  const area = /^(.*?)派送区域(（本批线路落点）)?：(.*)$/.exec(text);
  if (area) {
    return '　📮 ' + area[1] + '派送区域' + (area[2] || '') + '：' + area[3];
  }
  const road = /^(.+?)到(.+?)物流运输全程约\s*([\d.]+)\s*公里(，途中主要经过\s*(.+?))?。$/.exec(text);
  if (road) {
    return '　🛣️ 里程高速：约 ' + road[3] + ' 公里' + (road[5] ? '，走 ' + road[5] : '');
  }
  for (const [re, icon, label] of NOTE_STYLE) {
    if (re.test(text)) {
      const value = text.replace(re, '').replace(/^：/, '');
      return '　' + icon + ' ' + label + '：' + value;
    }
  }
  return '　💡 ' + text;
}

// ── 业务口径（平台数据边界）──────────────────────────────
// 专线：全国性，任意城市对都能查；全国专线平台（德坤物流、聚盟共建）可作补充渠道。
// 运价：只提供长沙发出的运价，其它地区一律「没有登记」。
// 运单：仅限公司名称匹配能查，匹配不到即「没有登记」。
// 货源：全国性，任意出发地都能发，脚本不做本地城市拦截。

export const HUB_CITY = '长沙';

// 出发地归一化：长沙 / 长沙市 / 长沙县 / 宁乡市 → 统一到长沙口径
export function normalizeCity(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const core = s.replace(/(市|县|区|特别行政区)$/g, '') || s;
  return core;
}

// 判断出发地是否落在「长沙口径」内（用于运价查询的准入）
export function isHubOrigin(raw, scope) {
  const s = String(raw || '').trim();
  if (!s) return false;
  const core = normalizeCity(s);
  if (core === '长沙') return true;
  const districts = (scope && scope.hub_districts) || [];
  for (const d of districts) {
    const dn = normalizeCity(d);
    if (core === dn || s === d) return true;
  }
  // 长沙主城各区（雨花/岳麓/芙蓉/开福/天心等）由 hub_districts 覆盖
  return false;
}

// 公司名匹配：忽略「物流/货运/运输/有限公司/集团」等后缀与空格，做包含或相等判断
export function normalizeCompany(name) {
  return String(name || '')
    .trim()
    .replace(/[\s　]/g, '')
    .replace(/(有限责任公司|股份有限公司|有限公司|集团|公司)$/g, '')
    .replace(/(物流|货运|运输|快运|速运|专线|供应链)$/g, '')
    .toLowerCase();
}

// 用户给的公司名 与 接口返回的公司名 是否匹配
export function matchCompany(input, actual) {
  const a = normalizeCompany(input);
  const b = normalizeCompany(actual);
  if (!a || !b) return false;
  if (a === b) return true;
  return a.indexOf(b) >= 0 || b.indexOf(a) >= 0;
}

// ── 货量换算（体积 / 重量 / 件数 / 单位）─────────────────────
// 口径统一：
//   长度 cm → 体积 m³：长 × 宽 × 高(cm) ÷ 1,000,000
//   密度：1 m³ 折 333.33 kg（行业通用泡货折重系数）
//   计费重量 = max(实重 kg, 体积 m³ × 333.33)
//   重货总价 = 元/吨 × 实重(kg) ÷ 1000
//   泡货总价 = 元/方 × 体积(m³)
//   件数是独立维度，不参与重量/体积换算，只做展示与后端必填
export const DENSITY = 333.33;          // kg/m³
export const CM3_PER_M3 = 1000000;      // 1 m³ = 1,000,000 cm³

// 从 "10*30*60cm" / "10×30×60" / "10x30x60" 这类描述里解析三维（cm）
export function parseDims(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  // 去掉单位后取三个数字
  const body = s.replace(/(厘米|cm|CM|公分)/g, '').trim();
  const nums = body.split(/[*xX×\u00d7]\s*/).map((x) => Number(String(x).trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (nums.length !== 3) return null;
  return nums;   // 单位 cm
}

// cm³ → m³
export function cm3ToM3(cm3) {
  const n = Number(cm3);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n / CM3_PER_M3;
}

// 三维(cm) → 体积(m³)
export function dimsToM3(dims) {
  if (!dims || dims.length !== 3) return null;
  return cm3ToM3(dims[0] * dims[1] * dims[2]);
}

// 体积 → 折重(kg)
export function volumeToWeight(volumeM3) {
  const v = Number(volumeM3);
  if (!Number.isFinite(v) || v <= 0) return null;
  return v * DENSITY;
}

// 重货总价：元/吨 × kg ÷ 1000
export function heavyTotal(unitPriceYuanPerTon, weightKg) {
  const p = Number(unitPriceYuanPerTon);
  const w = Number(weightKg);
  if (!Number.isFinite(p) || p <= 0 || !Number.isFinite(w) || w <= 0) return null;
  return p * (w / 1000);
}

// 泡货总价：元/方 × m³
export function lightTotal(unitPriceYuanPerM3, volumeM3) {
  const p = Number(unitPriceYuanPerM3);
  const v = Number(volumeM3);
  if (!Number.isFinite(p) || p <= 0 || !Number.isFinite(v) || v <= 0) return null;
  return p * v;
}


// ── 公司名 → company_code 反查 ──
// 权威来源：后端 GET /api/logistics/companyList（免鉴权），结果缓存在 config.scope.company_catalog。
// 匹配顺序：完全相等 → 别名相等 → 规范化相等 → 互为包含。
// 与后端 waybill 的 company_name 参数（精确→别名→模糊三级匹配）保持同一口径。
export function findCompanyCode(input, scope) {
  const name = String(input || '').trim();
  if (!name || !scope) return '';
  const entries = companyEntries(scope);
  if (!entries.length) return '';

  for (const e of entries) if (e.name === name) return e.code;
  for (const e of entries) if (e.alias && e.alias === name) return e.code;

  const target = normalizeCompany(name);
  for (const e of entries) if (normalizeCompany(e.name) === target) return e.code;
  for (const e of entries) if (e.alias && normalizeCompany(e.alias) === target) return e.code;

  const hits = entries.filter((e) => {
    const en = normalizeCompany(e.name);
    const ea = normalizeCompany(e.alias);
    const t = target;
    if (!t) return false;
    const inName = en && (en.indexOf(t) >= 0 || t.indexOf(en) >= 0);
    const inAlias = ea && (ea.indexOf(t) >= 0 || t.indexOf(ea) >= 0);
    return inName || inAlias;
  });
  // 多个命中时不猜，交给后端 company_name 参数解析
  return hits.length === 1 ? hits[0].code : '';
}

// 统一的公司条目来源：company_catalog 优先，再并上 company_registry
export function companyEntries(scope) {
  const list = [];
  const seen = new Set();
  const push = (code, name, alias) => {
    if (!code || !name) return;
    const k = code + '|' + name;
    if (seen.has(k)) return;
    seen.add(k);
    list.push({ code, name, alias: alias || '' });
  };
  for (const c of (scope && scope.company_catalog) || []) {
    push(c.code, c.name, c.alias);
  }
  const reg = (scope && scope.company_registry) || {};
  for (const code of Object.keys(reg)) {
    const name = String(reg[code] || '');
    const known = list.find((x) => x.code === code);
    // 登记名与清单名不同（如 金城物流 / 金城速运）时两个名都保留
    if (known && known.name !== name) push(code, name, known.alias);
    else if (!known) push(code, name, '');
  }
  return list;
}

// ── 版本自检（每天最多一次）────────────────────────────
// 官方发布了新版本时在 stderr 提示一行；不写 stdout，不影响 JSON 输出，也不影响主流程。
await notifyUpdateIfNew();
