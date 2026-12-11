#!/usr/bin/env node
// 把本地技能包打成可分发的 ZIP，供豆包 / 千问办公 / Qoder / 文心快码等平台上传。
// 零依赖：只用 Node 内置模块。
//
// 用法：
//   node scripts\package-skill.mjs               # 输出到系统临时目录
//   node scripts\package-skill.mjs --out D:\x.zip
//   node scripts\package-skill.mjs --format json
//
// 打包规则（对齐各平台要求）：
//   - ZIP 顶层只有一个目录，且目录名 = 技能技术标识 find-direct-logistics，
//     里面放 SKILL.md（千问办公等平台要求顶层目录与技能名一致）；
//   - 自动剥离 config.json 里的 api_key：不带明文 Key 分发；
//   - 保持 LF 换行、UTF-8 无 BOM。

import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { writeZip } from './zip.mjs';
import { SKILL_DIR, loadConfig, localVersion } from './updater.mjs';

const SKILL_NAME = 'find-direct-logistics';
const SKIP_DIRS = ['node_modules', '.git', 'dist', '.idea', '.vscode'];
const SKIP_FILES = ['.DS_Store'];

const args = { out: '', format: 'text', version: '' };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  const next = () => process.argv[++i];
  if (a === '--out') args.out = next();
  else if (a === '--version') args.version = next();
  else if (a === '--format') args.format = next();
  else { process.stderr.write('[ERROR] 未知参数：' + a + '\n'); process.exit(2); }
}
if (['text', 'json'].indexOf(args.format) < 0) {
  process.stderr.write('[ERROR] --format 只能是 text 或 json\n');
  process.exit(2);
}

function walk(dir, base, out) {
  for (const name of readdirSync(dir)) {
    if (SKIP_FILES.indexOf(name) >= 0) continue;
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) {
      if (SKIP_DIRS.indexOf(name) >= 0) continue;
      walk(abs, base, out);
    } else {
      out.push({ abs: abs, rel: relative(base, abs).split(sep).join('/') });
    }
  }
  return out;
}

const cfg = loadConfig();
const version = args.version || localVersion(cfg);
const outPath = args.out || join(tmpdir(), SKILL_NAME + '-' + version + '.zip');

const picked = walk(SKILL_DIR, SKILL_DIR, []);
const entries = [];
let stripped = false;
for (const f of picked) {
  if (f.rel === 'config.json') {
    const c = JSON.parse(readFileSync(f.abs, 'utf8').replace(/^\uFEFF/, ''));
    if (c.api_key) { c.api_key = ''; stripped = true; }
    if (args.version) c.version = args.version;
    entries.push({ name: SKILL_NAME + '/' + f.rel, data: Buffer.from(JSON.stringify(c, null, 2) + '\n', 'utf8') });
    continue;
  }
  if (f.rel === 'SKILL.md' && args.version) {
    const txt = readFileSync(f.abs, 'utf8').replace(/^version:\s*[0-9.]+/m, 'version: ' + args.version);
    entries.push({ name: SKILL_NAME + '/' + f.rel, data: Buffer.from(txt, 'utf8') });
    continue;
  }
  entries.push({ name: SKILL_NAME + '/' + f.rel, data: readFileSync(f.abs) });
}

const buf = writeZip(entries);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, buf);

const report = {
  ok: true,
  out: outPath,
  bytes: buf.length,
  files: entries.length,
  skill_name: SKILL_NAME,
  version: version,
  api_key_stripped: stripped,
};
if (args.format === 'json') {
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
} else {
  const lines = [];
  lines.push('📦 技能包已生成');
  lines.push('　路径：' + outPath);
  lines.push('　大小：' + Math.round(buf.length / 1024) + ' KB ｜ 文件：' + entries.length + ' 个');
  lines.push('　顶层目录：' + SKILL_NAME + '/（与技能名一致，千问办公等平台要求）');
  lines.push('　版本：' + version);
  if (stripped) lines.push('　🔒 已剥离 config.json 里的 api_key，明文 Key 不随包分发。');
  lines.push('ℹ️ 目标平台怎么装：见 references/platforms.md。');
  process.stdout.write(lines.join('\n') + '\n');
}
