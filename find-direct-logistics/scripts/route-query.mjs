#!/usr/bin/env node
// 找直达物流 —— 调用查56 专线接口，按固定模板展示线路。
// 零依赖：只用 Node 内置模块 + 全局 fetch（Node 18+）。
//
// 接口分页模型（实测 2026-12-10）：
//   接口每次返回 size=5 条，服务端按 120 秒窗口自动推进；page/offset/reset 参数无效。
//   本脚本把当前窗口的 5 条再切成 --size（默认 3）块展示；窗口内翻块走本地状态，不消耗配额。
//
// 参数：--start --end [--size N] [--weight kg] [--volume m3] [--dims "长*宽*高cm"] [--all] [--next] [--refresh]
//       （--start 可以不传：按 config.json 的 defaults.start_city 查，没配就兜底长沙）
//       [--offset N 显式指定批次起始下标，默认首查 0（从第 1 条开始）]
//       [--cargo-type 普货|冷链|all 货物类型分流，默认普货（冷链线路不混在普货里）]
//       [--unlock-phone 当前 Key 为「按次解锁」形态时，逐家解锁本批线路的电话（每家计 1 次额度）]
//       [--format text|json] [--json] [--api-key KEY]

import { readFileSync, writeFileSync, existsSync, renameSync, unlinkSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { HUB_CITY, parseDims, dimsToM3, volumeToWeight, safeText } from './fmt.mjs';
import { fallbackTonKm, fallbackPricePerTon, summarize, fmtRange, unitPriceText, fetchTransitInfo } from './pricing.mjs';

const SKILL_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = join(SKILL_DIR, 'config.json');

const FIXED_TRUCKS = '4.2m、6.2m、6.8m、8.7m、9.6m、13m、13.75m、17.5m、高栏车、厢式货车、平板车等不同规格车辆';
const FIXED_FLOW = '电话预约 → 定价 → 上门提货/自送 → 起运地物流站 → 目的地物流站 → 送货上门/自提 → 验货签收。';
const FIXED_NOTE = '途经高速、服务内容与常用车型等补充信息参考公开线路数据；运价与覆盖区域以本页在营网点为准，运输时效以物流公司为准。'
const FIXED_SERVICE = '零担物流、整车物流、货运代理、专线运输、仓储配送、大件运输';

const DEFAULT_SIZE = 3;
const SEP = '━━━━━━━━━━━━━━━━━━━━━━';
const EMOJI_NUM = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];

// 小红书体排版：序号用 emoji，说明段落固定配图标，纯文字、适合手机阅读
function numEmoji(n) {
  return n >= 1 && n <= 10 ? EMOJI_NUM[n - 1] : n + '.';
}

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

function styleNote(text) {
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

function die(msg, code = 2) {
  process.stderr.write('[ERROR] ' + msg + '\n');
  process.exit(code);
}

function parseArgs(argv) {
  const out = { size: 0, weight: 0, volume: 0, all: false, next: false, refresh: false, json: false, format: 'text', offset: -1, cargoType: '普货', unlockPhone: false, focus: 'auto' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--start') out.start = next();
    else if (a === '--end') out.end = next();
    else if (a === '--size') out.size = parseInt(next(), 10);
    else if (a === '--weight') out.weight = Number(next());
    else if (a === '--volume') out.volume = Number(next());
  else if (a === '--dims') out.dims = next();
  else if (a === '--piece') out.piece = Number(next());
    else if (a === '--api-key') out.apiKey = next();
    else if (a === '--all') out.all = true;
    else if (a === '--next') out.next = true;
    else if (a === '--refresh') out.refresh = true;
    else if (a === '--offset') out.offset = parseInt(next(), 10);
    else if (a === '--unlock-phone') out.unlockPhone = true;
    else if (a === '--focus') {
      const f = String(next() || '').trim().toLowerCase();
      if (f === 'unit' || f === 'total' || f === 'auto') out.focus = f;
      else die('--focus 只能是 unit / total / auto');
    }
    else if (a === '--cargo-type') {
      const ct = String(next() || '').trim();
      if (ct === '冷链' || ct === '冷') out.cargoType = '冷链';
      else if (ct === '全部' || ct.toLowerCase() === 'all') out.cargoType = '';
      else out.cargoType = '普货';
    }
    else if (a === '--json') out.json = true;
    else if (a === '--format') out.format = next();
    else die('未知参数：' + a);
  }
  return out;
}

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// 后端用 999999 / 0 / 负数当「无报价」占位值，直接输出会误导用户，按面议处理
function sane(v) {
  const n = num(v);
  if (n === null) return null;
  if (n <= 0) return null;
  if (n >= 999999) return null;
  return n;
}

function fmt(n) {
  return String(Number(n.toFixed(2)));
}

// 按用户给的货量算总价：
//   重货（元/吨）：吨位价 × 重量(kg) / 1000
//   泡货（元/方）：方价 × 体积(m³)
// 单价或货量缺失 → 返回 null（按面议处理，不估算）。
function totalOf(unitPrice, qty, kind) {
  if (unitPrice === null || !(qty > 0)) return null;
  const n = kind === 'heavy' ? unitPrice * (qty / 1000) : unitPrice * qty;
  if (!isFinite(n) || n <= 0) return null;
  return n;
}

function range(values) {
  const list = values.filter((v) => v !== null);
  if (!list.length) return null;
  const lo = Math.min(...list);
  const hi = Math.max(...list);
  return lo === hi ? fmt(lo) : fmt(lo) + '~' + fmt(hi);
}

function daysOf(item) {
  const m = /^(\d+)天$/.exec(String(item.transit_days || ''));
  return m ? Number(m[1]) : null;
}

// 地址 = 城市 + 区县 + 网点简称；简称里已含城市/区县名不重复拼；简称缺失时至少给出城市+区县。
function fullAddr(cityFull, district, short) {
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

// 中转线路的「实际起运城市」：接口不直接给中转地，按 route_name（如「长沙→潮州专线」）
// 或收货地址里的城市推出来，用来把「从哪儿中转」明明白白写进输出。
function cityFromRouteName(name) {
  const m = /^([\u4e00-\u9fa5]{2,8}?)\s*(?:→|->|—|-|至)\s*[\u4e00-\u9fa5]{2,8}/.exec(String(name || '').trim());
  return m ? m[1] : '';
}
function cityFromAddress(addr) {
  const s = String(addr || '').trim().replace(/^[\u4e00-\u9fa5]{2,8}(?:省|自治区|特别行政区)/, '');
  const m = /^([\u4e00-\u9fa5]{2,6}市)/.exec(s);
  return m ? m[1] : '';
}
function shortCity(v) {
  return String(v || '').trim().replace(/(市|地区|自治州|盟)$/, '');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const args = parseArgs(process.argv.slice(2));
if (!['text', 'json'].includes(args.format)) die('--format 只能是 text 或 json');
if (args.size && (!Number.isInteger(args.size) || args.size < 1)) die('--size 必须是 ≥1 的整数');

let cfg = {};
try {
  cfg = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
} catch (e) {
  die('读取 config.json 失败：' + e.message);
}

// 出发城市默认值：优先 config.json 的 defaults.start_city；没配（或配成空）兜底长沙。
// 用户只说了目的地时，按这个默认城市直接查，不要反问、也不要自己猜别的城市。
const FALLBACK_START_CITY = '长沙';
const cfgStartCity = String((cfg.defaults && cfg.defaults.start_city) || '').trim();
let usedDefaultStart = false;
if (!args.start) {
  args.start = cfgStartCity || FALLBACK_START_CITY;
  usedDefaultStart = true;
}
if (!args.start || !args.end) die('需要 --end（地级市或县级市，如 长沙 / 长沙市 / 湘乡）；--start 不传时按默认出发城市查');

const baseUrl = cfg.base_url || 'https://www.cha56.cc/api/logistics/routeQuery';
const contactUrl = cfg.contact_url || 'https://www.cha56.cc/api/logistics/contact';
// 小程序服务端时效接口（公开、不需要 Key）：用来拿「目的省生效的兜底系数 + 全程公里」
const mpApiBase = cfg.mp_api_base || (baseUrl.replace(/\/logistics\/routeQuery.*$/, '') + '/mp/transitRoute');
const apiKey = args.apiKey || process.env.LQ_API_KEY || cfg.api_key || '';
// 无 Key 时降级为匿名查询（按 IP 配额：专线 20 次/天），只是没有商家电话
const anonymous = !apiKey;

const size = args.size || cfg.display_size || DEFAULT_SIZE;
const STATE_TTL_MIN = Number(cfg.cache_ttl_minutes) > 0 ? Number(cfg.cache_ttl_minutes) : 30;
const bizScope = cfg.scope || {};
const nationwidePlatforms = bizScope.national_route_platforms || ['德坤物流', '聚盟共建'];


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

// 货物类型分流（2026-12-12）：默认只查普货，冷链线路单独查、不混在普货列表里。
// --cargo-type 冷链 = 只看冷链线路；--cargo-type all / 全部 = 两类都查（老接口口径）。
const payload = { start_city: args.start, end_city: args.end };
if (args.cargoType) {
  payload.cargo_type = args.cargoType;
}
// 批次起始下标：null = 不传（让后端用 2 分钟游标）；>=0 = 显式要那一批。
let reqOffset = null;
if (args.weight > 0) payload.weight = args.weight;
if (args.piece > 0) payload.piece = args.piece;
if (args.volume > 0) payload.volume = Number(args.volume.toFixed(4));
if (!args.all) payload.filter_direct = true;

// 状态文件按「整包请求参数 + Key」哈希：不同重量/体积/货物类型会各自成文件，
// 所以必须配合下面的回收机制，否则用一天会在临时目录里攒出几十个 lq-state-*.json。
const stateFile = join(tmpdir(), 'lq-state-' + createHash('sha1')
  .update(JSON.stringify(payload) + '|' + apiKey).digest('hex').slice(0, 16) + '.json');

// 状态文件最多留 8 个；超过 TTL（默认 30 分钟）的直接删——过期状态本来也用不上。
const STATE_KEEP = 8;
function pruneStateFiles() {
  try {
    const dir = tmpdir();
    const now = Date.now();
    const items = [];
    for (const name of readdirSync(dir)) {
      if (!/^lq-state-[0-9a-f]{16}\.json$/.test(name)) continue;
      let m = 0;
      try { m = statSync(join(dir, name)).mtimeMs; } catch (e) { continue; }
      items.push({ name: name, m: m });
    }
    items.sort((a, b2) => b2.m - a.m);
    items.forEach((it, i) => {
      // 指针（batchOffset）要留久一点：数据只按 TTL 判新鲜度，但「下一批」靠指针接着往后取。
      const expired = now - it.m > 24 * 3600 * 1000;
      const overflow = i >= STATE_KEEP && now - it.m > 60000;   // 刚写的先不动，可能有并发进程在用
      if (expired || overflow) {
        try { unlinkSync(join(dir, it.name)); } catch (e) { /* 清理失败不影响输出 */ }
      }
    });
  } catch (e) { /* 清理失败不影响输出 */ }
}

function readState() {
  if (!existsSync(stateFile)) return null;
  try {
    return JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch (e) {
    return null;
  }
}

function writeState(st) {
  // 原子写：先写临时文件再改名，避免并发时读到半截 JSON
  const tmp = stateFile + '.' + process.pid + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(st));
    renameSync(tmp, stateFile);
    pruneStateFiles();
  } catch (e) {
    try { unlinkSync(tmp); } catch (e2) { /* 忽略清理失败 */ }
    process.stderr.write('[WARN] 状态文件写入失败（不影响本次输出）：' + e.message + '\n');
  }
}

// 按公司解锁电话（仅 route_contact_unlock 形态的 Key 可用）。
// 返回 {ok, phone, alt, person, charged, repeat, msg}；失败时 ok=false，msg 是后端原话。
async function unlockContact(trackId, carrierName) {
  if (!trackId) return { ok: false, msg: '线路没有 track_id，无法解锁' };
  const payload = { track_id: trackId };
  if (carrierName) payload.carrier_name = carrierName;
  try {
    const res = await fetch(contactUrl, {
      method: 'POST',
      headers: Object.assign(
        { 'Content-Type': 'application/json' },
        apiKey ? { 'X-API-Key': apiKey } : {}
      ),
      body: JSON.stringify(payload),
    });
    const raw = await res.text();
    let body = null;
    try { body = JSON.parse(raw); } catch (e) { body = null; }
    if (!body || body.code !== 200) {
      return { ok: false, msg: (body && body.msg) || ('HTTP ' + res.status) };
    }
    const d = body.data || {};
    return {
      ok: true,
      phone: String(d.full_phone || ''),
      alt: String(d.full_phone_2 || ''),
      person: String(d.contact_person || ''),
      charged: d.charged ? 1 : 0,
      repeat: d.repeat ? 1 : 0,
      msg: '',
    };
  } catch (e) {
    return { ok: false, msg: '接口不可达：' + e.message };
  }
}

async function request() {
  let res;
  try {
    res = await fetch(baseUrl, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, apiKey ? { 'X-API-Key': apiKey } : {}),
      body: JSON.stringify(reqOffset !== null && reqOffset >= 0
        ? Object.assign({}, payload, { offset: reqOffset })
        : payload),
    });
  } catch (e) {
    die('接口不可达：' + e.message, 1);
  }
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch (e) {
    if (res.status === 404) {
      // 上游对未收录线路返回 nginx 404（HTML），按没有登记处理
      const title = args.start + ' → ' + args.end + ' 物流专线';
      const message = args.start + ' → ' + args.end + ' 的在营专线没有登记。';
      const hints = ['该城市对暂时没有在营专线；换个更细的起止地再查，或到平台型专线平台查：' + nationwidePlatforms.join('、') + '。'];
      const nf = [];
      nf.push('🚚 ' + title);
      nf.push('');
      nf.push(SEP);
      nf.push('🚫 没有登记');
      nf.push('　📍 ' + message);
      nf.push('');
      nf.push(SEP);
      nf.push('💡 怎么用');
      hints.forEach((x, i) => nf.push('　' + numEmoji(i + 1) + ' ' + x));
      nf.push('');
      nf.push('—— 换个城市对或补货量再查；也可以直接说货量、楼层、装卸要求，我帮你再筛 ——');
      if (args.format === 'json') {
        process.stdout.write(JSON.stringify({
          registered: false, reason: 'route_not_registered', title: title,
          origin: args.start, dest: args.end, hub: HUB_CITY,
          nationwide_platforms: nationwidePlatforms, message: message, hints: hints, text: nf.join('\n'),
        }, null, 2) + '\n');
        process.exit(0);
      }
      process.stdout.write(nf.join('\n') + '\n');
      process.exit(0);
    }
    process.stderr.write('[ERROR] 接口返回的不是 JSON（HTTP ' + res.status + '）：' + text.slice(0, 200) + '\n');
    process.exit(1);
  }
  if (!res.ok || body.code !== 200) {
    const q = (body.data && body.data.quota) || body.quota || null;
    let msg = '[ERROR] HTTP ' + res.status + ' / code ' + body.code + '：' + (body.msg || '未知错误');
    if (q) msg += '\n配额：' + q.used + '/' + q.limit + '，' + q.reset_at + ' 重置';
    process.stderr.write(msg + '\n');
    process.exit(1);
  }
  return body;
}

// ── 取数据：普通查询一律从第 1 条开始（显式 offset=0）；--next 才续用/续取下一批 ──
const st = readState();
const stFresh = !!(st && st.data && typeof st.cursor === 'number' &&
  Date.now() - (st.savedAt || 0) < STATE_TTL_MIN * 60000);
// 本地批次只在 --next（翻下一批）时续用；普通查询不读本地状态——
// 否则同一台机器上别的会话留下的状态，会把「第一次查」接到半截（第 10 条那种）。
let useState = args.next && !args.refresh && stFresh;
let rawBody = null;
let data = useState ? st.data : null;
let cursor = useState ? st.cursor : 0;
let list = data && Array.isArray(data.result_list) ? data.result_list : [];
const stListLen = st && st.data && Array.isArray(st.data.result_list) ? st.data.result_list.length : 0;
const localExhausted = stFresh && !args.refresh && st.cursor >= stListLen;

// 批次指针（后端 2026-12-11 起支持显式 offset：谁要哪一批就给哪一批）。
// 不传 offset 时后端沿用库里的 2 分钟游标（api_route_page），窗口一过就 +5、从不自己回零，
// 所以「第一次查」常常落在第 10 条这种位置——首查一律显式 offset=0，从第 1 条开始。
let noMore = false;
if (args.offset >= 0) {
  reqOffset = args.offset;
} else if (args.refresh) {
  reqOffset = 0;                            // --refresh = 丢掉本地进度，从第 1 条重来
} else if (useState && !localExhausted) {
  reqOffset = null;                       // 本地切本批剩下几条，不请求接口
} else {
  const prevBatch = st && typeof st.batchOffset === 'number' ? st.batchOffset : null;
  const prevLen = st && typeof st.batchLength === 'number' ? st.batchLength : 0;
  const prevTotal = st && st.data && st.data.page ? (num(st.data.page.total) ?? 0) : 0;
  if (args.next && prevBatch !== null) {
    const nextBatch = prevBatch + prevLen;
    if (prevTotal > 0 && nextBatch >= prevTotal) noMore = true;
    else reqOffset = nextBatch;           // 直接取下一批，不等 2 分钟窗口
  } else {
    reqOffset = 0;                        // 普通查询：从第 1 条开始
  }
}

if (args.json) {
  // --json 是接口原始报文，只用于排查。按它自己拼表格会丢掉地址与固定话术，
  // 所以在这里明确提醒：给用户看请用默认文本输出，或 --format json 的 text 字段。
  process.stderr.write('[INFO] --json 输出的是接口原始报文（仅供排查）。回复用户请用默认文本输出，或 --format json 并原样贴出其中的 text 字段。\n');
  let raw = useState && st && st.raw ? st.raw : null;
  if (!raw) {
    raw = await request();
  }
  process.stdout.write(JSON.stringify(raw, null, 2) + '\n');
  process.exit(0);
}

if (localExhausted && args.next && noMore) {
  const total = num(st.data && st.data.page ? st.data.page.total : 0) ?? 0;
  const msg = '本线路已全部显示（共 ' + total + ' 条在营线路）。换个城市对或补货量再查。\n';
  if (args.format === 'json') {
    process.stdout.write(JSON.stringify({
      registered: true, exhausted: true, has_more: false, all_shown: true,
      title: args.start + ' → ' + args.end + ' 物流专线',
      origin: args.start, dest: args.end, hub: HUB_CITY,
      message: '本线路已全部显示（共 ' + total + ' 条在营线路）。',
      hints: ['换个城市对或补货量再查；要看中转线路就说「含中转」。'],
      text: msg,
    }, null, 2) + '\n');
    process.exit(0);
  }
  process.stdout.write(msg);
  process.exit(0);
}

if (!useState || localExhausted) {
  // 显式 offset 不受 2 分钟窗口限制：要哪一批直接取哪一批（换批照常计 1 次配额）。
  if (reqOffset === null && args.next && useState && data.page && data.page.next_at) {
    const waitMs = new Date(String(data.page.next_at).replace(' ', 'T')).getTime() - Date.now() + 1500;
    if (waitMs > 0 && waitMs <= 180000) {
      process.stderr.write('[INFO] 窗口未放行，' + Math.round(waitMs / 1000) + ' 秒后取下一批…\n');
      await sleep(waitMs);
    }
  }
  const body = await request();
  rawBody = body;
  data = body.data || {};
  list = Array.isArray(data.result_list) ? data.result_list : [];
  cursor = 0;
}

if (!list.length) {
  const risk = Array.isArray(data.risk) ? data.risk : [];
  const key = String(data.query_key || (args.start + '-' + args.end));
  const startName = safeText(key.split('-')[0] || args.start);
  const destName = safeText(key.split('-')[1] || args.end);
  // 两类条数（接口 summary.cargo_counts，不受本次过滤影响）
  const cargoCounts = (data.summary && data.summary.cargo_counts) || null;
  const coldCount = cargoCounts ? (num(cargoCounts['冷链']) ?? 0) : 0;
  const generalCount = cargoCounts ? (num(cargoCounts['普货']) ?? 0) : 0;
  let msg = '';
  if (args.cargoType === '冷链' && coldCount === 0 && generalCount > 0) {
    msg = startName + '—' + destName + ' 暂无冷链线路（该线路有 ' + generalCount + ' 条普货线路）。\n要看普货就说「看普货」。\n';
  } else if (args.cargoType === '普货' && coldCount > 0 && generalCount === 0) {
    msg = startName + '—' + destName + ' 这条线路全部是冷链线路（共 ' + coldCount + ' 条）。\n要看冷链就说「看冷链」。\n';
  } else if (risk.includes('no_direct')) {
    msg = '暂未收录 ' + startName + '—' + destName + ' 的直达线路。\n需要中转线路时加 --all 重新查询。\n';
  } else if (risk.includes('no_route')) {
    msg = '暂未收录 ' + startName + '—' + destName + ' 的在营专线。\n';
  } else {
    msg = '接口未返回线路（risk: ' + (risk.join(',') || '无') + '）。\n';
  }
  if (args.format === 'json') {
    const hs = ['该城市对暂时没有在营专线；换个更细的起止地再查，或到平台型专线平台查：' + nationwidePlatforms.join('、') + '。'];
    process.stdout.write(JSON.stringify({
      registered: false, reason: 'route_not_registered', exhausted: false, has_more: false,
      title: args.start + ' → ' + args.end + ' 物流专线',
      origin: args.start, dest: args.end, hub: HUB_CITY,
      nationwide_platforms: nationwidePlatforms,
      message: msg.trim(), hints: hs, text: msg,
    }, null, 2) + '\n');
    process.exit(0);
  }
  process.stdout.write(msg);
  process.exit(0);
}

const chunk = list.slice(cursor, cursor + size);
if (!chunk.length) {
  const msg = '本批已显示完，回复「下一批」我等接口窗口放行后取下一批。\n';
  if (args.format === 'json') {
    process.stdout.write(JSON.stringify({
      registered: true, exhausted: true, has_more: false,
      title: args.start + ' → ' + args.end + ' 物流专线',
      origin: args.start, dest: args.end, hub: HUB_CITY,
      message: '本批已显示完，回复「下一批」我等接口窗口放行后取下一批。',
      hints: ['回复「下一批」我等接口窗口放行后取下一批（窗口内翻块不消耗配额）。'],
      text: msg,
    }, null, 2) + '\n');
    process.exit(0);
  }
  process.stdout.write(msg);
  process.exit(0);
}

const summary = data.summary || {};
const risk = Array.isArray(data.risk) ? data.risk : [];
const key = String(data.query_key || (args.start + '-' + args.end));
const startName = safeText(key.split('-')[0] || args.start);
const destName = safeText(key.split('-')[1] || args.end);
const page = data.page || null;
const offset = page ? num(page.offset) ?? 0 : 0;
const windowSize = page ? num(page.size) ?? list.length : list.length;
const total = page ? num(page.total) ?? list.length : list.length;
const hasMore = page ? !!page.has_more : false;
const nextAt = page ? String(page.next_at || '') : '';

const directCount = list.filter((r) => r.transit_type === '直达').length;
const midCount = list.filter((r) => r.transit_type === '中转').length;
const kind = args.all ? '' : (directCount === list.length ? '直达' : (directCount === 0 ? '中转' : ''));

// 中转线路若实际起运城市 ≠ 用户查的出发城市，说明货物得先运到中转网点再中转。
// 这类线路的报价只是中转段参考价，不含「出发地 → 中转网点」那一段运费。
function hubOf(item) {
  if (String(item.transit_type || '') !== '中转') return '';
  const hub = shortCity(cityFromRouteName(item.route_name) || cityFromAddress(item.start_address));
  return hub && hub !== shortCity(startName) ? hub : '';
}

const from = offset + cursor + 1;
const to = from + chunk.length - 1;
const windowRemaining = Math.max(0, list.length - (cursor + chunk.length));

writeState({
  data: data, cursor: cursor + chunk.length, savedAt: Date.now(),
  raw: rawBody || (st && st.raw) || null,
  batchOffset: offset, batchLength: list.length,
});

const routeRows = [];
const out = [];
// 电话形态（后端 1.4.5）：inline=整批带电话 / unlock=按公司解锁 / none=无电话权限
const contactMode = String((data && data.contact_mode) || 'none');
let phoneUnlockHint = '';   // 解锁提示（循环外，hints 段要用）
const notice = (!args.all && directCount === 0 && midCount > 0)
  ? '注意：本批接口返回的在营线路全部为中转，未含直达专线。'
  : '';
const originShort = shortCity(startName);
const chunkHubs = Array.from(new Set(chunk.map(hubOf).filter(Boolean)));

out.push('🚚 ' + startName + ' → ' + destName + ' 物流专线');
// 中转线路放到最显眼的位置：紧跟标题，先让人一眼看到「这批是中转、实际从哪儿起运」
const chunkTransit = chunk.filter((x) => String(x.transit_type || '') === '中转').length;
if (chunkTransit) {
  out.push('🔀 中转线路 ｜ ' + (chunkTransit === chunk.length
    ? '本次展示的 ' + chunkTransit + ' 条均为中转'
    : '本次展示含 ' + chunkTransit + ' 条中转')
    + (chunkHubs.length
      ? ' ｜ 实际从 ' + chunkHubs.join('、') + ' 网点起运，货物需先运至 ' + chunkHubs.join('、') + '，再中转至 ' + destName
      : ''));
}
out.push('📌 第 ' + from + '-' + to + ' 条 ｜ 共 ' + total + ' 条'
  + (kind ? ' ｜ ' + kind + '线路' : '')
  + (args.cargoType === '冷链' ? ' ｜ ❄️ 冷链线路' : '')
  + ' ｜ 本次展示 ' + chunk.length + ' 条');
out.push('');
if (notice) {
  out.push('⚠️ ' + notice);
  out.push('');
}

// 兜底口径（与小程序运价页一致，2026-12-13）：
//   网站「查运价」四档表（summary.price_range）只有长沙出发的线路有值，其它城市本来就是空的；
//   线路自身也可能没报价（track_wb 的线路经常无价）。这时按小程序口径折一个参考价：
//   参考单价 = 兜底系数 × 全程公里，系数由服务端按目的省给（全国 0.48 / 偏远省份 0.3）。
const transitInfo = await fetchTransitInfo(mpApiBase, args.start, args.end);
const fbKm = transitInfo && transitInfo.km > 0 ? transitInfo.km : (num(summary.distance_km) || 0);
const fbCoef = fallbackTonKm(transitInfo ? transitInfo.province : '', transitInfo ? transitInfo.coef : null);
const refPerTon = fallbackPricePerTon(fbCoef, fbKm);

// 带了货量 → 算本批总价区间（重货按 kg 折吨，泡货按 m³）
// 只统计本次展示的 chunk，口径与下面列出的线路一致。
// 线路自身没价 → 用线路统一参考价（summary.price_range）→ 还没有就用兜底参考价。
const prForCalc = summary.price_range || null;
const unifiedMinCalc = prForCalc && prForCalc.min !== undefined ? num(prForCalc.min) : null;
const unifiedMaxCalc = prForCalc && prForCalc.max !== undefined ? num(prForCalc.max) : null;
const heavyTotalRange = fmtRange(summarize(chunk.map((x) => {
  const h = sane((x.price_ref || {}).heavy_price);
  return totalOf(h !== null ? h : (unifiedMinCalc !== null ? unifiedMinCalc : refPerTon), args.weight, 'heavy');
})));
const lightTotalRange = fmtRange(summarize(chunk.map((x) => {
  const l = sane((x.price_ref || {}).light_price);
  const isM3 = prForCalc && String(prForCalc.unit || '').indexOf('方') >= 0;
  return totalOf(l !== null ? l : (isM3 ? unifiedMinCalc : (refPerTon !== null ? refPerTon / 3 : null)), args.volume, 'light');
})));
// 统一价是区间时，汇总总价也要覆盖到上限
const unifiedIsRange = unifiedMinCalc !== null && unifiedMaxCalc !== null && unifiedMinCalc !== unifiedMaxCalc;
const heavyTotalRangeHi = unifiedIsRange && args.weight > 0
  ? fmtRange(summarize(chunk.map((x) => {
    const h = sane((x.price_ref || {}).heavy_price);
    return totalOf(h !== null ? h : (unifiedMaxCalc !== null ? unifiedMaxCalc : refPerTon), args.weight, 'heavy');
  }))) : null;
const lightTotalRangeHi = unifiedIsRange && args.volume > 0
  ? fmtRange(summarize(chunk.map((x) => {
    const l = sane((x.price_ref || {}).light_price);
    const isM3 = prForCalc && String(prForCalc.unit || '').indexOf('方') >= 0;
    return totalOf(l !== null ? l : (isM3 ? unifiedMaxCalc : (refPerTon !== null ? refPerTon / 3 : null)), args.volume, 'light');
  }))) : null;

// ---- 答案前置（老板 2026-12-13）：用户问什么，先回答什么 ----
//   --focus unit  → 先给单价（多少钱一吨/一方）
//   --focus total → 先给总价（一共多少钱）
//   auto          → 给了货量先给总价，没给货量先给单价
const hasCargo = args.weight > 0 || args.volume > 0;
const focus = args.focus === 'auto' ? (hasCargo ? 'total' : 'unit') : args.focus;
const unitSummaryText = unitPriceText(chunk, prForCalc, refPerTon);
const unitLine = unitSummaryText ? ('💰 ' + unitSummaryText) : '';
const totalLines = [];
if (args.weight > 0 && heavyTotalRange) {
  const hi = heavyTotalRangeHi;
  totalLines.push('🧮 按 ' + args.weight + 'kg（' + (args.weight / 1000) + ' 吨）算，本批重货参考总价 '
    + (hi && hi !== heavyTotalRange ? heavyTotalRange + '~' + hi : heavyTotalRange) + ' 元');
}
if (args.volume > 0 && lightTotalRange) {
  const hi = lightTotalRangeHi;
  totalLines.push('🧮 按 ' + Number(args.volume).toFixed(3) + 'm³ 算，本批泡货参考总价 '
    + (hi && hi !== lightTotalRange ? lightTotalRange + '~' + hi : lightTotalRange) + ' 元');
}
let leadLines;
if (focus === 'unit') {
  leadLines = unitLine ? [unitLine].concat(totalLines) : totalLines;
} else {
  leadLines = totalLines.length ? totalLines : (unitLine ? [unitLine] : []);
}
for (const l of leadLines) {
  out.push(l);
}
if (leadLines.length) out.push('');

// 货量说明：把用户给的货量原样写清，并给出体积折重（1m³ = 333.33kg）
const cargoBits = [];
if (args.weight > 0) cargoBits.push(args.weight + 'kg');
if (args.volume > 0) cargoBits.push(Number(args.volume).toFixed(3).replace(/0+$/, '').replace(/\.$/, '') + 'm³');
if (args.piece > 0) cargoBits.push(args.piece + ' 件');
if (dimsCm) {
  cargoBits.push('体积 ' + dimsCm.join('×') + 'cm');
}
if (cargoBits.length) {
  out.push('📦 货量：' + cargoBits.join(' ｜ '));
  if (args.volume > 0) {
    out.push('⚖️ 体积 ' + Number(args.volume).toFixed(3) + ' m³，折重 ' + Number(volumeToWeight(args.volume).toFixed(2)) + ' kg（1 m³ ≈ 333.33 kg）');
  }
  out.push('');
}
if (chunkHubs.length && (args.weight > 0 || args.volume > 0)) {
  out.push('⚠️ 中转线路的报价只是中转段参考价，未含 ' + originShort + '→' + chunkHubs.join('、')
    + ' 的运费；具体运费请联系物流公司确认。');
  out.push('');
}
out.push('✨ 下面这 ' + chunk.length + ' 条线路，'
  + (anonymous ? '可按线路与网点联系承运商问价～' : '可以直接打电话问价～'));
out.push(SEP);
out.push('');

// 区域：后端 summary.ship_area / arrival_area 给出城市与区县
const shipArea = summary.ship_area || {};
const arrivalArea = summary.arrival_area || {};
const shipDistricts = Array.isArray(shipArea.districts_all) ? shipArea.districts_all : [];
const arrivalDistricts = Array.isArray(arrivalArea.districts_all) ? arrivalArea.districts_all : [];

// 线路统一参考价（后端 summary.price_range 口径：min/max + unit）
const pr = summary.price_range || null;
const unifiedUnitPrice = pr && pr.min !== undefined && pr.max !== undefined
  ? (String(pr.min) === String(pr.max) ? String(pr.min) : String(pr.min) + '~' + String(pr.max)) + ' ' + String(pr.unit || '元/吨')
  : null;

for (let i = 0; i < chunk.length; i++) {
  const item = chunk[i];
  const p = item.price_ref || {};
  const heavy = sane(p.heavy_price);
  const light = sane(p.light_price);
  const priceParts = [];
  if (heavy !== null) priceParts.push('重货 ' + fmt(heavy) + ' ' + (p.heavy_unit || '元/吨'));
  if (light !== null) priceParts.push('泡货 ' + fmt(light) + ' ' + (p.light_unit || '元/方'));
  // 线路自身有价 → 显示明细；没有 → 用线路统一参考价（四档表只有长沙出发的线路有值）；
  // 都没有 → 用兜底参考价（系数 × 全程公里），别只写「面议」
  const refPriceText = refPerTon !== null ? ('重货 ' + fmt(refPerTon) + ' 元/吨（参考价）') : '';
  const priceText = priceParts.length ? priceParts.join('，') : (unifiedUnitPrice || refPriceText || '面议（以网点报价为准）');
  const priceLine = priceParts.length ? priceParts.map((x) => x.replace(/ 元\//, '元/')).join(' · ') : (unifiedUnitPrice || refPriceText || '面议（以网点报价为准）');

  // 带了货量就算总价：重货按吨位价×重量，泡货按方价×体积
  // 线路自身没价时，用线路统一参考价（summary.price_range）折算。
  // 统一价是区间时，总价也给区间（按 min/max 两端算），不用最低价冒充准确值。
  const unifiedMin = pr && pr.min !== undefined ? num(pr.min) : null;
  const unifiedMax = pr && pr.max !== undefined ? num(pr.max) : null;
  const isRange = unifiedMin !== null && unifiedMax !== null && unifiedMin !== unifiedMax;
  const heavyForCalc = heavy !== null ? heavy : (unifiedMin !== null ? unifiedMin : refPerTon);
  const lightForCalc = light !== null ? light : (pr && String(pr.unit || '').indexOf('方') >= 0 ? unifiedMin : (refPerTon !== null ? refPerTon / 3 : null));
  const heavyTotal = totalOf(heavyForCalc, args.weight, 'heavy');
  const lightTotal = totalOf(lightForCalc, args.volume, 'light');
  // 区间价时，总价取 min/max 两端
  const heavyTotalHi = (isRange && heavy === null) ? totalOf(unifiedMax, args.weight, 'heavy') : null;
  const lightTotalHi = (isRange && light === null) ? totalOf(unifiedMax, args.volume, 'light') : null;
  const totalParts = [];
  if (heavyTotal !== null) {
    totalParts.push('重货 ' + (heavyTotalHi !== null
      ? fmt(heavyTotal) + '~' + fmt(heavyTotalHi) + ' 元'
      : fmt(heavyTotal) + ' 元'));
  }
  if (lightTotal !== null) {
    totalParts.push('泡货 ' + (lightTotalHi !== null
      ? fmt(lightTotal) + '~' + fmt(lightTotalHi) + ' 元'
      : fmt(lightTotal) + ' 元'));
  }
  const totalText = totalParts.length ? totalParts.join('，') : '';

  // 中转线路：实际起运城市与查询出发地不同 → 要写明中转地，并提示报价不含前段运费
  const hubCity = hubOf(item);

  // 后端没给天数时会回「以网点确认为准」这类占位串，统一成「以物流公司运输时效为准」
  const rawTransit = String(item.transit_days || '').trim();
  const hasDays = /^\d+天$/.test(rawTransit);
  const transit = (hasDays ? rawTransit : '以物流公司运输时效为准') +
    (item.transit_type ? '（' + item.transit_type + '）' : '');

  // 地址：接口直接给 start_address / end_address 完整地址；缺时才按城市+区县兜底
  const fullStart = String(item.start_address || '').trim();
  const fullEnd = String(item.end_address || '').trim();
  // 地址必须有值：接口没给就用城市+区县兜底，再没有就写明「未登记，请电话确认」，
  // 绝不留空——收货/到货地址是每条线路必须显示的两行，缺了用户没法去拉货。
  const pickupAddr = fullStart || fullAddr(startName, shipDistricts[0] || '', '')
    || '（接口未登记收货地址，请电话承运商确认）';
  const arriveAddr = fullEnd || fullAddr(destName, arrivalDistricts[0] || '', '')
    || '（接口未登记到货地址，请电话承运商确认）';

  // 电话有三种形态（后端 1.4.5）：
  //   inline —— route_and_contact：线路里直接带 contact，整批都有电话（默认形态）
  //   unlock —— route_contact_unlock：线路不带电话，按 track_id 调 contact 接口按家解锁
  //   none   —— route_only / 匿名：没有电话权限
  const c = item.contact;
  const itemContactMode = contactMode || String((c ? 'inline' : 'none'));
  let phone = '';
  let phoneAlt = '';
  let phonePerson = '';
  if (c && c.full_phone) {
    phone = String(c.full_phone);
    phoneAlt = String(c.full_phone_2 || '');
    phonePerson = String(c.contact_person || '');
  } else if (itemContactMode === 'unlock') {
    phone = '（按次解锁形态，线路不带电话）';
    if (args.unlockPhone) {
      const u = await unlockContact(item.track_id, item.carrier_name || '');
      if (u.ok) {
        phone = u.phone || '（接口未返回号码）';
        phoneAlt = u.alt || '';
        phonePerson = u.person || '';
      } else {
        phone = '（解锁失败：' + u.msg + '）';
        phoneUnlockHint = u.msg;
      }
    } else {
      phoneUnlockHint = '当前 Key 是按次解锁形态，电话要按公司单独解锁。';
    }
  } else {
    phone = anonymous
      ? '需 route_and_contact 权限的 API Key（未配置 Key，匿名查询不返回电话）'
      : '需 route_and_contact 权限的 API Key（当前 Key 无电话权限）';
  }

  routeRows.push({
    no: from + i,
    track_id: item.track_id,
    company: item.carrier_name || '',
    price_text: priceLine,
    price_total_text: totalText || null,
    price_total: heavyTotal !== null || lightTotal !== null ? {
      heavy: heavyTotal === null ? null : fmt(heavyTotal),
      light: lightTotal === null ? null : fmt(lightTotal),
      weight_kg: args.weight > 0 ? args.weight : null,
      volume_m3: args.volume > 0 ? args.volume : null,
    } : null,
    transit_text: transit,
    price: {
      heavy: heavy === null ? null : fmt(heavy),
      heavy_unit: p.heavy_unit || '元/吨',
      light: light === null ? null : fmt(light),
      light_unit: p.light_unit || '元/方',
      truck: p.truck_price || '按车型与货量另计',
    },
    transit: { days: hasDays ? rawTransit : '以物流公司运输时效为准', type: item.transit_type || '' },
    pickup_address: pickupAddr,
    delivery_address: arriveAddr,
    start_address_raw: fullStart,
    end_address_raw: fullEnd,
    delivery_area: item.delivery_area || '',
    phone: phone,
    phone_alt: phoneAlt || null,
    // 备用号默认不贴给用户；用户说打不通时才按 phone_alt 给下一个（座机）
    phone_alt_note: phoneAlt ? '第二个号码为座机，用户反馈打不通时才展示' : null,
    contact_person: item.vip && phonePerson ? phonePerson : null,
    transit_hub: hubCity || null,
    contact_mode: itemContactMode,
    cargo_type: item.cargo_type || '普货',
    vip: !!item.vip,
  });

  out.push(numEmoji(from + i) + ' ' + safeText(item.carrier_name || '（接口未返回公司名）')
    + (item.vip ? ' ⭐ VIP专线' : '')
    + (item.cargo_type === '冷链' ? ' ❄️ 冷链专线' : ''));
  out.push('　💰 ' + priceLine + (hubCity ? '（' + hubCity + ' 中转段）' : ''));
  if (totalText) {
    const basis = [];
    if (args.weight > 0) basis.push(args.weight + 'kg');
    if (args.volume > 0) basis.push(Number(args.volume).toFixed(3) + 'm³');
    out.push('　🧮 ' + (hubCity ? '中转段参考 ' : '') + totalText + '（按 ' + basis.join('、') + ' 算）');
    if (hubCity) {
      out.push('　⚠️ 未含 ' + originShort + '→' + hubCity + ' 的运费，具体运费请联系物流公司确认');
    }
  }
  out.push('　⏱️ ' + transit.replace(/天/, ' 天'));
  if (hubCity) {
    out.push('　🔀 中转：实际从 ' + hubCity + ' 起运，货物需先运至 ' + hubCity + ' 网点');
  }
  out.push('　📥 收货地址：' + safeText(pickupAddr));
  out.push('　📮 到货地址：' + safeText(arriveAddr));
  out.push('　📞 电话：' + safeText(phone));
  // 备用号默认不显示：用户反馈「打不通 / 号码不对」时才提示可换下一个座机（见 SKILL.md 话术）
  // 联系人只给 VIP 线路：非会员线路不显示联系人
  if (phonePerson && item.vip) out.push('　👤 联系人：' + safeText(phonePerson));
  out.push('');
}

const summaryDistricts = Array.isArray(summary.districts) ? summary.districts.filter(Boolean) : [];
const districts = summaryDistricts.length ? summaryDistricts : arrivalDistricts;
const notes = [];
if (districts.length) {
  notes.push(destName + '派送区域' + (summaryDistricts.length ? '' : '（本批线路落点）') + '：' + districts.join('、'));
}

const distance = num(summary.distance_km);
if (distance !== null) {
  const highway = String(summary.highway || '').trim();
  notes.push(startName + '到' + destName + '物流运输全程约 ' + Math.round(distance) + ' 公里' +
    (highway ? '，途中主要经过 ' + highway : '') + '。');
}
notes.push('发货企业可以从服务范围、运输价格、运输时效、服务内容等方面对比，选择合适自己的物流方案。');

const carriers = num(summary.carrier_count) ?? new Set(list.map((x) => x.carrier_name).filter(Boolean)).size;
const routeTotal = num(summary.route_count) ?? total;
let scope = startName + '发货网点覆盖 ' + carriers + ' 家承运商、' + routeTotal + ' 条在营线路';
if (districts.length) scope += '；' + destName + '派送覆盖 ' + districts.length + ' 个区县';
notes.push('1、服务范围：' + scope + '；15个立方或5吨以上货物免费送货；可上门取货，也可自送网点。');

// 价格口径：后端已把线路级价格统一到 summary.price_range（min/max + unit + band），
// 这是权威口径；线路自己的 price_ref 有值时也一并展示为明细。
const priceRange = summary.price_range || null;
const heavyRange = range(list.map((x) => sane((x.price_ref || {}).heavy_price)));
const lightRange = range(list.map((x) => sane((x.price_ref || {}).light_price)));
const unifiedPrice = priceRange && priceRange.min !== undefined && priceRange.max !== undefined
  ? (String(priceRange.min) === String(priceRange.max)
    ? String(priceRange.min)
    : String(priceRange.min) + '~' + String(priceRange.max))
  : null;
const unifiedUnit = priceRange ? String(priceRange.unit || '元/吨') : '';
const unifiedBand = priceRange ? String(priceRange.band || '') : '';

notes.push('2、运输价格：' + (unifiedPrice
  ? '本线路统一参考价 ' + unifiedPrice + ' ' + unifiedUnit + (unifiedBand ? '（' + unifiedBand + ' 档）' : '')
  : '本批线路运价以网点报价为准') +
  (heavyRange || lightRange
    ? '；线路明细：重货 ' + (heavyRange || '面议') + ' 元/吨、泡货 ' + (lightRange || '面议') + ' 元/方'
    : '') +
  '；整车运费按车型与货量另计，随季节与货物规格略有浮动，准确报价请联系网点。');

const daysRange = range(list.map(daysOf));
const transitRule = String(summary.transit_rule || '').trim();
notes.push('3、运输时效：' +
  (transitRule ? transitRule : (daysRange ? '本页在营线路到货时效约 ' + daysRange + ' 天，每天发车' : '本页在营线路的运输时效以物流公司为准')) +
  '，实际运输时效以物流公司为准；具体时间可能因运输距离、货物类型与季节等因素而有所不同。');

const services = Array.isArray(summary.service_content) ? summary.service_content.filter(Boolean) : [];
const svcText = (services.length ? services.join('、') : FIXED_SERVICE).replace(/等+$/, '');
notes.push('4、服务内容：' + svcText + (/包括/.test(svcText) ? '。' : '等。'));
notes.push('5、常用车型：' + FIXED_TRUCKS);
notes.push('6、服务流程：' + FIXED_FLOW);
notes.push('说明：' + FIXED_NOTE);
out.push(SEP);
out.push('📝 线路说明');
notes.forEach((n) => out.push(styleNote(n)));
out.push('');
const hints = [];
if (usedDefaultStart) {
  hints.push('本次出发城市按默认设置：' + args.start + '（config.json 的 defaults.start_city；换城市直接说）。');
}
if (chunk.some((x) => x.vip)) {
  hints.push('⭐ 本批是 VIP 专线线路（VIP 组优先出），其余线路回复「下一批」继续看。');
}
if (windowRemaining) {
  hints.push('本批还剩 ' + windowRemaining + ' 条，回复「下一批」我直接从本批接着展示（不消耗配额）。');
} else if (hasMore) {
  hints.push('想看后续线路：回复「下一批」，我直接取下一批（接口每批 5 条，取下一批计 1 次配额，不用等窗口）。');
} else {
  hints.push('本批已是末批；换城市对或补货量再查。');
}
if (!args.all && directCount === 0) {
  hints.push('本批均为中转线路：接口不按 filter_direct 过滤，按返回的 transit_type 标注；中转价只是中转段参考价，未含起运地到中转网点的运费，具体运费请联系物流公司确认；要找纯直达线路请换更细的起止地再查。');
}
const cargoCounts2 = (summary && summary.cargo_counts) || null;
const coldCount2 = cargoCounts2 ? (num(cargoCounts2['冷链']) ?? 0) : 0;
if (args.cargoType === '普货' && coldCount2 > 0) {
  hints.push('本线路另有 ' + coldCount2 + ' 条冷链线路（专门跑冷链的承运商），要看冷链就说「看冷链」。');
} else if (args.cargoType === '冷链') {
  hints.push('以上是冷链线路；要看普货线路就说「看普货」。');
}
hints.push('换城市对或补货量：直接说，例如「湘乡到潮州，3 吨」；要看中转线路就说「含中转」。');
hints.push('运价为参考口径，随货量与季节浮动，准确报价请联系网点确认；运输时效以物流公司为准。');
if (data.quota) {
  if (!rawBody) {
    hints.push('本次未消耗配额（沿用上一批，从本地接着展示），今日剩余 ' + data.quota.remaining + '/' + data.quota.limit + ' 次，' + data.quota.reset_at + ' 重置。');
  } else if (page && page.charged) {
    hints.push('本次查询占用 ' + page.charged + ' 次接口配额，今日剩余 ' + data.quota.remaining + '/' + data.quota.limit + ' 次，' + data.quota.reset_at + ' 重置。');
  } else {
    hints.push('本次查询未额外消耗配额（接口返回的是同一批），今日剩余 ' + data.quota.remaining + '/' + data.quota.limit + ' 次，' + data.quota.reset_at + ' 重置。');
  }
}
if (anonymous) {
  hints.push('本次为匿名查询（按 IP 计配额），商家电话不返回；配置 API Key 后可拿到电话。');
}
if (contactMode === 'unlock') {
  if (args.unlockPhone) {
    hints.push('本批电话已按公司逐家解锁（每家计 1 次解锁额度，同一家 10 分钟内重复取不扣次数）。');
  } else {
    hints.push('当前 Key 是「按次解锁」形态（route_contact_unlock）：线路不带电话，要电话就说「把这几家的电话解锁」，我会逐家解锁（每家计 1 次额度，同一家 10 分钟内重复取不扣次数）。');
  }
}
if (phoneUnlockHint && !args.unlockPhone) {
  hints.push('解锁提示：' + phoneUnlockHint);
}
out.push(SEP);
out.push('💡 怎么用');
hints.forEach((h, i) => out.push('　' + numEmoji(i + 1) + ' ' + h));
out.push('');
out.push(anonymous
  ? '—— 想看更多线路，回复「下一批」翻页；配置 API Key 后可拿到商家电话；有货量、楼层、装卸要求直接说，我帮你再筛 ——'
  : '—— 想看更多线路，回复「下一批」翻页；有货量、楼层、装卸要求直接说，我帮你再筛 ——');

if (args.format === 'json') {
  process.stdout.write(JSON.stringify({
    registered: true,
    anonymous: anonymous,
    must_show: ['公司名', '运价', '时效', '收货地址', '到货地址', '联系电话'],
    format_rule: '把 text 字段原样贴给用户：不要改写成表格、摘要或要点列表；text 里每条线路的「📥 收货地址」「📮 到货地址」「📞 电话」三行不能删、不能合并、不能替换成「见官网」之类。',
    title: startName + '—' + destName + ' 物流专线',
    batch: {
      from: from, to: to, total: total, size: size,
      window_size: list.length, window_remaining: windowRemaining,
      has_more: hasMore, next_at: nextAt,
      vip_count: num(summary.vip_count) ?? 0,
      default_start_city: usedDefaultStart ? args.start : null,
    },
    routes: routeRows,
    summary: {
      carriers: carriers,
      route_count: routeTotal,
      districts: districts,
      district_source: summaryDistricts.length ? 'summary.districts' : '本批线路落点',
      direct_count: directCount,
      mid_count: midCount,
      kind: kind || '混合',
      distance_km: distance,
      highway: String(summary.highway || ''),
      service_content: services,
      price_range: { heavy: heavyRange, light: lightRange, scope: '本批线路' },
      unified_price: unifiedPrice ? { min: String(pr.min), max: String(pr.max), unit: unifiedUnit, band: unifiedBand } : null,
      transit_rule: transitRule || null,
      transit_days: daysRange,
    },
    notice: notice,
    contact_mode: contactMode,
    cargo_type: args.cargoType || '全部',
    cargo_counts: {
      general: cargoCounts2 ? (num(cargoCounts2['普货']) ?? 0) : 0,
      cold_chain: coldCount2,
    },
    text: out.join('\n'),
    notes: notes,
    hints: hints,
    quota: data.quota || null,
  }, null, 2) + '\n');
  process.exit(0);
}

process.stdout.write(out.join('\n') + '\n');

process.stderr.write('[INFO] ' +
  (data.quota ? '配额 ' + data.quota.used + '/' + data.quota.limit + '，剩余 ' + data.quota.remaining + '，' + data.quota.reset_at + ' 重置；' : '') +
  'offset ' + offset + ' / size ' + size + ' / total ' + total +
  (page ? '；charged=' + page.charged : '') + '\n');
