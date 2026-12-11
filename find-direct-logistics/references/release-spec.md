# 技能更新通道：后台接口规范

技能侧的更新器 `scripts/update-skill.mjs` 只认下面这一套约定。这份文档是给后台开发者的落地说明：**按这个给地址和文件，技能就能自动更新**。

## 1. 通道结构：一个技能一个目录

| 用途 | A 站（主域） | B 站（镜像） |
| --- | --- | --- |
| 版本清单（机器读） | `https://www.cha56.cc/logistics/skill/find-direct-logistics/latest.json` | `https://www.chahuoyun.cn/logistics/skill/find-direct-logistics/latest.json` |
| 最新包（滚动覆盖） | `https://www.cha56.cc/logistics/find-direct-logistics.zip` | `https://www.chahuoyun.cn/logistics/find-direct-logistics.zip` |
| 定版留档（按版本，永不覆盖） | `https://www.cha56.cc/logistics/skill/find-direct-logistics/find-direct-logistics-1.2.0.zip` | 同结构 |

对应服务器目录（FTP 根 = 网站根）：

- `public/logistics/find-direct-logistics.zip`
- `public/logistics/skill/find-direct-logistics/latest.json`
- `public/logistics/skill/find-direct-logistics/find-direct-logistics-<版本>.zip`

三条硬规则：

1. **清单地址固定写在技能 `config.json` 的 `update.manifest_url`**，技能不做路径猜测；换地址要同时改技能端配置（备份域名写 `update.mirror_manifest_url`）。
2. **先传包，最后传清单**。清单先到会让客户端拿到新版本号却下不到包。
3. **最新包是滚动地址**（每次发版覆盖同名文件），**定版留档按版本号归档**（永不覆盖），两个都要给。

## 2. 清单 JSON：字段与语义

| 字段 | 必填 | 类型 | 说明 |
| --- | --- | --- | --- |
| `name` | 是 | string | 技能技术标识，必须与包内顶层目录名一致（如 `find-direct-logistics`） |
| `display_name` | 否 | string | 中文名，仅展示 |
| `version` | 是 | string | `x.y.z`；必须与包内 `SKILL.md` frontmatter 的 `version:` 相同，否则技能中止更新 |
| `released_at` | 是 | string | `YYYY-MM-DD` |
| `package.skill` | 是 | string | 技能标识；等于本地技能标识才走整包自更新，否则自动降级为只同步文档 |
| `package.sync` | 否 | string | `full` = 整包自更新；缺省或 `doc` = 只同步契约文档 |
| `package.layout` | 否 | string | `skill-dir` = zip 顶层是技能名目录（当前唯一支持） |
| `latest_zip` | 是 | string | 最新包直链（滚动） |
| `zip` | 否 | string | 定版留档直链 |
| `mirror_zip` | 否 | string | 镜像站直链 |
| `bytes` | 是 | int | 包字节数，用于校验 |
| `sha256` | 是 | string | 包 sha256，**技能端逐字节校验，不匹配即中止、不落盘** |
| `entries` | 否 | int | 包内文件数，仅提示 |
| `min_node` | 否 | string | 最低 Node 版本（本技能 18） |
| `update_check` / `update_apply` | 否 | string | 给用户看的检查/更新命令 |
| `changelog` | 否 | string[] | 变更说明，技能会原样打印 |

示例（线上 Python 频道 1.1.1 的真实清单，字段照抄即可）：

```json
{
  "name": "logistics-route-query",
  "display_name": "物流专线查询",
  "version": "1.1.1",
  "released_at": "2026-12-11",
  "api_version": 2,
  "api_base": "https://www.cha56.cc/api/logistics/",
  "zip": "https://www.cha56.cc/logistics/skill/logistics-route-query-1.1.1.zip",
  "latest_zip": "https://www.cha56.cc/logistics/logistics-route-query.zip",
  "mirror_zip": "https://chahuoyun.cn/logistics/logistics-route-query.zip",
  "bytes": 65708,
  "sha256": "4ad56674b89796a8ace988d8112cc34db7478483f3df6e7da5c5ce12140cfe5d",
  "entries": 17,
  "min_python": "3.6",
  "update_check": "python scripts/update_skill.py",
  "update_apply": "python scripts/update_skill.py --apply",
  "changelog": [
    "2026-12-11 · 1.1.1：新增充值额度包 topup_10k(1200元/1万次)…"
  ]
}
```

Node 频道只要在此基础上加 `package` 段、把 `name` 换成 `find-direct-logistics`：

```json
"package": {
  "skill": "find-direct-logistics",
  "sync": "full",
  "layout": "skill-dir"
}
```

## 3. ZIP 包布局

- **顶层只有一个目录**，目录名 = 技能技术标识，其下放 `SKILL.md`。
- `SKILL.md` frontmatter 必须有 `version: x.y.z`（技能端与清单互相校验）。
- 可选子目录：`scripts/`（可执行脚本）、`references/`（按需读取的文档）、`templates/`（模板与真实返回样例）。
- 编码 UTF-8、换行 LF。
- **不要把明文 API Key 放进包里**：整包自更新会跳过 `config.json`，但对外分发的包也应该用 `package-skill.mjs` 生成（它自动剥离 `api_key`）。

## 4. 技能端怎么读（后台要对齐的行为）

- 清单：`GET`，响应 `Content-Type: application/json`；建议 `Cache-Control: no-store` 或 `max-age=60`，避免客户端拿到旧清单。顶层 JSON 对象与 `{code,msg,data}` 壳都认（有壳时取 `data`）。
- 包：`GET` 直链，`Content-Type: application/zip`，`Content-Length` 与 `bytes` 一致。
- 域名白名单：只接受 `https://www.cha56.cc/` 与 `https://www.chahuoyun.cn/`（`chahuoyun.cn` 裸域也放行），其它地址一律中止。
- 更新器行为：`--check` 只读不写（发现新版退出码 3）；`--apply` 下载 → sha256 校验 → 备份到系统临时目录 → 写盘 → 记录版本；任一步失败都中止，**不动现有文件**。

## 5. 发布流程（后台照做）

1. 在技能目录打包（顶层目录名必须是技能名）：

   ```powershell
   node scripts\package-skill.mjs --version 1.2.0 --out find-direct-logistics-1.2.0.zip
   ```

2. 算包 sha256 与字节数，写出 `latest.json`（`version` / `bytes` / `sha256` / `latest_zip` / `package` 段必须与实际包一致）。

   > ⚠️ **sha256 / bytes 必须现场对上传的那个 zip 文件算**：不要手写、不要复用上一版的值、不要拿 `latest_zip` 覆盖前那个包的值填。清单与包对不上时，技能端 `--apply` 会因逐字节校验不通过而中止——用户看到的现象是「提示有新版，但装不上」。

3. 上传顺序（两站都做）：

   - `public/logistics/skill/find-direct-logistics/find-direct-logistics-<版本>.zip`（定版留档）
   - `public/logistics/find-direct-logistics.zip`（滚动最新包）
   - `public/logistics/skill/find-direct-logistics/latest.json`（**清单最后传**）

   传法建议先传 `.new` 再改名，避免客户端下载到半截文件；改名前把旧文件留一份 `.bak_<时间戳>`。

4. 回读校验：把远端文件拉回来比 sha256 / md5。

5. 客户端视角自测：

   ```powershell
   node scripts\update-skill.mjs --check
   node scripts\update-skill.mjs --apply
   ```

## 6. 想用接口动态生成清单（可选）

不想放静态文件也可以给接口返回同样的 JSON，技能端把 `update.manifest_url` 指过去即可：

`GET /api/logistics/skillVersion?skill=find-direct-logistics`

字段从一张表取：

```php
// 表：skill_release(skill, version, released_at, zip_url, bytes, sha256, changelog, status)
$row = Db::name('skill_release')
    ->where(['skill' => 'find-direct-logistics', 'status' => 1])
    ->order('id', 'desc')
    ->find();
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
echo json_encode([
    'name'         => $row['skill'],
    'version'      => $row['version'],
    'released_at'  => $row['released_at'],
    'package'      => ['skill' => $row['skill'], 'sync' => 'full', 'layout' => 'skill-dir'],
    'latest_zip'   => $row['zip_url'],
    'bytes'        => (int)$row['bytes'],
    'sha256'       => $row['sha256'],
    'changelog'    => explode("\n", $row['changelog']),
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
```

用接口时注意：接口返回的清单必须是**最新那一份**（发布后立刻能查到新版本），否则客户端会一直以为已是最新。

## 7. 接口文档与实现的对齐清单（2026-12-11 核对）

官方接口文档 v1.3.0 有 6 处与线上真实实现对不上，**按文档接的客户端会取不到值或取错字段**。要改的是后台的 `Logistics.php` 里的 `guideSpec()` / `guideEndpoints()`（约 1286–1553 行）：

| # | 文档写法 | 真实实现 | 建议改法 |
| --- | --- | --- | --- |
| 1 | `track_id` = 真实主键 + 888888 | 自营线路 +888888，运单来源线路（`track_wb`）+**88888888**（2985–2992、3087–3088 行） | 文档补上第二个偏移量 |
| 2 | lead 返回 `lead_id` / `pushed` | `dup` / `pool_id` / `pushed_companies`（+ `matched_carriers` / `handover`，3381、3492、1702–1703 行） | 按实现改字段名，并补 `dup` |
| 3 | companyList 返回 `company_code` + `company_name` | `list[]{code, name, alias, type, company_id}` | 按实现改键名 |
| 4 | waybill 入参只有 `bill_no` + `company_code` | 还支持 `company_name`（三级匹配，942 行） | 入参表补 `company_name` |
| 5 | waybill 返回含 `available`、缺 `status`/`start_station` 等 | 没有 `available`；有 `company_code`/`status`/`start_station`/`end_station`/`goods_name`/`package_num`（1094–1104 行） | 按实现改返回表 |
| 6 | 鉴权「也接受 query 参数 api_key」 | 只读 `HTTP_X_API_KEY`（1981 行），query 参数无效 | 删掉这句或先实现它 |

另外两处待确认：

- **`addressUpdate` 后端根本没实现**（文档接口清单里也没有）。技能侧 `scripts/address-update.mjs` 是为它预留的，上线前会返回「接口不存在」。后端补上这个接口后，删掉技能里「后端未上线」的提示即可。
- **附件版文档与线上 `guide?format=md` 不是同一份**：附件 522 行 / 15,159 字节，线上 503 行 / 15,454 字节，附件多出一段引言（给谁看 / 怎么拿最新版 / 更新规则），正文行内容一致。以哪份为准要统一，不要让两份同时挂着。

技能侧已经按**真实实现**改好（见 `references/api-fields.md`），文档改完前，技能端的取值口径不受影响。

## 8. 与旧 Python 频道的关系

旧频道 `/logistics/skill/latest.json` + `/logistics/logistics-route-query.zip`（Python 直连数据库实现）**保持不动**；Node 技能走自己的频道，互不影响。

想合并成一个频道：把 `latest.json` 的 `latest_zip` 指向新包即可，但注意旧 Python 技能用户执行 `python scripts/update_skill.py --apply` 时只校验包内 `SKILL.md` 的 `version:`，会把 Node 包当成自己的新版本装上——合并前要先停用旧频道，或让两边版本号保持一致再发。

## 9. 发布后自测清单

- [ ] 清单 200，`Content-Type: application/json`，顶层含 `version` / `sha256` / `latest_zip`
- [ ] `latest_zip` 可下载，字节数与 `bytes` 一致
- [ ] 下载后 sha256 与清单一致
- [ ] 清单的 `bytes` 与实际下载文件的字节数一致（两者必须同一次测量）
- [ ] 包顶层目录名 = `name`，内有 `SKILL.md`，其 `version:` 与清单一致
- [ ] `node scripts\update-skill.mjs --check` 退出码 3（有新版）或 0（已是最新）
- [ ] `--apply` 后本地版本号 = 清单版本号，且 `config.json` 里的 `api_key` 仍在

## 10. 临时文件卫生（技能侧自洁）

技能在系统临时目录会留两类文件，都由脚本自己回收，不该越攒越多：

| 文件 | 位置 | 回收规则 |
| --- | --- | --- |
| `lq-state-*.json`（线路查询的批次状态） | `%TEMP%` | 每次写状态时清理：超过 TTL（`config.json` 的 `cache_ttl_minutes`，默认 30 分钟）的一律删；总数最多留 8 个 |
| `find-direct-logistics.bak-*`（自更新前的整目录备份） | `%TEMP%` | 每次 `--apply` 后只保留最近 3 个，更早的删掉 |

若发现临时目录里这两个前缀的文件明显偏多，说明装的是 1.2.5 及更早的包（回收逻辑从 1.2.6 起生效），执行一次 `node scripts/update-skill.mjs --apply` 即可。
