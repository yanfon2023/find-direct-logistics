#!/usr/bin/env node
// 单公司电话解锁：route_contact_unlock 形态的 Key，查线路不带电话，
// 拿线路的 track_id 调本接口，按公司按次解锁承运商电话。
// 零依赖：只用 Node 内置模块 + 全局 fetch（Node 18+）。
//
// 用法：
//   node scripts\contact-unlock.mjs --track-id 90692200
//   node scripts\contact-unlock.mjs --track-id 90692200 --carrier-name 盈凯物流
//   node scripts\contact-unlock.mjs --track-id 90692200 --bad-phone 18670026582   # 主号不通，换下一个号
//   node scripts\contact-unlock.mjs --track-id 90692200 --phone-index 1            # 同上，按下标换号
//   node scripts\contact-unlock.mjs --track-id 90692200 --format json
//
// 接口：POST /api/logistics/contact（GET 也行）
//   入参：track_id（必填，对外线路号）、carrier_name（选传校验）、
//        bad_phone（选传，号码不通反馈）、phone_index（选传，0 起下标）
//   返回：carrier_name / contact_person / full_phone / full_phone_2 / phone_index /
//        feedback_recorded / route / charged / repeat / window_seconds
//
// 口径（后端 1.4.5）：
//   · 只有 route_contact_unlock 形态的 Key 能调；整批形态（route_and_contact）会回 403
//     「无需调用」，route_only / 匿名回 403。
//   · 每次解锁计 1 次；同 Key + 同 track_id 10 分钟内重复取号免费（repeat=1）。
//   · 换备用号（bad_phone / phone_index）不扣次数。

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { die, SEP, numEmoji, safeText } from './fmt.mjs';

const CONFIG_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'config.json');

const args = { trackId: 0, carrierName: '', badPhone: '', phoneIndex: null, format: 'text', showAlt: false };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  const next = () => process.argv[++i];
  if (a === '--track-id') args.trackId = parseInt(next(), 10);
  else if (a === '--carrier-name' || a === '--company') args.carrierName = next();
  else if (a === '--bad-phone') args.badPhone = next();
  else if (a === '--phone-index') args.phoneIndex = parseInt(next(), 10);
  else if (a === '--api-key') args.apiKey = next();
  else if (a === '--show-alt') args.showAlt = true;
  else if (a === '--format') args.format = next();
  else if (a === '--json') args.format = 'json';
  else die('未知参数：' + a);
}
if (!args.trackId || args.trackId <= 0) {
  die('需要 --track-id（专线查询结果里的线路号 result_list[].track_id）');
}
if (!['text', 'json'].includes(args.format)) die('--format 只能是 text 或 json');

let cfg = {};
try {
  cfg = JSON.parse(readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
} catch (e) {
  die('读取 config.json 失败：' + e.message);
}
const url = cfg.contact_url || 'https://www.cha56.cc/api/logistics/contact';
const apiKey = args.apiKey || process.env.LQ_API_KEY || cfg.api_key || '';

const payload = { track_id: args.trackId };
if (args.carrierName) payload.carrier_name = args.carrierName;
if (args.badPhone) payload.bad_phone = args.badPhone;
if (args.phoneIndex !== null && !Number.isNaN(args.phoneIndex)) payload.phone_index = args.phoneIndex;

const lines = [];
const model = {
  ok: false, track_id: args.trackId, carrier_name: '', contact_person: '',
  full_phone: '', full_phone_2: '', phone_index: null, charged: 0, repeat: 0,
  alt_is_landline: false,
  feedback_recorded: 0, route: '', message: '', hints: [], text: '',
};

let res;
try {
  res = await fetch(url, {
    method: 'POST',
    headers: Object.assign(
      { 'Content-Type': 'application/json' },
      apiKey ? { 'X-API-Key': apiKey } : {}
    ),
    body: JSON.stringify(payload),
  });
} catch (e) {
  die('接口不可达：' + e.message, 1);
}
const raw = await res.text();
let body = null;
try { body = JSON.parse(raw); } catch (e) { body = null; }

if (!body) {
  model.message = '接口返回的不是 JSON：' + raw.slice(0, 200);
  model.hints = ['接口异常，请稍后再试；不要反复重试。'];
  lines.push('❌ 电话解锁失败：接口返回的不是 JSON');
  lines.push('　📍 ' + model.message);
} else if (body.code !== 200) {
  const msg = String(body.msg || ('HTTP ' + res.status));
  model.message = msg;
  model.hints = [];
  if (body.code === 403) {
    model.hints.push(
      msg.indexOf('route_and_contact') >= 0
        ? '当前 Key 是「整批带电话」形态，线路查询结果里已经有电话，不用调本接口。'
        : '本接口只给「按次解锁」形态的 Key（route_contact_unlock）用；route_only 与匿名 Key 都没有电话权限。'
    );
  } else if (body.code === 404) {
    model.hints.push(msg.indexOf('备用号码') >= 0
      ? '这家没有更多备用号码了，建议换下一家承运商。'
      : '线路不存在或已下架，回专线查询重新拿线路号。');
  } else if (body.code === 429) {
    model.hints.push('今天解锁次数用完了，明天再试；同一线路 10 分钟内重复取号不扣次数。');
  } else if (body.code === 402) {
    model.hints.push('额度已用尽，需要充值后再试。');
  }
  lines.push('❌ 电话解锁失败（HTTP ' + res.status + '）：' + msg);
  lines.push('　📍 ' + msg);
} else {
  const d = body.data || {};
  model.ok = true;
  model.carrier_name = String(d.carrier_name || '');
  model.contact_person = String(d.contact_person || '');
  model.full_phone = String(d.full_phone || '');
  model.full_phone_2 = String(d.full_phone_2 || '');
  // 第二个号码在平台台账里多为座机（0731 等固话），供提示用
  model.alt_is_landline = /^0\d{2,3}-?\d{7,8}$/.test(model.full_phone_2.replace(/\s/g, ''));
  model.phone_index = d.phone_index === undefined ? null : d.phone_index;
  model.charged = d.charged ? 1 : 0;
  model.repeat = d.repeat ? 1 : 0;
  model.feedback_recorded = d.feedback_recorded ? 1 : 0;
  model.route = String(d.route || '');
  const cost = model.charged
    ? '本次扣 1 次解锁额度'
    : (model.repeat ? '10 分钟内重复取号，不扣次数' : '换备用号，不扣次数');
  lines.push('📞 ' + (model.carrier_name || '承运商') + ' 电话');
  if (model.route) lines.push('　🛣️ 线路：' + safeText(model.route));
  if (model.contact_person) lines.push('　👤 联系人：' + safeText(model.contact_person));
  lines.push('　📞 电话：' + safeText(model.full_phone || '（接口未返回）'));
  // 默认只给第一个号码；第二个号码通常是座机，用户反馈打不通时才给（--show-alt）
  if (model.full_phone_2 && args.showAlt) lines.push('　📞 座机：' + safeText(model.full_phone_2));
  lines.push('　🔢 号码序号：第 ' + ((model.phone_index || 0) + 1) + ' 个');
  lines.push('　💳 ' + cost);
  if (model.feedback_recorded) {
    lines.push('　📝 已记录号码不通反馈，后台留痕。');
  }
  model.hints = [
    '同一线路 10 分钟内再取不扣次数；这个号打不通就说「这个号码不通」，会换下一个号码（也不扣次数）。',
  ];
  if (model.full_phone_2 && !args.showAlt) {
    model.hints.push('这家还有一个座机号；用户反馈打不通时再说「换座机」，我再给。');
  }
}

lines.push('');
lines.push(SEP);
lines.push('💡 怎么用');
model.hints.forEach((h, i) => lines.push('　' + numEmoji(i + 1) + ' ' + h));
model.text = lines.join('\n');

if (args.format === 'json') {
  process.stdout.write(JSON.stringify(model, null, 2) + '\n');
  process.exit(model.ok ? 0 : 1);
}
process.stdout.write(model.text + '\n');
process.exit(model.ok ? 0 : 1);
