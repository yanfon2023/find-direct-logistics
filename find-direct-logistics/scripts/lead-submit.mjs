#!/usr/bin/env node
// 货源发布：把货主的发车需求提交到平台线索池，由平台按线路实时推送给承运商。
// 零依赖：只用 Node 内置模块 + 全局 fetch（Node 18+）。
//
// 后端接口（新版）：POST /api/logistics/lead
//   必填：customer_phone(11位手机号) start_city end_city piece(件数>0)
//         weight / volume 至少填一项
//   勾选提货时必填：sender_address(≥5字) pickup_time(未来时间)
//   勾选送货时必填：receiver_address(≥5字)；receiver_phone 填了则校验 11 位
//   可选：goods_type(默认普货) remark(≤480字)
//   返回：data.dup / data.pool_id / data.pushed_companies
//
// 用法：
//   node lead-submit.mjs --phone 13873152039 --start 长沙市 --end 海口市 --piece 3 --weight 1000
//   node lead-submit.mjs --phone 13873152039 --start 长沙市 --end 海口市 --piece 3 --weight 1000 \
//     --pickup --sender-address "长沙县榔梨镇鑫创安物流园12栋" --pickup-time "2026-12-12 09:00" \
//     --delivery --receiver-address "海口市龙华区xx仓库" --receiver-phone 13800000000 --remark "周发三车"
//   加 --dry-run 只校验并预览（默认）；加 --commit 才真正提交。
//
// 用法（可选 --piece）：
//   --piece N       件数（必填，整数 > 0）
//   --volume V      体积 m³（与 --weight 二选一，可同时给）

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { die, SEP, numEmoji } from './fmt.mjs';

const CONFIG_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'config.json');

const args = {
  weight: 0, volume: 0, piece: 0, pickup: false, delivery: false,
  commit: false, dryRun: false, format: 'text'
};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  const next = () => process.argv[++i];
  if (a === '--phone') args.phone = next();
  else if (a === '--start') args.start = next();
  else if (a === '--end') args.end = next();
  else if (a === '--goods') args.goods = next();
  else if (a === '--weight') args.weight = Number(next());
  else if (a === '--volume') args.volume = Number(next());
  else if (a === '--piece') args.piece = Number(next());
  else if (a === '--sender-address') args.senderAddress = next();
  else if (a === '--pickup-time') args.pickupTime = next();
  else if (a === '--receiver-address') args.receiverAddress = next();
  else if (a === '--receiver-phone') args.receiverPhone = next();
  else if (a === '--remark') args.remark = next();
  else if (a === '--pickup') args.pickup = true;
  else if (a === '--delivery') args.delivery = true;
  else if (a === '--commit') args.commit = true;
  else if (a === '--dry-run') args.dryRun = true;
  else if (a === '--api-key') args.apiKey = next();
  else if (a === '--format') args.format = next();
  else die('未知参数：' + a);
}
if (!args.start || !args.end) die('需要 --start 与 --end（城市名，如 长沙市 / 海口市）');
if (!['text', 'json'].includes(args.format)) die('--format 只能是 text 或 json');
if (!args.dryRun && !args.commit) args.dryRun = true;

let cfg = {};
try {
  cfg = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
} catch (e) {
  die('读取 config.json 失败：' + e.message);
}
const url = cfg.lead_url || 'https://www.cha56.cc/api/logistics/lead';
const apiKey = args.apiKey || process.env.LQ_API_KEY || cfg.api_key || '';

function maskPhone(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  if (s.length < 7) return '***';
  return s.slice(0, 3) + '****' + s.slice(-4);
}

function phoneOk(p) {
  return /^1[3-9]\d{9}$/.test(String(p || '').trim());
}

// ── 本地校验（与后端口径一致，先挡住明显错误，不浪费一次提交）──
const phone = String(args.phone || '').trim();
const problems = [];
if (!phone) problems.push('请填写货主联系电话');
else if (!phoneOk(phone)) problems.push('货主联系电话格式不正确（需 11 位手机号）');
if (!(args.weight > 0) && !(args.volume > 0)) problems.push('重量与体积请至少填写一项');
if (!(args.piece > 0)) problems.push('请填写件数');
if (args.pickup) {
  if (!String(args.senderAddress || '').trim()) problems.push('上门提货须填写发货人地址');
  else if (String(args.senderAddress).trim().length < 5) problems.push('发货人地址太短（至少 5 字）');
  if (!String(args.pickupTime || '').trim()) problems.push('请填写有效的预约上门提货时间');
  else {
    const t = new Date(String(args.pickupTime).replace(' ', 'T'));
    if (isNaN(t.getTime())) problems.push('预约提货时间格式不对（应为 2026-12-12 09:00）');
    else if (t.getTime() < Date.now()) problems.push('预约上门提货时间不能早于现在');
  }
}
if (args.delivery) {
  if (!String(args.receiverAddress || '').trim()) problems.push('送货上门须填写收货人地址');
  else if (String(args.receiverAddress).trim().length < 5) problems.push('收货人地址太短（至少 5 字）');
}
if (args.receiverPhone && !phoneOk(args.receiverPhone)) problems.push('收货人电话格式不正确（需 11 位手机号）');
if (String(args.remark || '').length > 480) problems.push('备注最长 480 字');

const goods = args.goods || '普货';
const payload = {
  customer_phone: phone,
  start_city: args.start,
  end_city: args.end,
  piece: args.piece > 0 ? args.piece : 0,
  goods_type: goods,
  need_pickup: !!args.pickup,
  need_delivery: !!args.delivery,
};
if (args.weight > 0) payload.weight = args.weight;
if (args.volume > 0) payload.volume = args.volume;
if (args.pickup) {
  payload.sender_address = String(args.senderAddress || '').trim();
  payload.pickup_time = String(args.pickupTime || '').trim();
}
if (args.delivery) payload.receiver_address = String(args.receiverAddress || '').trim();
if (args.receiverPhone) payload.receiver_phone = String(args.receiverPhone).trim();
if (args.remark) payload.remark = String(args.remark);

const lines = [];
lines.push('📮 货源发布');
lines.push('📌 ' + args.start + ' → ' + args.end + ' ｜ ' + goods
  + (args.piece > 0 ? ' ｜ ' + args.piece + ' 件' : '')
  + (args.weight > 0 ? ' ｜ ' + args.weight + 'kg' : '')
  + (args.volume > 0 ? ' ｜ ' + args.volume + 'm³' : ''));
lines.push('');
lines.push(SEP);
lines.push('🧾 货源信息');
lines.push('　📱 货主电话：' + maskPhone(phone));
lines.push('　📍 出发地：' + args.start + '　📮 目的地：' + args.end);
lines.push('　📦 货物：' + goods + (args.piece > 0 ? '　' + args.piece + ' 件' : '')
  + (args.weight > 0 ? '　' + args.weight + 'kg' : '') + (args.volume > 0 ? '　' + args.volume + 'm³' : ''));
lines.push('　🔧 需求：' + (args.pickup ? '上门提货' : '自送网点') + ' ／ ' + (args.delivery ? '送货上门' : '到站自提'));
if (args.pickup) {
  lines.push('　📍 发货人地址：' + (args.senderAddress || '（未填）'));
  lines.push('　🕒 预约提货：' + (args.pickupTime || '（未填）'));
}
if (args.delivery) {
  lines.push('　📮 收货人地址：' + (args.receiverAddress || '（未填）'));
  if (args.receiverPhone) lines.push('　📱 收货人电话：' + maskPhone(args.receiverPhone));
}
if (args.remark) lines.push('　📝 备注：' + args.remark);
lines.push('');

if (problems.length) {
  lines.push(SEP);
  lines.push('❌ 信息还不完整');
  problems.forEach((p, i) => lines.push('　' + numEmoji(i + 1) + ' ' + p));
  lines.push('');
  lines.push('—— 把上面缺的信息补齐，我立刻帮你发 ——');
  if (args.format === 'json') {
    process.stdout.write(JSON.stringify({
      committed: false, registered: true, valid: false,
      title: '货源发布（信息不完整）',
      problems: problems,
      payload: Object.assign({}, payload, { customer_phone: maskPhone(phone) }),
      text: lines.join('\n'),
    }, null, 2) + '\n');
    process.exit(0);
  }
  process.stdout.write(lines.join('\n') + '\n');
  process.exit(0);
}

if (args.dryRun) {
  lines.push(SEP);
  lines.push('🧪 预演模式');
  lines.push('　💡 没有真正提交。加 --commit 才发布到平台线索池。');
  lines.push('　📤 将提交字段：' + Object.keys(payload).join('、'));
  lines.push('');
  lines.push('—— 确认要发布，把件数、货量和提货送货要求说一声，我直接提交 ——');
  if (args.format === 'json') {
    process.stdout.write(JSON.stringify({
      committed: false, registered: true, dry_run: true, valid: true,
      title: '货源发布（预演）',
      payload: Object.assign({}, payload, { customer_phone: maskPhone(phone) }),
      fields: Object.keys(payload),
      text: lines.join('\n'),
    }, null, 2) + '\n');
    process.exit(0);
  }
  process.stdout.write(lines.join('\n') + '\n');
  process.exit(0);
}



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
  // 后端 400 的 msg 已是中文可直接展示的口径
  const msg = String(body.msg || '提交失败，请稍后再试');
  if (args.format === 'json') {
    process.stdout.write(JSON.stringify({
      committed: false, registered: true, valid: true,
      title: '货源发布（提交失败）',
      error: msg,
      http_status: res.status,
      payload: Object.assign({}, payload, { customer_phone: maskPhone(phone) }),
      text: msg,
    }, null, 2) + '\n');
    process.exit(0);
  }
  process.stdout.write('❌ 货源发布失败：' + msg + '\n');
  process.exit(0);
}
const d = body.data || {};
// 后端实现返回 dup / pool_id / pushed_companies（线上 3381、3492 行）；
// 官方文档 v1.3.0 写的是 lead_id / pushed。两种都认，后端改口径或按文档实现都不失灵。
const dup = !!(d.dup ?? d.is_dup ?? false);
const poolId = d.pool_id ?? d.lead_id ?? null;
const pushed = Number(d.pushed_companies ?? d.pushed ?? d.matched_carriers ?? 0);

lines.push(SEP);
lines.push(dup ? '📨 已收到，重复提交' : '✅ 货源已登记');
lines.push('　📌 平台回执：' + (body.msg || '已收到，工作人员会尽快联系您'));
if (poolId) lines.push('　🆔 线索编号：' + poolId);
if (pushed > 0) {
  lines.push('　🏢 已实时推送物流公司：' + pushed + ' 家');
} else if (!dup) {
  lines.push('　🏢 该线路暂无在营专线承运商，已转人工对接，工作人员会尽快联系您。');
}
if (dup) lines.push('　🔁 同一号码 + 同一线路 10 分钟内已提交过，不重复推送。');
lines.push('');
lines.push(SEP);
lines.push('📌 说明');
lines.push('　📌 货源按线路推送：有在线承运商时实时推送，无承运商时转人工对接，两种都会登记成功。');
lines.push('　📌 运价、时效以物流公司实际报价为准。');
lines.push('');
lines.push('—— 还要发别的货源？把出发地、目的地、件数和货量发我就行 ——');

if (args.format === 'json') {
  process.stdout.write(JSON.stringify({
    committed: true, registered: true, valid: true, dup: dup,
    title: '货源发布',
    pool_id: poolId ?? null,
    pushed_companies: pushed,
    msg: body.msg || '',
    payload: Object.assign({}, payload, { customer_phone: maskPhone(phone) }),
    notes: ['货源按线路推送：有在线承运商时实时推送，无承运商时转人工对接，两种都会登记成功。'],
    hints: ['运价、时效以物流公司实际报价为准。'],
    text: lines.join('\n'),
  }, null, 2) + '\n');
  process.exit(0);
}
process.stdout.write(lines.join('\n') + '\n');
