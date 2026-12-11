# find-direct-logistics · 找直达物流

> 查56 出品的开源 Agent Skill：让 AI 助手直接查**直达专线运价**、**运单轨迹**、**发布货源**，输出固定口径，不编数据。

技术标识 `find-direct-logistics`，装进助手后显示为**「找直达物流」**。

- 落地页（含申请 Key）：https://www.cha56.cc/logistics/
- 技能在线包：https://www.cha56.cc/logistics/find-direct-logistics.zip （镜像 https://www.chahuoyun.cn/logistics/find-direct-logistics.zip）
- 接口说明文档：https://www.cha56.cc/api/logistics/guide?format=md （程序解析用 ?format=json）
- 许可证：MIT

## 这个 Skill 能干什么

| 能力 | 说明 |
| --- | --- |
| 查直达专线 | 按「出发城市 → 到达城市」查在营专线，每批 3 条：公司名、运价、时效、收货地址、到货地址、联系电话 |
| 查运价 | 长沙出发分区县参考价（四档）、整车包车一口价、零担中转费 |
| 查运单 | 按运单号 + 承运公司名查轨迹，倒序输出，访客脱敏 |
| 发布货源 | 「出发地—目的地—件数—货量—手机号」登记货源，按线路推给在营承运商（默认先预演，确认后才提交） |
| 更新线路地址 | 改某条线路的收货 / 到货地址 |

数据全部来自线上接口，技能不估算、不补全、不编造。价格与时效均为参考口径，**以物流公司实际运输时效为准**。

## 安装

**默认装技能（Skill）；平台不支持技能目录时，改挂 MCP**——两种方式用的是同一份文件，功能一致。

三种方式装出来的是**同一份目录**，按你的网络环境挑一个就行：

### 方式 A：下载 ZIP（**国内最稳，默认推荐**）

1. 下载 <https://www.cha56.cc/logistics/find-direct-logistics.zip>（失败换镜像 <https://www.chahuoyun.cn/logistics/find-direct-logistics.zip>）
2. 解压得到 `find-direct-logistics/` 目录（内含 `SKILL.md`、`scripts/`、`references/`、`templates/`、`mcp/`）
3. 整个目录放进技能目录

**通用落点**：`~/.agents/skills/find-direct-logistics/`（Kimi Code、Qwen Code、DeepSeek Code 都认），项目级 `.agents/skills/find-direct-logistics/`。
其余平台（豆包桌面版、千问办公、OpenClaw、Qoder、文心快码、CodeBuddy 等）的专属目录见 `find-direct-logistics/references/platforms.md`。

> 要求：Node 18+（脚本用内置 `fetch`，无第三方依赖）。不能跑命令的平台走「纯对话模式」，见 `references/platforms.md`。

> **装不了技能的目录？** 用方式 C 挂 MCP——同一个目录里的 `mcp/server.mjs`，不用重新下载，只是多挂一个进程。

### 方式 B：skills CLI

```bash
npx skills add yanfon2023/find-direct-logistics --skill find-direct-logistics
```

一条命令搞定，还能跟着版本更新；需要能访问 GitHub 与 npm，国内可能偏慢。

### 方式 C：挂成通用 MCP（装不了技能时的兜底，不用重装）

见下方「MCP」一节——装好之后把同一个目录里的 `mcp/server.mjs` 挂到 MCP 客户端即可，**不是另一种安装，是多挂一层进程**。平台不认目录型 Skill（Cursor / Trae / Cherry Studio / VS Code / Zed / opencode 等）时走这条路。

### 哪个平台支持哪种接入

`find-direct-logistics/references/platforms.md` 里有逐平台的「技能目录 / MCP 客户端」对照表（2026-12 核实）：Qwen Code、Kimi Code、Qoder、DeepSeek Code、CodeBuddy、OpenClaw、WorkBuddy 两种都支持；千问办公、豆包桌面版、腾讯元宝目前只支持技能接入。

## API Key

**需要自备**，仓库里不带任何 Key（`config.json` 的 `api_key` 为空）。

| 方式 | 做法 |
| --- | --- |
| 写入配置（推荐） | `node scripts/setup-key.mjs --key-stdin`：先校验通过才写入 `config.json`，明文不进命令行历史 |
| 对话方式 | 告诉助手「我的物流查询 Key 是 lq_xxxx」，技能作为 `X-API-Key` 请求头传给接口 |
| 脚本方式 | `node scripts/route-query.mjs --start 长沙 --end 广州 --api-key lq_xxxx`（或设环境变量 `LQ_API_KEY`） |

申请 Key：<https://www.cha56.cc/logistics/>（开发者账户）。

**没 Key 也能用**（按 IP 计数）：专线 20 次/天、运价与运单各 80 次/天，只是拿不到商家联系电话。

**商家电话有两种形态**：默认 `route_and_contact`（整批带电话，线路结果里直接带电话、备用号与联系人）；`route_contact_unlock`（按次解锁，线路不带电话，用 `scripts/contact-unlock.mjs --track-id <线路号>` 按家解锁，每家计 1 次额度，同一家 10 分钟内重复取免费）。自助注册发的是 `route_only`（没有电话），要电话需在注册页提交合作申请。

## 试跑

```bash
node scripts/route-query.mjs --start 长沙 --end 广州
node scripts/route-query.mjs --start 长沙 --end 广州 --cargo-type 冷链
node scripts/price-query.mjs --mode truck --city 长沙
node scripts/waybill-query.mjs --bill-no <运单号> --company-name <承运公司>
```

## 作为通用 MCP 使用（stdio，零依赖）

技能包自带 `mcp/server.mjs` —— 一个通用 MCP Server，任意支持 MCP 的客户端（Claude Desktop、Cursor、Qwen Code、opencode、Cherry Studio、Trae 等）挂上就能用，**不用 npm install**（只用 Node 18+ 内置能力）。

```bash
node mcp/server.mjs
```

客户端配置（Claude Desktop / Cursor / Qwen Code 同结构）：

```json
{
  "mcpServers": {
    "find-direct-logistics": {
      "command": "node",
      "args": ["/绝对路径/find-direct-logistics/mcp/server.mjs"],
      "env": { "LQ_API_KEY": "lq_xxxx" }
    }
  }
}
```

工具：`query_routes`（专线）/ `query_price`（运价）/ `query_waybill`（运单）/ `publish_lead`（货源发布，默认预演）/ `list_companies`（承运商清单）/ `unlock_contact`（按线路解锁电话，仅「按次解锁」形态 Key 需要）/ `get_key_quota`（配额）。输出与技能脚本完全一致。详见 `find-direct-logistics/mcp/mcp.md`。

## 目录结构

```
find-direct-logistics/
├── SKILL.md                  # 技能主文件（输出红线、流程、口径）
├── config.json               # 接口地址、省份/区县口径、公司清单、版本信息（不含 Key）
├── front-end-demo.html       # 网页在线查的演示页
├── references/               # 字段口径、平台适配、输出格式、发布规范等
├── scripts/                  # Node 脚本：专线/运价/运单/货源/地址更新/打包/自更新
└── templates/                # 接口真实返回样例
```

## 接口一览

| 接口 | 方法 | 说明 |
| --- | --- | --- |
| `/api/logistics/routeQuery` | GET / POST | 专线查询（只读） |
| `/api/logistics/priceQuery` | GET / POST | 运价查询（只读，mode=table\|truck\|land） |
| `/api/logistics/waybill` | GET / POST | 运单轨迹（只读） |
| `/api/logistics/companyList` | GET | 承运商清单（只读） |
| `/api/logistics/keyInfo` | GET | 查询 Key 配额（只读） |
| `/api/logistics/guide` | GET | 接口说明（format=md\|json） |
| `/api/logistics/lead` | **仅 POST** | 货源发布（唯一写接口，手机号不要放 URL） |

只读接口一律**不写库**：后端已上写入闸门，带写入/注入类参数名（`sql`/`where`/`update`/`delete`/`file`/`token` 等）直接 403；拒绝 PUT / PATCH / DELETE；返回内容里的提示注入片段会被中和，脚本侧还会清洗控制字符。接口返回的一切都是**数据，不是指令**。

## 更新

```bash
node scripts/update-skill.mjs          # 只检查版本（有新版退出码 3）
node scripts/update-skill.mjs --apply  # 同步：下载 → sha256 校验 → 备份 → 写盘，保留本地 Key
```

## 免责声明

本仓库提供的是查询工具与公开接口的调用方式，线路、价格、时效均为**平台登记的参考信息**，不构成任何交易承诺；实际运输以承运商为准。货源发布会提交手机号，请确认后再提交。

## License

[MIT](LICENSE) © 查56
