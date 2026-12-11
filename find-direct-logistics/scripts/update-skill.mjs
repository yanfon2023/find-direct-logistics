#!/usr/bin/env node
// 技能自更新：检测新版本，并把上游的契约文档同步到本地包。
// 零依赖：只用 Node 内置模块 + 全局 fetch（Node 18+）。
//
// 用法：
//   node scripts\update-skill.mjs                   # 只检查（默认，不写盘）
//   node scripts\update-skill.mjs --check
//   node scripts\update-skill.mjs --apply           # 检查并同步
//   node scripts\update-skill.mjs --apply --force   # 版本相同也重新同步
//   node scripts\update-skill.mjs --format json
//
// 退出码：0 已是最新/同步完成；3 有新版本（仅检查模式）；2 网络或校验失败。
//
// 口径：以本地包为准。
//   上游官方包是 Python 直连数据库版（logistics-route-query），本技能是 Node 调 API 版，
//   两套运行时互不覆盖：本地 scripts/*.mjs、SKILL.md 正文、config.json（含 API Key）原样保留，
//   只同步 config.json 的 update.sync_paths 白名单文件（字段对照表、返回样例）。
//   更新前整体备份到系统临时目录。

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readZip } from './zip.mjs';
import {
  SKILL_DIR, loadConfig, localVersion, localSkillName, fetchManifest, download, sha256,
  pickPackageRoot, planSync, planFullSync, writeSynced, backupSkill, saveConfig, bumpSkillVersion, isNewer,
} from './updater.mjs';

const args = { check: true, apply: false, force: false, format: 'text' };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  const next = () => process.argv[++i];
  if (a === '--check') { args.check = true; args.apply = false; }
  else if (a === '--apply') { args.apply = true; args.check = false; }
  else if (a === '--force') args.force = true;
  else if (a === '--format') args.format = next();
  else { process.stderr.write('[ERROR] 未知参数：' + a + '\n'); process.exit(2); }
}
if (['text', 'json'].indexOf(args.format) < 0) {
  process.stderr.write('[ERROR] --format 只能是 text 或 json\n');
  process.exit(2);
}

function die(msg, code) {
  if (args.format === 'json') {
    process.stdout.write(JSON.stringify({ ok: false, error: msg }, null, 2) + '\n');
  } else {
    process.stderr.write('[ERROR] ' + msg + '\n');
  }
  process.exit(code || 2);
}

function nowText() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

async function main() {
  const cfg = loadConfig();
  const up = cfg.update || {};
  const cur = localVersion(cfg);

  let man;
  let source;
  try {
    const r = await fetchManifest(cfg, 8000);
    man = r.manifest;
    source = r.source;
  } catch (e) {
    die(e.message, 2);
  }

  const remote = String(man.version || '0.0.0');
  const newer = isNewer(remote, cur);
  const syncPaths = up.sync_paths || [];
  const zipUrls = [man.latest_zip, man.zip, up.zip_url, up.mirror_zip_url].filter(Boolean);

  const lines = [];
  lines.push('🔄 找直达物流 · 技能更新');
  lines.push('📌 当前版本：' + cur + ' ｜ 目录：' + SKILL_DIR);
  lines.push('📡 版本清单：' + source);
  lines.push('🆕 最新版本：' + remote + ' ｜ 发布：' + (man.released_at || '-') + ' ｜ 接口版本 v' + (man.api_version || '-'));
  lines.push('📦 包地址：' + (man.latest_zip || man.zip || '-') + ' ｜ ' + (man.bytes || '-') + ' 字节');
  lines.push('🔐 sha256：' + String(man.sha256 || '').slice(0, 16) + '…');
  const notes = man.changelog || [];
  if (notes.length) {
    lines.push('📝 更新内容：');
    for (const n of notes) lines.push('　· ' + n);
  }

  if (!newer && !args.force) {
    lines.push('');
    lines.push('✅ 已是最新版本，无需更新。');
    emit(lines, { ok: true, current: cur, latest: remote, newer: false, applied: false });
    return;
  }

  if (!args.apply) {
    lines.push('');
    lines.push('⬆️ 有新版本 ' + remote + '。执行 node scripts/update-skill.mjs --apply 同步（会自动备份旧版本）。');
    emit(lines, { ok: true, current: cur, latest: remote, newer: true, applied: false });
    process.exit(3);
  }

  let dl;
  try {
    dl = await download(zipUrls, 60000);
  } catch (e) {
    die(e.message, 2);
  }
  const got = sha256(dl.buf);
  const want = String(man.sha256 || '').toLowerCase();
  if (want && got !== want) {
    die('sha256 校验失败（期望 ' + want.slice(0, 16) + '… 实得 ' + got.slice(0, 16) + '…），已中止', 2);
  }

  let files;
  try {
    files = readZip(dl.buf);
  } catch (e) {
    die('解压失败：' + e.message, 2);
  }
  const root = pickPackageRoot(files.map((f) => f.name));
  const pkg = man.package || {};
  const full = pkg.sync === 'full' && pkg.skill && pkg.skill === localSkillName();
  const plan = full ? planFullSync(files, root) : planSync(files, root, syncPaths);

  if (!plan.synced.length) {
    lines.push('');
    lines.push('⚠️ 上游包里没有白名单文件，本次没有可同步的内容（本地包保持原样）。');
    emit(lines, { ok: true, current: cur, latest: remote, newer: newer, applied: false, synced: [], missing: plan.missing });
    return;
  }

  const bak = backupSkill();
  writeSynced(plan.synced);
  lines.push('🔁 同步模式：' + (full ? '整包自更新（线上包即本技能本体）' : '只同步契约文档（线上包与本技能不同族）'));

  const nextCfg = loadConfig();
  nextCfg.version = remote;
  nextCfg.update = nextCfg.update || {};
  nextCfg.update.last_checked = nowText();
  nextCfg.update.last_applied = {
    version: remote,
    sha256: got,
    released_at: man.released_at || '',
    applied_at: nowText(),
    package_url: dl.url,
    synced: plan.synced.map((s) => s.path),
  };
  saveConfig(nextCfg);
  bumpSkillVersion(nextCfg, remote);

  lines.push('');
  lines.push('💾 已备份旧版本 → ' + bak);
  lines.push('🔁 已同步（' + plan.synced.length + ' 个文件' + (full ? '，整包覆盖' : '，只覆盖白名单') + '）：');
  for (const s of plan.synced) lines.push('　· ' + s.path + '（' + s.bytes + ' 字节）');
  if (plan.missing.length) {
    lines.push('⏭️ 白名单里但上游包没有：' + plan.missing.join('、'));
  }
  if (plan.skipped && plan.skipped.length) {
    for (const s of plan.skipped) lines.push('🔒 保留本地：' + s.path + '（' + s.reason + '）');
  }
  if (plan.others.length) {
    lines.push('ℹ️ 上游其余 ' + plan.others.length + ' 个文件未同步（不在白名单，按本地包为准保留）：');
    for (const o of plan.others.slice(0, 8)) lines.push('　· ' + o);
    if (plan.others.length > 8) lines.push('　· …其余 ' + (plan.others.length - 8) + ' 个略');
  }
  if (!full) lines.push('ℹ️ 运行时仍是本地 Node 版（线上包为 Python 直连实现），两者互不覆盖。');
  lines.push('✅ 已同步到 ' + remote + '，重启会话后生效。');
  emit(lines, {
    ok: true, current: remote, latest: remote, newer: newer, applied: true,
    synced: plan.synced.map((s) => s.path), missing: plan.missing,
    skipped: plan.others, backup: bak, sha256: got,
  });
}

function emit(lines, obj) {
  if (args.format === 'json') {
    process.stdout.write(JSON.stringify(obj, null, 2) + '\n');
  } else {
    process.stdout.write(lines.join('\n') + '\n');
  }
}

main().catch((e) => {
  die(e && e.message ? e.message : String(e), 2);
});
