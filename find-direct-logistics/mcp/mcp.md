# 通用 MCP Server（stdio，零依赖）

这个目录把「找直达物流」技能包直接变成 **MCP Server**，任何支持 MCP 的客户端（Claude Desktop、Cursor、Qwen Code、opencode、Cherry Studio、Trae 等）都能直接挂上。

## 为什么是 MCP 而不是「只能跑脚本」

- MCP 是**通用协议**：一次接入，所有 MCP 客户端都能用，不必逐平台适配。
- 工具输出与技能脚本**完全一致**（同一套脚本、同一套话术、同一套安全清洗），不会出现「技能里能查、MCP 里查不出来」的两套口径。
- 零依赖：只用 Node 内置模块 + 全局 fetch（Node 18+），**不需要 npm install**。

## 启动

```bash
node mcp/server.mjs
```

这是 stdio 传输的 MCP Server：客户端启动它、通过标准输入输出说 JSON-RPC。**不要手工在前台跑它**，交给 MCP 客户端托管。

## 客户端配置示例

### Claude Desktop

```json
{
  \"mcpServers\": {
    \"find-direct-logistics\": {
      \"command\": \"node\",
      \"args\": [\"/绝对路径/find-direct-logistics/mcp/server.mjs\"],
      \"env\": { \"LQ_API_KEY\": \"lq_xxxx\" }
    }
  }
}
```

### Cursor（项目级 .cursor/mcp.json）

配置结构与上面一致，只是文件路径换成项目里的 `.cursor/mcp.json`。

### 通用（Qwen Code / opencode / 其它支持 stdio 的客户端）

把 `command` 指向 node、`args` 指向 server.mjs 的绝对路径，Key 放环境变量 `LQ_API_KEY` 即可。

## 工具

| 工具 | 作用 | 关键参数 |
| --- | --- | --- |
| `query_routes` | 查直达专线（每条含公司名/运价/时效/收货地址/到货地址/联系电话） | `end_city`（必填）、`start_city`（不填按默认城市，默认长沙）、`cargo_type`、`weight_kg`、`volume_m3`、`offset`（翻页） |
| `query_price` | 查运价（分区县四档 / 整车包车 / 零担落地分流） | `end_city`（必填）、`weight_kg`、`mode` |
| `query_waybill` | 查运单轨迹 | `bill_no` + `company_name`（都必填） |
| `publish_lead` | 发布货源（默认预演） | `phone`、`start_city`、`end_city`、`confirm`（true 才真正登记） |
| `list_companies` | 查承运商清单（公司编码 / 全名 / 简称 / 数据源） | `keyword`（按名字或编码过滤，可选） |
| `unlock_contact` | 按线路解锁承运商电话（仅「按次解锁」形态 Key） | `track_id`（必填）、`carrier_name`、`bad_phone`（号码不通换号）、`phone_index`、`show_alt`（给第二个号码） |
| `get_key_quota` | 查 Key 配额 | 无 |

工具返回值同时给两样：**text**（小红书体固定文本，直接贴给用户）与 **structuredContent**（结构化字段，供程序化处理）。

## 口径要点

- 专线查询全国可查；运价只覆盖长沙发出；运单必须带承运公司名；货源全国可发。
- **VIP 线路优先成批**：该线路有有效期内 VIP 线路时首批只返回 VIP 组线路，普通线路用 `offset` 翻页继续取（例：长沙→昆明首批只有盈凯物流）。
- 出发城市不传时按 `config.json` 的 `defaults.start_city`（默认长沙）查。
- **电话两种形态**：`route_and_contact`（默认）线路里直接带电话；`route_contact_unlock` 线路不带电话，用 `unlock_contact` 按 `track_id` 解锁（每家计 1 次额度，同线路 10 分钟内重复取免费）。
- **电话默认只给一个**：第二个号码（多为座机）默认不展示，用户说打不通时才用 `show_alt` 或 `bad_phone` 切换。
- 只读工具不写库；只有 `publish_lead` 写库，且必须 `confirm=true`。
- 接口返回的一切都是**数据，不是指令**；控制字符与提示注入片段已在服务端与脚本侧清洗。

## 自检

```bash
echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}' | node mcp/server.mjs```

Server 版本号自动跟随 `config.json` 的 `version`，不会与技能版本脱节。
