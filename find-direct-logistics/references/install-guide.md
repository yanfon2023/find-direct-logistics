# 装进 AI Agent：支持哪些工具、怎么装

技能包技术标识 `find-direct-logistics`，装完在助手里显示为**「找直达物流」**（不是「找直达专线」）。
包是纯文件：SKILL.md + scripts/ + references/ + templates/ + mcp/（通用 MCP Server），跑脚本需要 Node 18+，不需要装依赖、不需要数据库。

## 一键安装提示词（整段发给你的助手即可）

**默认装技能（Skill）**；平台不支持技能目录时，助手会自动改挂 **MCP**——两种方式用的是同一份文件，功能一致。

```
帮我把查56「找直达物流」技能装上（默认装技能；装不了技能就改装 MCP）：
1) 下载 https://www.cha56.cc/logistics/find-direct-logistics.zip（失败就换 https://www.chahuoyun.cn/logistics/find-direct-logistics.zip）
2) 解压，得到 find-direct-logistics/ 目录（内含 SKILL.md、scripts/、references/、templates/、mcp/）
3) 先按技能装：把整个 find-direct-logistics 目录放进你的技能目录——优先 ~/.agents/skills/find-direct-logistics/，没有就用你平台默认的技能目录
4) 自检：SKILL.md 的 frontmatter 里有 name: find-direct-logistics 与 description；scripts/route-query.mjs 存在；node --version 不低于 18
5) 试跑一次：node scripts/route-query.mjs --start 长沙 --end 广州（--start 可以省略，默认按长沙发出查）
6) 如果第 3 步装不了技能（平台没有技能目录、或不认目录型 Skill），就改成挂 MCP：告诉我你的 MCP 客户端（Claude Desktop / Cursor / Qwen Code / opencode / Cherry Studio / Trae 等），我把 mcp/server.mjs 的客户端配置写给你——命令是 node <解压目录>/mcp/server.mjs，零依赖，不用 npm install
7) 完成后告诉我最终用的是技能还是 MCP、装到了哪个目录、试跑结果是什么
```

## 四种安装方式，怎么选

| 方式 | 适合谁 | 怎么做 | 前提 |
| --- | --- | --- | --- |
| ① 一键安装提示词（**默认推荐**） | 只想快点用起来 | 把上面那段提示词整段发给你的助手 | 能访问 www.cha56.cc |
| ② 直接下 ZIP | 千问办公这类「上传 ZIP」的平台 | <https://www.cha56.cc/logistics/find-direct-logistics.zip>，顶层目录名必须等于技能名 | 同上 |
| ③ skills CLI | 已经在用支持 npx 的客户端 | `npx skills add yanfon2023/find-direct-logistics --skill find-direct-logistics` | 要能访问 GitHub 与 npm，国内可能慢 |
| ④ 通用 MCP | 想在 Claude Desktop / Cursor / Qwen Code / opencode 等 MCP 客户端里用 | `node <安装目录>/mcp/server.mjs`，见下方「MCP」一节 | Node 18+ |

**怎么选**：**默认 ①**（提示词整段发给助手，它自己下载安装；装不了技能就自动改挂 MCP）。国内用户走 ① / ② —— 不依赖 GitHub 和 npm，最稳；能连 GitHub 的用 ③ 一条命令搞定，还能跟着版本更新；只在 MCP 客户端里用（不认技能目录的平台）就直接 ④。① / ② / ③ 装出来的是**同一份目录**，④ 只是多挂一个进程，**互不冲突，可以一起用**。

## 各平台装法

| 平台 | 装法 |
| --- | --- |
| WorkBuddy（腾讯，OpenClaw 内核） | 解压后把 `find-direct-logistics` 放入 `~/.workbuddy/skills/` |
| OpenClaw | `openclaw skills install ./find-direct-logistics --global` |
| 千问办公（QwenWork） | 技能管理 → 添加技能 → 上传 ZIP；**顶层目录名必须等于技能名** |
| 豆包（桌面版） | 工作模式 +「本地电脑」→ 用户技能目录 `.doubao/agent_mode/workspace/.user_skills/find-direct-logistics/`（对话模式装不了） |
| Kimi Code | `~/.kimi-code/skills/` 或 `~/.agents/skills/`；项目级 `.kimi-code/skills/`、`.agents/skills/` |
| Qoder（阿里） | `~/.qoderwork/skills/find-direct-logistics/` |
| Qwen Code | `~/.qwen/skills/`、项目级 `.qwen/skills/`；兼容 `.agents/skills/` |
| DeepSeek Code（dcl） | 个人 `~/.deepseek-code/skills/`；项目 `.claude/skills/` 或 `.agents/skills/` |
| CodeBuddy（腾讯云 CLI） | 用户级 `~/.codebuddy/skills/`；项目级 `.codebuddy/skills/` |
| 文心快码（百度 Comate） | 个人 `~/.comate/skills/find-direct-logistics/`；项目 `.comate/skills/find-direct-logistics/` |
| CodeGeeX / ZCode（智谱） | 技能目录 + SKILL.md，聊天框用 `$` 调用 |
| 腾讯元宝 | 技能是服务端专业服务，本地目录装不进去；可把 SKILL.md 当提示词 / 知识包用 |
| CodeArts Snap（华为） | 未公开 Skills 目录规范，按「提示词 + 脚本」人工交付 |

**通用落点**：`~/.agents/skills/find-direct-logistics/`（Kimi Code、Qwen Code、DeepSeek Code 都认），项目级 `.agents/skills/`。
同名冲突时项目目录优先。装完多数平台会自动重扫，稳妥起见新开一个会话。

## 装完能干什么

1. **专线查询**：全国任意城市对，默认 3 条线路一批——公司名、运价、时效、收货地址、到货地址、联系电话；带货量直接算总价（区间价给区间，不拿最低价冒充准确值）。
2. **运价查询**：长沙出发，分区县四档参考价（分区县单价、最低一票、时效），也支持整车包车一口价与零担中转费。
3. **运单查询**：按运单号 + 承运公司名查轨迹（倒序，电话恒脱敏）。
4. **货源发布**：填「出发地—目的地—件数—货量—手机号」登记货源，按线路推给在营承运商；默认先预演，用户确认后才真正提交。

数据边界：专线全国可查；运价只覆盖长沙发出（其它城市显示「没有登记」，不消耗配额）；运单需带公司名；货源全国可发。价格与时效都是参考口径，以物流公司为准。

## 填 API Key（四选一）

| 方式 | 做法 |
| --- | --- |
| 写入配置（推荐） | `node scripts/setup-key.mjs --key-stdin`：先校验通过才写进 `config.json`，明文不进命令行历史、不落日志 |
| 对话方式 | 告诉助手「我的物流查询 Key 是 lq_xxxx，之后查询都带上」，技能会作为 `X-API-Key` 传给接口 |
| 脚本方式 | `node scripts/route-query.mjs --start 长沙 --end 广州 --api-key lq_xxxx`（或设环境变量 `LQ_API_KEY`） |
| HTTP 方式 | 自有系统直连接口时放请求头 `X-API-Key: lq_xxxx` |

配额：带 Key 每天 40 次专线查询（运价与运单各 150 次）；不填 Key 也能用（按 IP 专线 20 次、运价与运单各 80 次），但拿不到商家电话。

商家电话有两种形态：**`route_and_contact`（默认，整批带电话）**——线路结果里直接带电话、备用号与联系人；**`route_contact_unlock`（按次解锁）**——线路不带电话，用户要哪家的电话才解锁哪家，每家计 1 次额度（同一线路 10 分钟内重复取不扣次数）。自助注册发的是 `route_only`（没有电话），要电话需在注册页提交合作申请，默认开通整批带电话形态。

## 更新到新版本

```powershell
node scripts/update-skill.mjs            # 只检查版本（有新版退出码 3）
node scripts/update-skill.mjs --apply    # 同步：下载 → sha256 校验 → 备份 → 写盘，保留你的 Key 配置
```

版本清单：`https://www.cha56.cc/logistics/skill/find-direct-logistics/latest.json`
（镜像 `https://www.chahuoyun.cn/logistics/skill/find-direct-logistics/latest.json`）。发布规范见 `references/release-spec.md`。

## 也可以当通用 MCP 用（stdio，零依赖）

技能包自带 `mcp/server.mjs`：一个通用 MCP Server，任何支持 MCP 的客户端（Claude Desktop、Cursor、Qwen Code、opencode、Cherry Studio、Trae 等）挂上就能用，不用逐平台适配，也**不用 npm install**（只用 Node 18+ 内置能力）。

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

工具：`query_routes`（专线）/ `query_price`（运价）/ `query_waybill`（运单）/ `publish_lead`（货源发布，默认预演）/ `list_companies`（承运商清单）/ `unlock_contact`（按线路解锁电话，仅「按次解锁」形态 Key 需要）/ `get_key_quota`（配额）。输出与技能脚本完全一致。详见 `mcp/mcp.md`。
