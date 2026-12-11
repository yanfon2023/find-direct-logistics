#!/usr/bin/env node
// 运单查询：按运单号查轨迹，访客只显示开单入库/签收两个节点，电话与姓名脱敏。
// 零依赖：只用 Node 内置模块 + 全局 fetch（Node 18+）。
//
// 数据边界（平台口径）：
//   · 快运（跨越速运、百世快运）运单全国可查；
//   · 专线承运商运单按「公司名称」匹配，匹配不到即「没有登记」；
//   · 快运与专线都走同一个运单接口，用 --company 指定公司名做校验，
//     不传 --company 时按运单号在接口缓存里反查承运商。
//
// 用法：node waybill-query.mjs --bill-no SF1234567890 [--company 金城物流] [--company-code com_1008] [--json]

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { die, SEP, numEmoji, matchCompany, findCompanyCode, safeText } from './fmt.mjs';

const CONFIG_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'config.json');

const args = { json: false, format: 'text' };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  const next = () => process.argv[++i];
  if (a === '--bill-no') args.billNo = next();
  else if (a === '--company') args.company = next();
  else if (a === '--company-code') args.companyCode = next();
  else if (a === '--api-key') args.apiKey = next();
  else if (a === '--json') args.json = true;
  else if (a === '--format') args.format = next();
  else die('未知参数：' + a);
}
if (!args.billNo) die('需要 --bill-no（运单号）');
if (!['text', 'json'].includes(args.format)) die('--format 只能是 text 或 json');

let cfg = {};
try {
  cfg = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
} catch (e) {
  die('读取 config.json 失败：' + e.message);
}
const base = cfg.waybill_url || 'https://www.cha56.cc/api/logistics/waybill';
const apiKey = args.apiKey || process.env.LQ_API_KEY || cfg.api_key || '';
const scope = cfg.scope || {};

function maskPhone(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  if (s.length < 7) return '***';
  return s.slice(0, 3) + '****' + s.slice(-4);
}

async function fetchWaybill(code, name) {
  let url = base + '?bill_no=' + encodeURIComponent(args.billNo);
  if (code) url += '&company_code=' + encodeURIComponent(code);
  else if (name) url += '&company_name=' + encodeURIComponent(name);
  let res;
  try {
    res = await fetch(url, { headers: apiKey ? { 'X-API-Key': apiKey } : {} });
  } catch (e) {
    die('接口不可达：' + e.message, 1);
  }
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch (e) {
    // 上游对「该公司在该单号下无记录」返回 nginx 404（HTML），按没有登记处理，不当硬错误
    if (res.status === 404) {
      return { status: 404, body: { code: 404, msg: '该运单号在指定公司下没有记录', data: {} } };
    }
    process.stderr.write('[ERROR] 接口返回的不是 JSON（HTTP ' + res.status + '）：' + text.slice(0, 200) + '\n');
    process.exit(1);
  }
  return { status: res.status, body: body };
}

// ── 公司名匹配 ──
// 传了 --company 就必须匹配上：接口返回的 company_name 与用户给的公司名对不上，
// 或传了 --company-code 但返回公司名不符 → 视为「没有登记」。
// 不传 --company 时，按运单号在接口缓存里反查承运商（与线上页面行为一致）。
// 公司识别顺序：
//   ① --company-code 直接给编码；
//   ② --company 给公司名 → 交给后端 company_name 参数解析（精确→别名→模糊三级匹配，最准）；
//   ③ 都不给 → 后端按运单号在缓存里反查（短数字单号可能反查到别的公司，输出里会写明实际承运商）。
let companyCode = args.companyCode || '';
let codeSource = '命令行指定';
if (!companyCode && args.company) {
  // 公司名一律交给后端 company_name 解析（精确→别名→模糊三级匹配），
  // 本地只用于展示与兜底提示，不参与选码——两套匹配逻辑不一致会漏查。
  codeSource = '公司名（后端自动解析编码）';
}
let fetched = await fetchWaybill(companyCode, args.companyCode ? '' : args.company);
let body = fetched.body;

// 兜底：后端按 company_name 找不到该公司时（如清单名与运单返回名不一致），
// 用本地权威清单把名字映射成 company_code 再试一次。
if (body.code === 400 && args.company && !companyCode
    && /未找到承运公司/.test(String(body.msg || ''))) {
  const fallbackCode = findCompanyCode(args.company, scope);
  if (fallbackCode) {
    const retry = await fetchWaybill(fallbackCode, '');
    if (retry.body.code === 200) {
      fetched = retry;
      body = retry.body;
      companyCode = fallbackCode;
      codeSource = '公司名（本地清单兜底映射编码 ' + fallbackCode + '）';
    }
  }
}

let d = body.data || {};
let companyMatched = true;
let matchReason = '';

if (body.code === 200) {
  if (args.company) {
    const actual = String(d.company_name || '');
    companyMatched = matchCompany(args.company, actual);
    if (!companyMatched) {
      matchReason = '公司名不匹配：请求「' + args.company + '」，接口返回「' + (actual || '未标注') + '」';
    }
  }
} else if (body.code === 400) {
  // 400：运单号无记录 / 公司名不存在 → 没有登记
  matchReason = String(body.msg || '该运单号暂无承运公司记录');
  companyMatched = false;
} else if (body.code === 0 && /不支持的物流公司/.test(String(body.msg || ''))) {
  matchReason = '不支持的物流公司：' + args.companyCode;
  companyMatched = false;
} else if (body.code === 404) {
  matchReason = String(body.msg || '该运单号没有登记记录');
  companyMatched = false;
}

// 接口返回轨迹在 data.traces[]；兼容旧结构 data.data[]
const nodes = Array.isArray(d.traces) ? d.traces
  : (Array.isArray(d.data) ? d.data : []);
const hasTrack = nodes.length > 0 || !!(d.status || d.start_station || d.end_station || d.goods_name);
if (companyMatched && args.company && !hasTrack) {
  companyMatched = false;
  matchReason = '公司在册但没有该运单记录';
}
if (companyMatched && args.company && companyCode) {
  // 拿到的是该公司名下的数据才算匹配上
  const ok = matchCompany(args.company, d.company_name);
  if (!ok) {
    companyMatched = false;
    matchReason = '公司名不匹配：请求「' + args.company + '」，接口返回「' + (d.company_name || '未标注') + '」';
  }
}
if (companyMatched && !args.company && !args.companyCode && !hasTrack) {
  companyMatched = false;
  matchReason = '该运单号没有登记记录';
}

if (args.json) {
  process.stdout.write(JSON.stringify(body, null, 2) + '\n');
  process.exit(0);
}

const notRegistered = !companyMatched;
const express = (scope.express_carriers || ['跨越速运', '百世快运']).join('、');

if (notRegistered) {
  const out = [];
  out.push('📦 运单 ' + args.billNo + ' ｜ 没有登记');
  out.push('');
  out.push(SEP);
  out.push('🚫 没有登记');
  out.push('　📍 运单号 ' + args.billNo + (args.company ? ' 在「' + args.company + '」名下' : '') + ' 没有登记记录。');
  if (matchReason) out.push('　🔎 ' + matchReason);
  out.push('　📌 快运运单（' + express + '）全国可查；专线承运商运单按公司名称匹配，匹配不到即没有登记。');
  out.push('');
  out.push(SEP);
  out.push('💡 怎么用');
  out.push('　1️⃣ 核对运单号与承运商名称，运单号填错或公司名不对都会查不到。');
  out.push('　2️⃣ 纯数字短单号在多家公司下可能撞号，务必带上公司名查。');
  out.push('　3️⃣ 运单要按承运公司名称查：报公司名 + 运单号即可。');
  out.push('');
  out.push('—— 还有运单要查？把运单号发我就行（比如 金城物流 LD3956302）——');
  if (args.format === 'json') {
    process.stdout.write(JSON.stringify({
      registered: false,
      reason: args.company ? 'company_not_matched' : 'bill_not_registered',
      title: '运单 ' + args.billNo + ' ｜ 没有登记',
      bill_no: args.billNo,
      requested_company: args.company || '',
      returned_company: String(d.company_name || ''),
      company_code: String(d.company_code || ''),
      match_reason: matchReason,
      message: '运单号 ' + args.billNo + (args.company ? ' 在「' + args.company + '」名下' : '') + ' 没有登记记录。',
      notes: ['快运运单（' + express + '）全国可查；专线承单按公司名称匹配。'],
      hints: ['核对运单号与承运商名称；运单按承运公司名称匹配查询。'],
      text: out.join('\n'),
    }, null, 2) + '\n');
    process.exit(0);
  }
  process.stdout.write(out.join('\n') + '\n');
  process.exit(0);
}

if (args.format === 'json') {
  process.stdout.write(JSON.stringify({
    registered: true,
    title: (d.company_name || '承运商未标注') + ' ｜ 运单号 ' + (d.bill_no || args.billNo),
    bill_no: d.bill_no || args.billNo,
    company_name: d.company_name || '',
    company_code: d.company_code || '',
    company_matched: true,
    status: d.status || '',
    start_station: d.start_station || '',
    end_station: d.end_station || '',
    goods_name: d.goods_name || '',
    package_num: d.package_num || 0,
    nodes: nodes.map((n) => ({
      time: n.time || n.created_at || '',
      context: n.context || n.status || n.description || '',
      location: n.location || '',
      status: n.status || '',
      operator: n.operator || '',
      branch: n.branch || '',
      branch_phone: n.branch_phone || '',
    })),
    guest_limited: !!d.guest_limited,
    hidden_count: d.hidden_count || 0,
    trace_count: d.trace_count || nodes.length,
    notes: ['轨迹与收货信息以承运商系统为准；电话与姓名按访客口径脱敏。'],
    hints: d.guest_limited
      ? ['访客只显示开单入库与签收节点，完整轨迹需登录查看。']
      : ['查不到运单时核对运单号与承运商名称；专线承运商运单按公司名称匹配。'],
  }, null, 2) + '\n');
  process.exit(0);
}

const detailLines = [];
if (d.start_station || d.end_station) {
  detailLines.push('🚚 起运站：' + safeText(d.start_station || '未标注') + ' → 到达站：' + safeText(d.end_station || '未标注'));
}
if (d.goods_name) detailLines.push('🧾 货物：' + safeText(d.goods_name) + (d.package_num ? ' × ' + d.package_num + ' 件' : ''));

const out = [];
out.push('📦 ' + safeText(d.company_name || '承运商未标注') + ' ｜ 运单号 ' + safeText(d.bill_no || args.billNo));
if (args.company) out.push('🏢 按指定公司查询：' + args.company);
if (d.status) out.push('🚚 运单状态：' + safeText(d.status));
out.push('');
if (detailLines.length) {
  out.push(SEP);
  detailLines.forEach((l) => out.push(l));
  out.push('');
}

out.push(SEP);
out.push('🛤️ 物流轨迹');
if (nodes.length) {
  nodes.forEach((n, i) => {
    const t = n.time || n.created_at || '';
    const c = n.context || n.status || n.description || '';
    const loc = n.location ? '（' + n.location + '）' : '';
    out.push('　' + numEmoji(i + 1) + ' ' + safeText(t) + '　' + safeText(c) + safeText(loc));
  });
} else {
  out.push('　未查到该运单的轨迹节点，请核对单号或联系承运商。');
}
if (d.guest_limited) {
  out.push('');
  out.push('　🔒 访客只显示开单入库与签收节点，完整轨迹需登录查看。');
}
out.push('');
out.push(SEP);
out.push('📌 说明');
out.push('　📌 轨迹与收货信息以承运商系统为准；电话已按访客口径脱敏。');
out.push('');
out.push('—— 还有运单要查？把运单号发我就行（比如 ' + (d.company_name || '承运商未标注') + ' ' + (d.bill_no || args.billNo) + '）——');
process.stdout.write(out.join('\n') + '\n');
