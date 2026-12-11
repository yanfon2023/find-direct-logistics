# 跨平台适配

本技能是标准的目录型 Agent Skill：一个目录 + 一份 `SKILL.md`（frontmatter 带 `name` / `description`），可选 `scripts/`、`references/`、`templates/`。各平台的差别只在**放在哪、怎么调用**。

## 先记三条通用规则

1. **目录名 = 技能名**：`find-direct-logistics/SKILL.md`。frontmatter 必须有 `name` 和 `description`，缺一个平台就加载不出来（`name` 只能用小写字母、数字、连字符）。
2. **通用落点**：个人级 `~/.agents/skills/find-direct-logistics/`，项目级 `.agents/skills/find-direct-logistics/`。Kimi Code、Qwen Code、DeepSeek Code 都认这个目录；平台不认时再用各家私有目录。
3. **要有 Node 18+**：脚本用内置 `fetch`，没有终端的平台走「纯对话模式」（见下）。

## MCP 支持对照（2026-12 核实）

同一份技能目录，**Skill 和 MCP 两种接入方式都在包里**（`mcp/server.mjs`）。下表是各平台目前的能力：

| 平台 | 技能目录（Skill） | MCP 客户端 | 说明 |
| --- | --- | --- | --- |
| Qwen Code | ✅ | ✅ | 官方有 MCP 特性页，也支持 `npx skills add` |
| Kimi Code | ✅ | ✅ | 官方有 MCP 文档 |
| Qoder | ✅ | ✅ | 阿里云官方 MCP 指南 |
| DeepSeek Code（dcl） | ✅ | ✅ | 官方 MCP 页，支持 stdio / HTTP 等四种连接方式 |
| CodeBuddy（腾讯云 CLI） | ✅ | ✅ | 腾讯云有 MCP 使用文档 |
| OpenClaw | ✅ | ✅ | 原生支持 MCP |
| WorkBuddy（OpenClaw 内核） | ✅ | ✅ | 同 OpenClaw |
| Claude Code / Claude Desktop | ✅ | ✅ | Skill 走目录，桌面端主要走 MCP |
| Cursor / Trae / Cherry Studio / Windsurf / Cline / VS Code / Zed / 5ire / opencode / Continue | 看客户端 | ✅ | 主流 MCP 客户端，Skill 侧不一定认目录型 Skill |
| 千问办公（QwenWork） | ✅（上传 ZIP） | ❌ | 平台只提供技能上传，没有 MCP 接入位 |
| 豆包（桌面版） | ✅（工作模式+本地电脑） | ❌ | 未见公开的 MCP 接入方式 |
| 腾讯元宝 | ✅（服务端技能） | ❌ | 服务端技能，装不了本地目录，也没有 MCP 客户端 |
| 文心快码（Comate） | ✅ | 待核实 | 官方资料未见 MCP 接入说明 |
| CodeGeeX / ZCode | ✅ | 待核实 | ZCode 有插件市场，是否能挂 MCP 未见公开说明 |
| CodeArts Snap（华为） | ❌（按提示词+脚本人工交付） | 待核实 | 未查到公开的 Skills 目录规范 |

**怎么用这张表**：**默认一律先装 Skill**——只支持 Skill 的平台（千问办公、豆包、元宝等）走安装提示词或上传 ZIP；两边都支持的平台也先装 Skill，**装不了技能目录的平台才改装 MCP**（同一个目录里的 `mcp/server.mjs`，不用重新下载，只是多挂一层进程）。

## 两种运行模式

| 模式 | 适用 | 做法 |
| --- | --- | --- |
| 脚本模式（推荐） | 平台有终端/工作区，能跑 Node 18+ | 把整个技能目录放进去，让 Agent 执行 `node scripts/route-query.mjs --start 长沙 --end 广州`，脚本输出即最终答案 |
| 纯对话模式 | 平台只能读文件、发 HTTP，不能跑命令 | Agent 读 `SKILL.md` + `references/field-map.md`，按字段口径直接调接口，输出格式不变 |

纯对话模式要准备三样东西：

- 接口基址：`https://www.cha56.cc/api/logistics/`（各接口路径见 `config.json` 与 `references/field-map.md`）
- 字段口径：`references/field-map.md`（每个接口的请求字段、返回字段、错误码）
- 真实返回样例：`templates/sample-responses.json`（专线 / 运价三种 mode / 运单 / 货源 / 各类报错的线上真实返回）

## 各平台落点与导入方式

| 平台 | 形态 | 落点 / 导入方式 | 备注 |
| --- | --- | --- | --- |
| 豆包（桌面版） | 目录型 Skill | 工作模式 +「本地电脑」→ 用户技能目录 `.doubao/agent_mode/workspace/.user_skills/find-direct-logistics/` | 对话模式装不了技能，必须切工作模式；路径随版本变，以应用内技能面板显示的实际目录为准 |
| WorkBuddy（腾讯，OpenClaw 内核） | 目录型 Skill + 插件 | `openclaw skills install ./find-direct-logistics --global` | 官方建议先装 Node.js LTS；「技能」与「MCP 插件」是两套东西 |
| 腾讯元宝 | 平台侧技能 | 侧边栏「技能」→ 技能市场安装 | 本地目录装不进去（元宝的技能是服务端专业服务）；要接只能走开放平台，或把 `SKILL.md` 当提示词/知识包用 |
| OpenClaw | CLI | `openclaw skills install ./find-direct-logistics --global`；`openclaw skills check` 验证 | 也支持从 Git / ClawHub 装；`openclaw skills update --all` 更新 |
| 千问办公（QwenWork） | 上传 ZIP | 技能管理 → 添加技能 → 上传技能 ZIP 包 | **ZIP 顶层目录必须等于技能名**；ZIP ≤ 10 MB；需填版本号、描述与「支持的客户端」 |
| Kimi Code | 目录型 Skill | `~/.kimi-code/skills/` 或 `~/.agents/skills/`；项目级 `.kimi-code/skills/` 或 `.agents/skills/` | `/skill:find-direct-logistics` 调用；同名时项目目录优先；`extra_skill_dirs` 可加目录 |
| Qoder（阿里） | 目录型 Skill | `~/.qoderwork/skills/find-direct-logistics/` | 技能广场安装、对话内 find-skill 安装，或直接上传 `SKILL.md` 及辅助文件；`/` 快捷调用 |
| Qwen Code | 目录型 Skill | `~/.qwen/skills/`、项目级 `.qwen/skills/`；兼容 `.agents/skills/` | `npx skills add <owner>/<repo> --skill <name> -a qwen-code`；目录有变化会自动重新加载 |
| DeepSeek Code（dcl） | 目录型 Skill | 个人：数据目录 `skills/`（默认 `~/.deepseek-code/skills/`，`DEEPSEEK_CODE_DATA_DIR` 可改）；项目：`.claude/skills/` 或 `.agents/skills/` | 同名时 `.agents` 优先；`/find-direct-logistics` 调用 |
| CodeBuddy（腾讯云 CLI） | 目录型 Skill | 项目级 `.codebuddy/skills/`；用户级 `~/.codebuddy/skills/` | 模型按 description 自动触发，无需斜杠命令 |
| 文心快码（百度 Comate） | 目录型 Skill | 项目级 `.comate/skills/find-direct-logistics/`；个人级 `~/.comate/skills/find-direct-logistics/` | `/create-skill` 生成、`/find-skills` 搜索、技能广场安装；`/` 手动调用 |
| CodeGeeX / ZCode（智谱） | 目录型 Skill | 技能目录 + `SKILL.md`，聊天框用 `$` 调用 | ZCode 有官方插件市场，可把技能与命令、MCP 一起打包 |
| CodeArts Snap（华为） | IDE 插件 | 未查到公开的 Skills 目录规范 | 按「提示词 + 脚本」方式人工交付：把 `SKILL.md` 贴成系统提示，把 `scripts/` 放本地手动跑 |

## API Key 怎么配

优先级：命令行 `--api-key` > 环境变量 `LQ_API_KEY` > `config.json` 的 `api_key`。

- **有终端**：让用户在终端跑 `node scripts/setup-key.mjs --key-stdin`（先校验后写入，验不过不写），Key 落 `config.json`。
- **不想落盘**：设环境变量 `LQ_API_KEY`（各平台的「环境变量 / Secrets」设置里配）。
- **纯对话模式**：让用户在对话里给 Key，Agent 带 `X-API-Key` 请求头调用；**不要**把 Key 写进知识包、提示词或回复里。
- 没 Key 也能用：脚本自动降级为匿名查询（专线 20 次/天、运价与运单各 80 次/天，按 IP 计），只是**拿不到商家电话**。

## 打包分发

`node scripts/package-skill.mjs --out <路径>` 产出顶层目录为 `find-direct-logistics/` 的 ZIP，并**自动剥离 `config.json` 里的 `api_key`**（不带明文 Key 分发）。上传千问办公等「上传 ZIP」型平台直接用这个包。

## 常见坑

- 装完不生效：多数平台会自动重扫技能目录，稳妥起见新开一个会话再试。
- 同名冲突：项目目录优先于个人目录（Kimi Code / Qwen Code / DeepSeek Code 都有这个规则）。
- 平台自带的 find-skill / 技能广场只能装它市场里的技能；本地目录的技能要用「复制目录 / 手动上传」的方式装。
- 千问办公的 ZIP 顶层目录名必须与技术标识一致，否则上传后找不到 `SKILL.md`。
- 豆包只有工作模式 + 本地电脑能装技能；对话模式装不了。
- 脚本是 Node 18+ 语法（`.mjs` + 顶层 await），老版本 Node 会报语法错。
