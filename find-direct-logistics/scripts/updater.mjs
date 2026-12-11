// updater.mjs — 技能自更新内核：版本清单 → 下载 → sha256 校验 → 备份 → 同步契约文档。
// 零依赖：只用 Node 内置模块 + 全局 fetch（Node 18+）。
//
// 口径：以本地包为准。
//   - 本地运行时（scripts/*.mjs）、SKILL.md 正文、config.json（含 API Key）永不被上游覆盖；
//   - 只同步 config.json 的 update.sync_paths 白名单里的文件（字段对照表、返回样例等契约文档）；
//   - 更新前把整个技能目录备份到系统临时目录，不在技能目录旁留 .bak（免得被当成第二个技能）；
//   - 包只从查56 官方域名取，sha256 不匹配一律中止。

import { readFileSync, writeFileSync, existsSync, mkdirSync, cpSync, renameSync, readdirSync, statSync, rmSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

export const SKILL_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_PATH = join(SKILL_DIR, 'config.json');
export const OFFICIAL_HOSTS = ['www.cha56.cc', 'www.chahuoyun.cn', 'chahuoyun.cn'];
const CHECK_STATE = join(tmpdir(), 'lq-update-check.json');

export function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
}

export function loadConfig() {
  try { return readJson(CONFIG_PATH); } catch (e) { return {}; }
}

// 本地版本：config.json 的 version 优先，其次 SKILL.md frontmatter 的 version
export function localVersion(cfg) {
  if (cfg && cfg.version) return String(cfg.version);
  try {
    const head = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8').slice(0, 2000);
    const m = head.match(/^version:\s*([0-9]+\.[0-9]+\.[0-9]+)/m);
    if (m) return m[1];
  } catch (e) { /* 读不到就当没有版本 */ }
  return '0.0.0';
}

export function parseVer(v) {
  const m = String(v || '').match(/(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}

export function isNewer(remote, local) {
  const a = parseVer(remote);
  const b = parseVer(local);
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return false;
}

// 只允许官方域名的 https 地址
export function assertOfficial(url) {
  let u;
  try { u = new URL(url); } catch (e) { throw new Error('地址不合法：' + url); }
  if (u.protocol !== 'https:') throw new Error('只允许 https 地址：' + url);
  if (OFFICIAL_HOSTS.indexOf(u.hostname) < 0) throw new Error('地址不在官方域名内，已中止：' + url);
  return u;
}

export async function fetchJson(url, timeoutMs) {
  assertOfficial(url);
  const res = await fetch(url, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(timeoutMs || 8000) });
  if (!res.ok) throw new Error('HTTP ' + res.status + '：' + url);
  return res.json();
}

// 版本清单：主站优先，备站兜底
export async function fetchManifest(cfg, timeoutMs) {
  const up = (cfg && cfg.update) || {};
  const list = [up.manifest_url, up.mirror_manifest_url].filter(Boolean);
  let last = null;
  for (const u of list) {
    try {
      const raw = await fetchJson(u, timeoutMs || 8000);
      // 顶层对象与 {code,msg,data} 壳都认：有壳时取 data
      const man = (raw && !raw.version && raw.data && raw.data.version) ? raw.data : raw;
      return { manifest: man, source: u };
    } catch (e) { last = e; }
  }
  throw new Error('取版本清单失败：' + (last ? last.message : '没有可用地址'));
}

export async function download(urls, timeoutMs) {
  const list = (urls || []).filter(Boolean);
  let last = null;
  for (const u of list) {
    try {
      assertOfficial(u);
      const res = await fetch(u, { signal: AbortSignal.timeout(timeoutMs || 60000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      return { buf: buf, url: u };
    } catch (e) { last = e; }
  }
  throw new Error('下载失败（主备均不可达）：' + (last ? last.message : '没有可用地址'));
}

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

// 包根目录：兼容「顶层就是 SKILL.md」和「顶层是技能名目录」两种打包方式
export function pickPackageRoot(names) {
  const list = names.map((n) => String(n).replace(/\\/g, '/'));
  if (list.indexOf('SKILL.md') >= 0) return '';
  const dirs = [];
  for (const n of list) {
    const i = n.indexOf('/');
    if (i > 0 && dirs.indexOf(n.slice(0, i)) < 0) dirs.push(n.slice(0, i));
  }
  for (const d of dirs) {
    if (list.indexOf(d + '/SKILL.md') >= 0) return d + '/';
  }
  return '';
}

export function writeLf(path, text) {
  const body = String(text).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  writeFileSync(path, body, 'utf8');
}

export function saveConfig(cfg) {
  writeLf(CONFIG_PATH, JSON.stringify(cfg, null, 2) + '\n');
}

// 备份整个技能目录到系统临时目录
export function backupSkill() {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const bak = join(tmpdir(), 'find-direct-logistics.bak-' + stamp);
  cpSync(SKILL_DIR, bak, { recursive: true });
  pruneBackups();
  return bak;
}

// 临时目录里的技能备份只留最近 3 个：每次 --apply 都会留一份完整拷贝，
// 不清理的话用久了会堆到几十兆，看着像「文件没清干净」。
const BACKUP_KEEP = 3;
export function pruneBackups() {
  try {
    const dir = tmpdir();
    const now = Date.now();
    const dirs = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || !/^find-direct-logistics\.bak-/.test(e.name)) continue;
      let m = 0;
      try { m = statSync(join(dir, e.name)).mtimeMs; } catch (err) { continue; }
      dirs.push({ name: e.name, m: m });
    }
    dirs.sort((a, b2) => b2.m - a.m);
    dirs.slice(BACKUP_KEEP).forEach(d => {
      if (now - d.m < 60000) return;    // 刚生成的先留着
      try { rmSync(join(dir, d.name), { recursive: true, force: true }); } catch (err) { }
    });
  } catch (e) { /* 清理失败不影响更新 */ }
}

// 只同步白名单里的文件；上游其余文件一律跳过（以本地包为准）
export function planSync(files, root, syncPaths) {
  const map = new Map();
  for (const f of files) map.set(String(f.name).replace(/\\/g, '/'), f.data);
  const synced = [];
  const missing = [];
  const listed = [];
  for (const p of syncPaths || []) {
    const key = root + p;
    listed.push(key);
    if (map.has(key)) synced.push({ path: p, data: map.get(key), bytes: map.get(key).length });
    else missing.push(p);
  }
  const others = [];
  for (const n of map.keys()) {
    if (n.endsWith('/')) continue;
    if (listed.indexOf(n) < 0) others.push(n.slice(root.length));
  }
  return { synced: synced, missing: missing, others: others };
}

// 本地技能标识：config.json 的 skill_name 优先，其次技能目录名
export function localSkillName() {
  try {
    const cfg = loadConfig();
    if (cfg && cfg.skill_name) return String(cfg.skill_name);
  } catch (e) { /* 读不到就退回目录名 */ }
  return basename(SKILL_DIR);
}

// 整包自更新：包内所有文件写回本地，但跳过 config.json（保住 API Key 与本地配置）
export function planFullSync(files, root) {
  const keep = ['config.json'];
  const items = [];
  const skipped = [];
  for (const f of files) {
    const n = String(f.name).replace(/\\/g, '/');
    if (n.endsWith('/')) continue;
    const rel = root ? n.slice(root.length) : n;
    if (!rel) continue;
    if (keep.indexOf(rel) >= 0) { skipped.push({ path: rel, reason: '本地配置（含 API Key）不随包覆盖' }); continue; }
    items.push({ path: rel, data: f.data, bytes: f.data.length });
  }
  return { synced: items, missing: [], others: [], skipped: skipped };
}

// 写盘：统一 UTF-8 + LF（上游文件可能是 CRLF，落盘前一律规范化成 LF）
export function writeSynced(items) {
  for (const s of items) {
    const dest = join(SKILL_DIR, s.path);
    mkdirSync(dirname(dest), { recursive: true });
    const buf = Buffer.isBuffer(s.data) ? s.data : Buffer.from(String(s.data), 'utf8');
    writeFileSync(dest, normalizeEol(buf));
  }
}

// CRLF → LF，latin1 往返保证字节不被改动（对二进制也安全）
function normalizeEol(buf) {
  if (buf.indexOf(13) < 0) return buf;
  return Buffer.from(buf.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
}

// 版本号落盘：config.json + SKILL.md frontmatter 一起改
export function bumpSkillVersion(cfg, version) {
  cfg.version = version;
  const p = join(SKILL_DIR, 'SKILL.md');
  try {
    const text = readFileSync(p, 'utf8');
    if (/^version:\s*[0-9.]+/m.test(text)) {
      writeLf(p, text.replace(/^version:\s*[0-9.]+/m, 'version: ' + version));
    }
  } catch (e) { /* SKILL.md 读不到就算了，不影响 config */ }
}

// 静默更新检查：默认每天最多一次；发现新版本只在 stderr 提示一行，不污染 stdout 的 JSON。
export async function notifyUpdateIfNew(opts) {
  const o = opts || {};
  try {
    const cfg = loadConfig();
    const up = cfg.update || {};
    const hours = Number(up.check_interval_hours || 24);
    const now = Date.now();
    let state = {};
    if (existsSync(CHECK_STATE)) {
      try { state = readJson(CHECK_STATE); } catch (e) { state = {}; }
    }
    const cur = localVersion(cfg);
    if (!o.force && state.checked_at && now - Number(state.checked_at) < hours * 3600 * 1000) {
      if (state.pending_version && isNewer(state.pending_version, cur)) printNotice(state.pending_version, cur);
      return null;
    }
    const r = await fetchManifest(cfg, 2500);
    const remote = String((r.manifest && r.manifest.version) || '');
    const newer = isNewer(remote, cur);
    writeState({ checked_at: now, latest: remote, pending_version: newer ? remote : '' });
    if (newer) printNotice(remote, cur);
    return { current: cur, latest: remote, newer: newer };
  } catch (e) {
    return null;   // 检查失败不影响主流程
  }
}

function writeState(obj) {
  try {
    const tmp = CHECK_STATE + '.tmp';
    writeFileSync(tmp, JSON.stringify(obj), 'utf8');
    renameSync(tmp, CHECK_STATE);
  } catch (e) { /* 状态写不了无所谓 */ }
}

function printNotice(remote, cur) {
  const cmd = join(SKILL_DIR, 'scripts', 'update-skill.mjs');
  process.stderr.write('[INFO] 技能有新版本 ' + remote + '（当前 ' + cur + '）：node ' + cmd + ' --apply 同步契约文档\n');
}
