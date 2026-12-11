#!/usr/bin/env node
// 更新线路地址：把专线线路的收货地址 / 到货地址改成新的（用户说「地址改成XX」时用）。
// 零依赖：只用 Node 内置模块 + 全局 fetch（Node 18+）。
//
// ⚠️ 后端尚未上线：线上 Logistics.php 里没有 addressUpdate 这个接口，调用会返回
//    「接口不存在：logistics/addressUpdate」。脚本是为后端上线预留的；上线前请如实
//    告诉用户「平台地址更新接口还没上线」，不要假装改成功、不要编新地址。
//
// 后端接口（尚未上线）：POST /api/logistics/addressUpdate
//   鉴权头 X-API-Key
//   请求体：track_id（必填，线路 ID）
//            start_address（可选，收货地址）
//            end_address（可选，到货地址）
//   返回：{code, msg, time, data:{track_id, start_address, end_address, updated}}
//
// 用法：
//   node address-update.mjs --track-id 90692200 --end-address "广州白云区新锦邦货运市场"
//   node address-update.mjs --track-id 90692200 --start-address "长沙县新地址" --end-address "…" --format json
//
// 接口地址与字段名集中在 config.json 的 address_update_url / address_update_fields，
// 后端改路径或改字段名时只改 config.json，不用动脚本。

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { die, SEP, numEmoji } from './fmt.mjs';

const CONFIG_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'config.json');

const args = { json: false, format: 'text' };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  const next = () => process.argv[++i];
  if (a === '--track-id') args.trackId = next();
  else if (a === '--start-address') args.startAddress = next();
  else if (a === '--end-address') args.endAddress = next();
  else if (a === '--company') args.company = next();
  else if (a === '--api-key') args.apiKey = next();
  else if (a === '--json') args.json = true;
  else if (a === '--format') args.format = next();
  else die('未知参数：' + a);
}
if (!args.trackId) die('需要 --track-id（线路 ID，专线查询结果里的 track_id）');
if (!args.startAddress && !args.endAddress) die('至少给一个地址：--start-address 或 --end-address');
if (!['text', 'json'].includes(args.format)) die('--format 只能是 text 或 json');

let cfg = {};
try {
  cfg = JSON.parse(readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
} catch (e) {
  die('读取 config.json 失败：' + e.message);
}
const url = cfg.address_update_url || 'https://www.cha56.cc/api/logistics/addressUpdate';
const apiKey = args.apiKey || process.env.LQ_API_KEY || cfg.api_key || '';
if (!apiKey) die('未配置 API Key：请在 config.json 的 api_key 填入，或设置环境变量 LQ_API_KEY');

// 字段名映射：后端改了字段名只改这里
const F = cfg.address_update_fields || {};
const FIELD_TRACK = F.track_id || 'track_id';
const FIELD_START = F.start_address || 'start_address';
const FIELD_END = F.end_address || 'end_address';

const payload = {};
payload[FIELD_TRACK] = args.trackId;
if (args.startAddress) payload[FIELD_START] = String(args.startAddress).trim();
if (args.endAddress) payload[FIELD_END] = String(args.endAddress).trim();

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
  process.stderr.write('[ERROR] 接口返回的不是 JSON（HTTP ' + res.status + '）：' + text.slice(0, 200) + '\n');
  process.exit(1);
}

if (!res.ok || body.code !== 200) {
  // 后端 400 的 msg 是中文可直接展示的口径
  const raw = String(body.msg || '地址更新失败，请稍后再试');
  // 后端未上线时返回「接口不存在：logistics/addressUpdate」，翻译成用户能懂的一句话
  const notLive = /接口不存在|接口未上线|not\s*found/i.test(raw) || res.status === 404;
  const msg = notLive
    ? '平台地址更新接口还没上线（/api/logistics/addressUpdate 尚未实现），现在改不了线路地址；建议直接联系承运商网点确认最新收货/到货地址。'
    : raw;
  if (args.format === 'json') {
    process.stdout.write(JSON.stringify({
      updated: false, registered: true, valid: true,
      title: notLive ? '地址更新接口未上线' : '地址更新失败',
      error: msg,
      error_code: notLive ? 'address_update_not_live' : 'address_update_failed',
      http_status: res.status,
      track_id: args.trackId,
      payload: payload,
      text: msg,
    }, null, 2) + '\n');
    process.exit(0);
  }
  process.stdout.write('❌ 地址更新失败：' + msg + '\n');
  process.exit(0);
}

const d = body.data || {};
const lines = [];
lines.push('📍 地址更新');
lines.push('　🆔 线路 ID：' + args.trackId);
if (args.company) lines.push('　🏢 承运商：' + args.company);
lines.push('');
lines.push(SEP);
lines.push('✅ 地址已更新');
lines.push('　📌 平台回执：' + (body.msg || '已更新'));
if (d.start_address) lines.push('　📥 收货地址：' + d.start_address);
if (d.end_address) lines.push('　📮 到货地址：' + d.end_address);
if (d.updated !== undefined) lines.push('　🔄 更新字段：' + (d.updated === 0 ? '无变化' : (Array.isArray(d.updated) ? d.updated.join('、') : d.updated)));
lines.push('');
lines.push(SEP);
lines.push('📌 说明');
lines.push('　📌 地址以承运商网点实际公布为准，运价与时效以物流公司为准。');
lines.push('');
lines.push('—— 还要改别的线路地址吗？把线路 ID 和新地址发我就行 ——');

if (args.format === 'json') {
  process.stdout.write(JSON.stringify({
    updated: true, registered: true, valid: true,
    title: '地址更新',
    track_id: args.trackId,
    start_address: d.start_address || null,
    end_address: d.end_address || null,
    updated_fields: d.updated ?? null,
    msg: body.msg || '',
    payload: payload,
    notes: ['地址以承运商网点实际公布为准，运价与时效以物流公司为准。'],
    hints: [],
    text: lines.join('\n'),
  }, null, 2) + '\n');
  process.exit(0);
}
process.stdout.write(lines.join('\n') + '\n');
