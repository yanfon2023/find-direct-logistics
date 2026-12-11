#!/usr/bin/env node
// 找直达物流 —— 通用 MCP Server（stdio，零依赖）
//
// 把「找直达物流」技能包直接变成任意 MCP 客户端可用的工具：
//   Claude Desktop / Cursor / Qwen Code / opencode / Cherry Studio / 其它 MCP 客户端
// 启动方式：node mcp/server.mjs
// 零依赖：只用 Node 内置模块 + 全局 fetch（Node 18+），不需要 npm install。
//
// 协议：MCP over stdio，JSON-RPC 2.0，每行一条消息。
// 工具与技能脚本一一对应，输出与技能完全一致（同一套脚本、同一套话术、同一套安全清洗）。

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = join(HERE, '..');
const SCRIPTS = join(SKILL_DIR, 'scripts');
const SERVER_NAME = 'find-direct-logistics';
const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL = '2024-11-05';

function loadConfig() {
  try {
    return JSON.parse(readFileSync(join(SKILL_DIR, 'config.json'), 'utf8'));
  } catch (e) {
    return {};
  }
}
const CFG = loadConfig();

// 版本号跟随 config.json 的 version，避免与技能版本脱节
const SERVER_VERSION = String((CFG && CFG.version) || '0.0.0');


function resolveApiKey(explicit) {
  const k = String(explicit || process.env.LQ_API_KEY || CFG.api_key || '').trim();
  return k;
}

// 跑技能脚本：stdout 是结果（--format json 时是 JSON），stderr 是提示行
function runScript(script, args) {
  return new Promise((resolve) => {
    let p;
    try {
      p = spawn(process.execPath, [join(SCRIPTS, script), ...args], {
        cwd: SKILL_DIR,
        env: process.env,
        windowsHide: true,
      });
    } catch (e) {
      resolve({ ok: false, code: 1, stdout: '', stderr: String((e && e.message) || e) });
      return;
    }
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', (e) => resolve({ ok: false, code: 1, stdout: out, stderr: err + String((e && e.message) || e) }));
    p.on('close', (code) => resolve({ ok: code === 0, code, stdout: out, stderr: err }));
  });
}

function parseJsonOutput(res) {
  const raw = String(res.stdout || '').trim();
  if (!raw) return null;
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch (e) {
    return null;
  }
}

function textResult(text, extra) {
  const r = { content: [{ type: 'text', text: String(text || '') }] };
  if (extra && typeof extra === 'object') {
    r.structuredContent = extra;
  }
  return r;
}

function toolError(msg) {
  return { content: [{ type: 'text', text: String(msg) }], isError: true };
}

function s(v) {
  return v === undefined || v === null ? '' : String(v).trim();
}
function num(v, def) {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

const TOOLS = [
  {
    name: 'query_routes',
    title: '查直达专线',
    description:
      '按「出发城市 → 到达城市」查在营直达专线，返回固定六段式文本：每条线路含公司名、运价、时效、收货地址、到货地址、联系电话。' +
      '出发城市不填时用 config.json 的 defaults.start_city（默认长沙）。' +
      '该线路有有效期内 VIP 线路时首批只返回 VIP 组线路，普通线路用 offset 翻页继续取。',
    inputSchema: {
      type: 'object',
      properties: {
        start_city: { type: 'string', description: '出发城市（地级市，如 长沙 / 长沙市）。不填按默认城市（长沙）查' },
        end_city: { type: 'string', description: '目的城市（地级市，必填）' },
        cargo_type: { type: 'string', enum: ['普货', '冷链', '全部'], description: '货物类型分流，默认普货' },
        weight_kg: { type: 'number', description: '货物重量 kg，用于算参考总价' },
        volume_m3: { type: 'number', description: '货物体积 m³，用于算参考总价' },
        piece: { type: 'integer', description: '件数' },
        size: { type: 'integer', description: '本次展示条数（默认 3）' },
        offset: { type: 'integer', description: '批次起始下标（0 起）。首查传 0，「下一批」传已看条数' },
        include_transit: { type: 'boolean', description: '是否含中转线路（默认只展示直达）' },
        api_key: { type: 'string', description: 'API Key（可选，优先用 LQ_API_KEY 环境变量或 config.json）' },
      },
      required: ['end_city'],
    },
  },
  {
    name: 'query_price',
    title: '查运价',
    description:
      '查分区县四档参考价（默认）/ 整车包车一口价 / 零担落地分流。运价只覆盖长沙发出的线路，其它城市返回「没有登记」。',
    inputSchema: {
      type: 'object',
      properties: {
        start_city: { type: 'string', description: '出发城市（须为长沙或长沙下辖区县，默认长沙）' },
        end_city: { type: 'string', description: '目的城市（必填）' },
        weight_kg: { type: 'number', description: '重量 kg，决定重量档与计费重量' },
        volume_m3: { type: 'number', description: '体积 m³，计费重量取 max(实重, 体积×333.33)' },
        mode: { type: 'string', enum: ['table', 'truck', 'land'], description: 'table（默认）/ truck（整车包车）/ land（零担落地分流）' },
        district: { type: 'string', description: '到达区县（land 模式必填）' },
        town: { type: 'string', description: '送货乡镇/街道（land 模式 type=0 时必填）' },
        type: { type: 'integer', description: 'land 模式：0=含送货（需 town），1=不含送货' },
        api_key: { type: 'string', description: 'API Key（可选）' },
      },
      required: ['end_city'],
    },
  },
  {
    name: 'query_waybill',
    title: '查运单轨迹',
    description:
      '按运单号 + 承运公司名查物流轨迹，倒序输出。访客口径只保留入库/签收节点，收发货人姓名与电话脱敏。',
    inputSchema: {
      type: 'object',
      properties: {
        bill_no: { type: 'string', description: '运单号（必填）' },
        company_name: { type: 'string', description: '承运公司名（必填，用于匹配公司编码）' },
        api_key: { type: 'string', description: 'API Key（可选）' },
      },
      required: ['bill_no', 'company_name'],
    },
  },
  {
    name: 'publish_lead',
    title: '发布货源',
    description:
      '登记货源（出发地—目的地—件数—货量—手机号），按线路推给在营承运商。默认只预演不提交，confirm=true 才真正登记。' +
      '手机号只进请求体，不会出现在输出里。',
    inputSchema: {
      type: 'object',
      properties: {
        phone: { type: 'string', description: '手机号（必填，平台靠它回拨）' },
        start_city: { type: 'string', description: '出发地（必填，全国可发）' },
        end_city: { type: 'string', description: '目的地（必填）' },
        piece: { type: 'integer', description: '件数' },
        goods_type: { type: 'string', description: '货物类型，如 普货 / 冷链' },
        weight_kg: { type: 'number', description: '重量 kg' },
        volume_m3: { type: 'number', description: '体积 m³' },
        confirm: { type: 'boolean', description: 'true=真正登记；false/不传=只预演' },
        api_key: { type: 'string', description: 'API Key（可选）' },
      },
      required: ['phone', 'start_city', 'end_city'],
    },
  },
  {
    name: 'list_companies',
    title: '查承运商清单',
    description:
      '查承运商清单（运单查询支持的公司编码列表）：返回 code（公司编码）、name（公司全名）、alias（简称）、type（数据源类型）。' +
      '用户问「有哪些物流公司能查」「这家公司支持吗」时先用它；运单查询要给公司名时也可先在这里确认口径。',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '按公司名/简称/编码过滤（可选，不填返回全部）' },
        api_key: { type: 'string', description: 'API Key（可选，清单接口免鉴权）' },
      },
    },
  },
  {
    name: 'unlock_contact',
    title: '解锁承运商电话',
    description:
      '按线路解锁承运商电话：传专线查询结果里的 track_id，返回联系人 + 电话。默认只给第一个号码；' +
      '用户说打不通时才给第二个号码（多为座机），用 show_alt=true 或 bad_phone 反馈切换。' +
      '只对「按次解锁」形态（route_contact_unlock）的 Key 有效；整批带电话形态的 Key 不用调（线路结果里已有电话）。' +
      '同一线路 10 分钟内重复解锁不扣次数；号码打不通时传 bad_phone 换下一个号（不扣次数）。',
    inputSchema: {
      type: 'object',
      properties: {
        track_id: { type: 'integer', description: '线路号（专线查询结果 result_list[].track_id，必填）' },
        carrier_name: { type: 'string', description: '公司名校验（可选，与线路登记名不符会报 400）' },
        bad_phone: { type: 'string', description: '号码不通反馈（可选）：传不通的号码，返回下一个号码（多为座机），不扣次数' },
        show_alt: { type: 'boolean', description: '是否同时给出第二个号码（座机）；默认 false，只给第一个号码' },
        phone_index: { type: 'integer', description: '按 0 起下标换号（可选，与 bad_phone 二选一）' },
        api_key: { type: 'string', description: 'API Key（可选）' },
      },
      required: ['track_id'],
    },
  },
  {
    name: 'get_key_quota',
    title: '查 Key 配额',
    description: '查当前 API Key 的额度与剩余次数（未配 Key 时给匿名日配额）。',
    inputSchema: {
      type: 'object',
      properties: {
        api_key: { type: 'string', description: 'API Key（可选，默认用环境变量或 config.json）' },
      },
    },
  },
];

async function callTool(name, args) {
  const a = args || {};
  const key = resolveApiKey(a.api_key);
  const keyArgs = key ? ['--api-key', key] : [];

  if (name === 'query_routes') {
    const end = s(a.end_city);
    if (!end) return toolError('缺少 end_city（目的城市）');
    const argv = ['--format', 'json', '--end', end];
    const start = s(a.start_city);
    if (start) argv.push('--start', start);
    const ct = s(a.cargo_type);
    if (ct === '冷链' || ct === '全部') argv.push('--cargo-type', ct);
    if (a.weight_kg > 0) argv.push('--weight', String(a.weight_kg));
    if (a.volume_m3 > 0) argv.push('--volume', String(a.volume_m3));
    if (a.piece > 0) argv.push('--piece', String(a.piece));
    if (a.size > 0) argv.push('--size', String(a.size));
    if (Number.isFinite(Number(a.offset)) && Number(a.offset) >= 0) argv.push('--offset', String(Math.floor(Number(a.offset))));
    if (a.include_transit === true) argv.push('--all');
    argv.push(...keyArgs);
    const res = await runScript('route-query.mjs', argv);
    const j = parseJsonOutput(res);
    if (!j) return toolError('专线查询失败：' + (res.stderr || res.stdout || '无输出').trim().slice(0, 400));
    return textResult(j.text || j.message || '', j);
  }

  if (name === 'query_price') {
    const end = s(a.end_city);
    if (!end) return toolError('缺少 end_city（目的城市）');
    const argv = ['--format', 'json', '--end', end];
    const start = s(a.start_city) || (CFG.defaults && CFG.defaults.start_city) || '长沙';
    argv.push('--start', start);
    if (a.weight_kg > 0) argv.push('--weight', String(a.weight_kg));
    if (a.volume_m3 > 0) argv.push('--volume', String(a.volume_m3));
    const mode = s(a.mode);
    if (mode === 'truck') argv.push('--truck');
    else if (mode === 'land') argv.push('--land');
    if (s(a.district)) argv.push('--district', s(a.district));
    if (s(a.town)) argv.push('--town', s(a.town));
    if (Number.isFinite(Number(a.type))) argv.push('--type', String(a.type));
    argv.push(...keyArgs);
    const res = await runScript('price-query.mjs', argv);
    const j = parseJsonOutput(res);
    if (!j) return toolError('运价查询失败：' + (res.stderr || res.stdout || '无输出').trim().slice(0, 400));
    return textResult(j.text || j.message || '', j);
  }

  if (name === 'query_waybill') {
    const bill = s(a.bill_no);
    const company = s(a.company_name);
    if (!bill || !company) return toolError('需要 bill_no（运单号）与 company_name（承运公司名）');
    const argv = ['--format', 'json', '--bill-no', bill, '--company-name', company, ...keyArgs];
    const res = await runScript('waybill-query.mjs', argv);
    const j = parseJsonOutput(res);
    if (!j) return toolError('运单查询失败：' + (res.stderr || res.stdout || '无输出').trim().slice(0, 400));
    return textResult(j.text || j.message || '', j);
  }

  if (name === 'publish_lead') {
    const phone = s(a.phone);
    const start = s(a.start_city);
    const end = s(a.end_city);
    if (!phone || !start || !end) return toolError('需要 phone（手机号）、start_city（出发地）、end_city（目的地）');
    const argv = ['--format', 'json', '--phone', phone, '--start', start, '--end', end];
    if (a.piece > 0) argv.push('--piece', String(a.piece));
    if (s(a.goods_type)) argv.push('--goods', s(a.goods_type));
    if (a.weight_kg > 0) argv.push('--weight', String(a.weight_kg));
    if (a.volume_m3 > 0) argv.push('--volume', String(a.volume_m3));
    if (a.confirm === true) argv.push('--commit');
    argv.push(...keyArgs);
    const res = await runScript('lead-submit.mjs', argv);
    const j = parseJsonOutput(res);
    if (!j) return toolError('货源提交失败：' + (res.stderr || res.stdout || '无输出').trim().slice(0, 400));
    return textResult(j.text || j.message || '', j);
  }

  if (name === 'list_companies') {
    const url = String(CFG.company_list_url || 'https://www.cha56.cc/api/logistics/companyList');
    const headers = { 'User-Agent': 'find-direct-logistics-mcp' };
    if (key) headers['X-API-Key'] = key;
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
      const body = await r.text();
      let j = null;
      try { j = JSON.parse(body); } catch (e) { j = null; }
      if (!j) return toolError('公司清单接口返回非 JSON：' + body.slice(0, 200));
      if (j.code !== 200) return toolError('公司清单接口返回异常（HTTP ' + r.status + '）：' + String(j.msg || ''));
      const all = Array.isArray(j.data && j.data.list) ? j.data.list : [];
      const kw = s(a.keyword);
      const list = kw
        ? all.filter((x) => [x && x.code, x && x.name, x && x.alias]
            .some((v) => String(v || '').toLowerCase().indexOf(kw.toLowerCase()) >= 0))
        : all;
      if (!list.length) {
        return textResult(
          kw
            ? '公司清单里没有匹配「' + kw + '」的公司。\n可用公司：' + all.map((x) => (x && x.name) || '').filter(Boolean).join('、')
            : '公司清单为空。',
          { registered: false, keyword: kw || null, list: [], total: all.length }
        );
      }
      const lines = ['🚚 承运商清单（运单查询支持的公司，共 ' + all.length + ' 家）'];
      if (kw) lines.push('　🔍 过滤：' + kw + '（命中 ' + list.length + ' 家）');
      lines.push('━━━━━━━━━━━━━━━━━━━━━━');
      list.forEach((x, i) => {
        const bits = [(x && x.name) || '（无名称）'];
        if (x && x.alias) bits.push('简称 ' + x.alias);
        if (x && x.code) bits.push('编码 ' + x.code);
        if (x && x.type) bits.push('数据源 ' + x.type);
        lines.push((i + 1) + '. ' + bits.join(' ｜ '));
      });
      lines.push('━━━━━━━━━━━━━━━━━━━━━━');
      lines.push('💡 怎么用');
      lines.push('　1️⃣ 查运单要带公司名；拿不准先用这个清单核对口径（运单查询按公司名匹配）');
      lines.push('　2️⃣ 清单里的编码（如 sys_22）也可以直接当 company_code 传');
      return textResult(lines.join('\n'), {
        registered: true, keyword: kw || null, total: all.length, list: list,
      });
    } catch (e) {
      return toolError('公司清单查询失败：' + String((e && e.message) || e));
    }
  }

  if (name === 'unlock_contact') {
    const tid = Number(a.track_id);
    if (!Number.isFinite(tid) || tid <= 0) return toolError('缺少 track_id（专线查询结果里的线路号）');
    const argv = ['--format', 'json', '--track-id', String(Math.floor(tid))];
    if (s(a.carrier_name)) argv.push('--carrier-name', s(a.carrier_name));
    if (s(a.bad_phone)) argv.push('--bad-phone', s(a.bad_phone));
    if (a.show_alt === true) argv.push('--show-alt');
    if (Number.isFinite(Number(a.phone_index))) argv.push('--phone-index', String(Math.floor(Number(a.phone_index))));
    argv.push(...keyArgs);
    const res = await runScript('contact-unlock.mjs', argv);
    const j = parseJsonOutput(res);
    if (!j) return toolError('电话解锁失败：' + (res.stderr || res.stdout || '无输出').trim().slice(0, 400));
    if (!j.ok) {
      const err = toolError('电话解锁失败：' + String(j.message || '未知错误'));
      err.structuredContent = j;
      return err;
    }
    return textResult(j.text || '', j);
  }

  if (name === 'get_key_quota') {
    const url = String(CFG.key_info_url || 'https://www.cha56.cc/api/logistics/keyInfo');
    const headers = { 'User-Agent': 'find-direct-logistics-mcp' };
    if (key) headers['X-API-Key'] = key;
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
      const body = await r.text();
      let j = null;
      try { j = JSON.parse(body); } catch (e) { j = null; }
      if (!j) return toolError('配额查询返回非 JSON：' + body.slice(0, 200));
      return textResult(
        '配额：' + (j.msg || 'ok') + '\n' + JSON.stringify(j.data || {}, null, 2),
        j
      );
    } catch (e) {
      return toolError('配额查询失败：' + String((e && e.message) || e));
    }
  }

  return toolError('未知工具：' + name);
}

// ── MCP stdio 传输：逐行 JSON-RPC ─────────────────────────────
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (line) enqueue(line);
  }
});
// 客户端发完请求就关 stdin 时，若还有工具调用在跑（异步 fetch），
// 直接 exit 会把结果掐掉——先等在途调用收尾再退出。
let pending = 0;
async function drainAndExit() {
  for (let i = 0; i < 200 && pending > 0; i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  process.exit(0);
}
process.stdin.on('end', () => {
  const line = buffer.trim();
  if (line) enqueue(line);
  drainAndExit();
});

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function reply(id, result) {
  if (id === undefined || id === null) return;
  send({ jsonrpc: '2.0', id, result });
}

function fail(id, code, message) {
  if (id === undefined || id === null) return;
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

// 串行处理：一次只跑一条请求，响应按请求顺序返回（客户端解析更稳）
let chain = Promise.resolve();
function enqueue(line) {
  chain = chain.then(() => handleLine(line)).catch((e) => {
    process.stderr.write('[MCP] handle error: ' + String((e && e.stack) || e) + '\n');
  });
}

async function handleLine(line) {
  let msg = null;
  try {
    msg = JSON.parse(line);
  } catch (e) {
    fail(null, -32700, 'Parse error');
    return;
  }
  const id = msg.id;
  const method = msg.method || '';

  if (method === 'initialize') {
    const want = String((msg.params && msg.params.protocolVersion) || '');
    const proto = SUPPORTED_PROTOCOLS.indexOf(want) >= 0 ? want : DEFAULT_PROTOCOL;
    reply(id, {
      protocolVersion: proto,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION, title: '找直达物流' },
      instructions:
        '查物流四件事：①直达专线（每条含公司名/运价/时效/收货地址/到货地址/联系电话，VIP 线路优先成批）②运价（长沙发出）③运单轨迹 ④货源发布（默认预演，confirm=true 才提交）。' +
        '另有 list_companies（承运商清单）与 unlock_contact（按线路解锁电话，仅「按次解锁」形态 Key 需要）。' +
        '输出照抄工具返回的文本，不要改写成表格。',
    });
    return;
  }

  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return;
  }

  if (method === 'ping') {
    reply(id, {});
    return;
  }

  if (method === 'tools/list') {
    reply(id, { tools: TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema })) });
    return;
  }

  if (method === 'tools/call') {
    const p = msg.params || {};
    const name = s(p.name);
    pending++;
    try {
      const result = await callTool(name, p.arguments || {});
      reply(id, result);
    } catch (e) {
      reply(id, toolError('工具执行异常：' + String((e && e.message) || e)));
    } finally {
      pending--;
    }
    return;
  }

  if (method === 'resources/list') {
    reply(id, { resources: [] });
    return;
  }

  if (method === 'prompts/list') {
    reply(id, { prompts: [] });
    return;
  }

  if (method === 'logging/setLevel') {
    reply(id, {});
    return;
  }

  fail(id, -32601, 'Method not found: ' + method);
}

process.on('uncaughtException', (e) => {
  process.stderr.write('[MCP] uncaught: ' + String((e && e.stack) || e) + '\n');
});
