#!/usr/bin/env node
// 首次安装 / 换 Key：把 API Key 写进 config.json，并调后端 keyInfo 校验权限与配额。
// 零依赖：只用 Node 内置模块 + 全局 fetch（Node 18+）。
//
// 用法：
//   node scripts\setup-key.mjs --key-stdin     # 从标准输入读 Key（推荐：明文不进命令历史）
//   node scripts\setup-key.mjs --key cha56_xxx  # 直接给 Key（会留在 shell 历史里）
//   node scripts\setup-key.mjs                  # 只看当前状态并校验，不改文件
//   node scripts\setup-key.mjs --format json    # 输出展示模型
//
// 行为：先拿 Key 去后端验，验过了才写进 config.json；验不过一律不写（不会把好配置覆盖坏）。
// 明文 Key 只落 config.json，不回显到 stdout、不写日志。
//
// 校验接口：GET /api/logistics/keyInfo（请求头 X-API-Key）

import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SEP } from './fmt.mjs';

const CONFIG_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'config.json');
const REGISTER_URL = 'https://www.cha56.cc/logistics/';

const args = { key: '', fromStdin: false, format: 'text' };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  const next = () => process.argv[++i];
  if (a === '--key') args.key = next();
  else if (a === '--key-stdin') args.fromStdin = true;
  else if (a === '--format') args.format = next();
  else if (a === '--api-key') args.key = next();
  else {
    process.stderr.write('[ERROR] 未知参数：' + a + '\n');
    process.exit(2);
  }
}
if (!['text', 'json'].includes(args.format)) {
  process.stderr.write('[ERROR] --format 只能是 text 或 json\n');
  process.exit(2);
}

function die(msg, code = 2) {
  process.stderr.write('[ERROR] ' + msg + '\n');
  process.exit(code);
}

// ── Key 清洗：去掉「我的api key 是」这类前缀、引号、空格 ──
function cleanKey(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/^(我的|这是|物流查询|查询)?[\s]*(api[\s]*)?key[\s]*(是|为|:|：|=)?[\s]*/i, '');
  s = s.replace(/^[\x60'"]+/, '').replace(/[\x60'"]+$/, '');
  s = s.replace(/\s+/g, '');
  return s.trim();
}

function maskKey(k) {
  const s = String(k || '');
  if (!s) return '（未配置）';
  if (s.length <= 12) return s.slice(0, 4) + '…';
  return s.slice(0, 8) + '…' + s.slice(-4);
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

let cfg = {};
try {
  // 去掉可能存在的 BOM（Windows 记事本另存会加），避免 JSON.parse 报 Unexpected token
  cfg = JSON.parse(readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
} catch (e) {
  die('读取 config.json 失败：' + e.message);
}
const infoUrl = cfg.key_info_url || 'https://www.cha56.cc/api/logistics/keyInfo';

// ── 1) 取候选 Key ──
let inputKey = '';
if (args.fromStdin) inputKey = await readStdin();
else if (args.key) inputKey = args.key;
const candidate = cleanKey(inputKey);
const hasInput = !!candidate;

if (hasInput && !/^[A-Za-z0-9_]{10,}$/.test(candidate)) {
  die('这不像一个 API Key（新发 Key 是 cha56_ 开头的字母数字串；存量 lq_ Key 也仍然有效）');
}
const prefixOk = !hasInput || /^(cha56|lq)_/.test(candidate);

const lines = [];
const model = {
  written: false, checked: false, masked_key: '', permission: '',
  quota_today: null, valid: false, message: '', hints: [], text: '',
};

// ── 2) 拿候选 Key 去后端验（没给就用现有 Key）──
const keyToCheck = hasInput ? candidate : String(cfg.api_key || '').trim();
model.masked_key = maskKey(keyToCheck);

if (!keyToCheck) {
  model.message = '还没有配置 API Key。';
  model.hints = [
    '去 ' + REGISTER_URL + ' 注册：微信扫码登录 → 账号绑定手机号 → 点「生成 Key」。',
    'Key 明文只显示一次，复制好再关页面。',
    '把 Key 发给助手，助手会自己写进 config.json 并校验。',
  ];
  lines.push('📋 只检查，不改动（要写入就加 --key-stdin 或 --key）');
  lines.push('　🔑 当前 Key：（未配置）');
  lines.push('　🛡️ 权限：未知');
  lines.push('');
  lines.push('🚫 还没有配置 API Key');
  lines.push('　📍 ' + model.message);
  model.hints.forEach((h, i) => lines.push('　' + (i + 1) + '. ' + h));
} else {
  let body = null;
  let httpStatus = 0;
  try {
    const res = await fetch(infoUrl, { headers: { 'X-API-Key': keyToCheck } });
    httpStatus = res.status;
    const text = await res.text();
    try { body = JSON.parse(text); } catch (e) { body = null; }
  } catch (e) {
    die('接口不可达：' + e.message, 1);
  }
  model.checked = true;
  if (body && body.code === 200 && body.data) {
    const d = body.data;
    model.valid = true;
    model.permission = String(d.permission || '');
    model.quota_today = d.quota_today || null;
    // 权限三态（后端 1.4.5）：
    //   route_and_contact    —— 整批带电话（默认形态，线路结果里直接有电话）
    //   route_contact_unlock —— 按次解锁（线路不带电话，按公司调 contact 接口解锁）
    //   route_only / 其它    —— 无电话权限
    const perm = model.permission;
    const hasContact = perm === 'route_and_contact';
    const unlockMode = perm === 'route_contact_unlock';
    const permText = hasContact
      ? '（整批带电话，线路结果里直接有电话）'
      : (unlockMode
        ? '（按次解锁：线路不带电话，可按公司逐家解锁，每家计 1 次额度）'
        : '（无商家电话权限）');
    lines.push(hasInput ? '✅ Key 校验通过' : '📋 只检查，不改动（要写入就加 --key-stdin 或 --key）');
    if (!prefixOk) lines.push('　⚠️ 前缀不是 cha56_ / lq_，后端居然认了，但建议重新抄一次');
    lines.push('　🔑 当前 Key：' + model.masked_key
      + (/^cha56_/.test(keyToCheck) ? '（新发 Key）' : (/^lq_/.test(keyToCheck) ? '（存量 lq_ Key，仍有效）' : '')));
    lines.push('　🛡️ 权限：' + model.permission + permText);
    if (model.quota_today) {
      const q = model.quota_today;
      lines.push('　📊 今日用量：专线 ' + q.routeQuery.used + '/' + q.routeQuery.limit
        + ' ｜ 运价 ' + q.priceQuery.used + '/' + q.priceQuery.limit
        + ' ｜ 运单 ' + q.waybill.used + '/' + q.waybill.limit);
      lines.push('　🔄 配额重置：' + (q.routeQuery.reset_at || '每日 0 点'));
    }
    if (unlockMode) {
      model.hints = [
        '当前是「按次解锁」形态：查线路不带电话，用户要电话时用 scripts\\contact-unlock.mjs --track-id <线路号> 按家解锁（每家计 1 次额度，同一家 10 分钟内重复取不扣次数）。',
        '想改成整批带电话，在 ' + REGISTER_URL + ' 提交合作申请，权限改成 route_and_contact。',
      ];
    } else if (!hasContact) {
      model.hints = [
        '自助注册的 Key 默认 route_only：能查线路，但没有商家电话。',
        '要商家电话，在 ' + REGISTER_URL + ' 提交合作申请，权限变成 route_and_contact（整批带电话，默认形态）。',
        '也可以要 route_contact_unlock（按次解锁）：线路不带电话，用户要哪家的电话才解锁哪家。',
      ];
    } else {
      model.hints = ['权限齐全，专线结果里的电话可以直接给用户。'];
    }
  } else {
    const msg = body && body.msg ? body.msg : ('HTTP ' + httpStatus);
    model.message = '这个 Key 后端没认（' + msg + '）。';
    model.hints = [
      'Key 抄错了或已被删除，重新去 ' + REGISTER_URL + ' 生成。',
      '明文只显示一次；旧页面关掉就拿不回来了。',
    ];
    lines.push(hasInput ? '❌ Key 没通过校验，没有写进 config.json' : '📋 只检查，不改动（要写入就加 --key-stdin 或 --key）');
    lines.push('　❌ 后端校验没过：' + msg);
  }
}

// ── 3) 校验过了才写入 ──
if (hasInput && model.valid) {
  cfg.api_key = candidate;
  const tmp = CONFIG_PATH + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    renameSync(tmp, CONFIG_PATH);
  } catch (e) {
    try { unlinkSync(tmp); } catch (e2) { /* 忽略清理失败 */ }
    die('写入 config.json 失败：' + e.message);
  }
  const back = JSON.parse(readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
  if (back.api_key !== candidate) die('写入 config.json 后回读校验不一致，未生效');
  model.written = true;
  if (!lines[0].startsWith('✅')) lines[0] = '✅ Key 已写入 config.json';
  else lines[0] = '✅ Key 校验通过，已写入 config.json';
}

lines.push('');
lines.push(SEP);
lines.push('📌 下一步');
const nextSteps = [];
if (!model.valid) {
  nextSteps.push('先按上面的提示去 ' + REGISTER_URL + ' 生成 Key，再把 Key 发给助手。');
} else if (model.permission === 'route_contact_unlock') {
  nextSteps.push('现在就能查线路；用户要电话时按公司单独解锁（每家计 1 次额度）。');
} else if (model.permission !== 'route_and_contact') {
  nextSteps.push('现在就能查线路；要商家电话得提合作申请（默认开通整批带电话 route_and_contact）。');
} else {
  nextSteps.push('直接说「查长沙到广州的专线」就能用。');
}
nextSteps.push('换 Key 再跑一次本脚本即可，明文别贴到公开地方。');
nextSteps.push('复制技能目录给别人前，先把 config.json 里的 api_key 删掉。');
nextSteps.forEach((s, i) => lines.push('　' + (i + 1) + '. ' + s));
lines.push('');
lines.push('—— 先跑一次专线查询，确认电话能出来 ——');
model.text = lines.join('\n');

const exitCode = model.valid ? 0 : 1;
if (args.format === 'json') {
  process.stdout.write(JSON.stringify(model, null, 2) + '\n');
  process.exit(exitCode);
}
process.stdout.write(lines.join('\n') + '\n');
process.exit(exitCode);
