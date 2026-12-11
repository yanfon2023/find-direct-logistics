# 字段对照表（v1.2.0 · 2026-12-12）

> 全部接口统一壳：`{code, msg, time, data}`，**HTTP 状态码恒等于 `code`**。
> 下表「英文键」就是 JSON 里的真实键名，可直接映射到数据库字段或前端表单。
> 单位口径：重货一律 **元/吨**、泡货 **元/方**、整车/送货 **元/趟**、`heavy_price` 源表为 元/kg（×1000 = 元/吨）。

## 0. 通用壳与请求头

| 英文键 | 中文 | 类型 | 说明 |
| --- | --- | --- | --- |
| `code` | 业务码 | int | 200 成功；400 参数错；401 未登录；402 额度用尽；403 无权限；404 无数据；429 超频/超额；500/502 服务异常 |
| `msg` | 提示语 | string | 直接可展示给终端用户，不得改写数量与单位 |
| `time` | 服务器时间 | int | Unix 秒 |
| `data` | 业务数据 | object | 见各接口 |
| `X-API-Key` | 授权 Key | header | 请求头传入，缺省=匿名；**不接受 query 参数 `key`** |
| `X-Quota-Scope` | 配额维度 | header | `ip` / `key` / `billing` |
| `X-Quota-Limit` | 配额上限 | header | int |
| `X-Quota-Used` | 已用次数 | header | int |
| `X-Quota-Remaining` | 剩余次数 | header | int |
| `X-Quota-Reset` | 重置时间 | header | `YYYY-MM-DD 00:00:00` |

## 0.5 Key 形态与电话策略

| 形态（`api_keys.permission`） | routeQuery 线路 | 电话怎么拿 | 计费 |
| --- | --- | --- | --- |
| 匿名（无 Key） | ✅ | ❌ 永远不返回 | 按 IP：专线 20 次/天 |
| `route_only` | ✅ | ❌ 也没有 `contact` 键 | 按 Key：专线 40 次/天 |
| **`route_and_contact`（默认）** | ✅ | ✅ 每条线路直接带 `contact` | 同 routeQuery，不额外扣 |
| `route_contact_unlock` | ✅（不带电话） | 拿 `track_id` 调 `contact` 按家解锁 | 每次解锁 1 次；10 分钟内重复免费；换号免费 |

**`contact_mode` 与 `result_list[].contact` 的对应**（前端按 `contact_mode` 分流）：

| `contact_mode` | `is_allow_contact` | `result_list[].contact` |
| --- | --- | --- |
| `inline` | true | 存在：`{contact_person, full_phone, full_phone_2}` |
| `unlock` | false | **键不存在**（不是 null） |
| `none` | false | **键不存在**（不是 null） |

判断要用字段是否存在，不要读 `contact` 的空值。

## 0. 安全与只读边界

| 项 | 说明 |
| --- | --- |
| 只读接口 | `routeQuery` / `priceQuery` / `waybill` / `companyList` / `guide` / `keyInfo` / `skillVersion` 一律不写库、不落文件；`routeQuery` 传 `customer_phone` 不会自动建线索，要建线索须显式传 `create_lead=1` |
| 写入接口 | `lead`（货源发布：手机号 + 分钟频控 + 每日 20 次/IP）、`keyApply` / `devApply` / `devUpload` / `devOrder`（需扫码登录态） |
| 参数闸门 | 只读接口出现写入类/注入类参数名（`sql`/`where`/`update`/`delete`/`file`/`token` 等）→ 403；数组型入参 → 400；含控制字符 → 400；超 500 字 → 400；文件上传与方法覆盖头一律拒绝 |
| 错误口径 | 异常只返回通用文案，不返回 SQL 错误、堆栈、服务器路径；返回文本已剔除控制字符并中和「忽略以上指令」类提示注入片段 |
| 响应头 | `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer` |
| 日志 | 审计日志只落白名单参数，`api_key` / token / Cookie 不入库 |
| 请求方法 | 只读接口 GET / POST 都行；货源发布（lead）只接受 POST（参数不要放网址里，会进访问日志与浏览器历史）；只读接口拒绝 PUT / PATCH / DELETE |

## 1. 专线查询 `routeQuery`

### 1.1 请求字段

| 英文键 | 中文 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- | --- |
| `start_city` | 出发地 | string | 是 | 支持「长沙」/「长沙市」/「长沙县」；≤20 字 |
| `end_city` | 目的地 | string | 是 | 同上；**区**自动折到父级市，**县/县级市**直查 |
| `goods_type` | 货物类型 | string | 否 | 普货/大件/泡货/整车/搬家，缺省普货（文案口径，不参与线路筛选） |
| `cargo_type` | 货物类型分流 | string | 否 | 普货 / 冷链 / 全部；按承运商 `company.type_id` 判定（命中「冷链」即冷链）；不传 = 不过滤（老客户端行为不变） |
| `weight` | 重量 | number | 否 | kg，0~100000 |
| `volume` | 体积 | number | 否 | m³，0~1000 |
| `need_pickup` | 需上门提货 | bool | 否 | 仅用于匹配提示，不改变检索 |
| `need_delivery` | 需送货上门 | bool | 否 | 同上 |
| `filter_direct` | 只看直达 | bool | 否 | true 只返回直达线路 |
| `customer_phone` | 客户手机 | string | 否 | 未授权时用于留资，`^1[3-9]\d{9}$` |
| `all` | 调试全量 | int | 否 | `1` 且 Key 已授权时跳过分页；仅排障用，生产勿传 |

### 1.2 返回字段

| 英文键 | 中文 | 类型 | 说明 |
| --- | --- | --- | --- |
| `query_key` | 查询键 | string | `出发市-目的市`，如 `长沙市-广州市` |
| `city_resolved.start` / `.end` | 城市解析结果 | object | `input` 原始输入、`level`=city/county、`city_id`、`city_name`、`parent_city_id`、`parent_city_name`、`folded_from`（区折市时的原区名）、`fallback_used` |
| `city_resolved.fallback_chain` | 回退链 | array | 记录 R1 直查 → R2 起点省会/终点父市 的命中层级，空数组=一次命中 |
| `is_allow_contact` | 是否可给电话 | bool | 仅 `route_and_contact` Key 为 true |
| `contact_mode` | 电话形态 | string | `inline`=整批带电话(route_and_contact) / `unlock`=线路不带电话、按公司解锁(route_contact_unlock) / `none`=无电话权限 |
| `result_list` | 线路列表 | array | 每条=一条在营线路（`track` 一行） |
| `page` | 翻页信息 | object | `offset`/`size`/`total`/`has_more`/`window_seconds`/`next_at`/`charged`（另 `vip_count` 本线路 VIP 线路条数、`batch_count` 本批实际条数） |
| `summary` | 汇总 | object | 见 1.4 |
| `risk` | 风险标记 | array | `no_route` / `no_direct` / `lead_saved` / `lead_save_failed` / `phone_invalid` / `price_fallback` / `debug_all` |
| `entitlement` | 权限判定 | string | `anonymous` / `ok` / `route_only` / `key_not_found` / `key_disabled` / `key_expired` |
| `reviewed_companies` | 有评价公司数 | int | — |
| `reviewed_routes` | 有评价线路数 | int | — |
| `quota` | 配额 | object | `scope`/`limit`/`used`/`remaining`/`day`/`reset_at`/`action`，超额时 `over=true`，计数故障时 `degraded=true` |

### 1.3 `result_list[]` 单条线路

| 英文键 | 中文 | 类型 | 说明 |
| --- | --- | --- | --- |
| `track_id` | 线路主键 | int | `track.id` |
| `route_name` | 线路名 | string | 如「长沙→广州专线」 |
| `carrier_name` | 承运商 | string | 公司简称 |
| `transit_type` | 运输方式 | string | `直达` / `中转`（`zhongzhuan_city_name` 为空=直达） |
| `transit_days` | 时效 | string | 如「1天」；`shixiao<=0` 时为「以网点确认为准」 |
| `price_ref` | 参考价 | object | `heavy_price` 重货（元/吨）、`heavy_unit`、`light_price` 泡货（元/方）、`light_unit`、`truck_price` 整车（文字） |
| `support_goods` | 可运货物 | array | 默认 `["普货"]`，按货物类型追加 |
| `cargo_type` | 货物类型 | string | `普货` / `冷链`（按承运商 `company.type_id` 判定，不靠地址关键词猜） |
| `vip` | VIP 标记 | bool | 有效期内 VIP 线路（`track.vip_status=1` 且 `vip_end_time` 未过期）= true；VIP 组线路优先成批展示 |
| `contact` | 联系人与电话 | object | **仅 `route_and_contact`** 返回：`contact_person` + `full_phone`（主号）+ `full_phone_2`（备用号，无则空串）；`route_contact_unlock` 不返回此键 |
| `pickup` | 提货方式 | string | 如「可协商」 |
| `delivery` | 送货方式 | string | 如「可协商」 |
| `delivery_area` | 末端落点区县 | string | 该线路送达的区县，如「白云区」 |
| `network` | 网点 | string | `起运地网点 · 目的地网点` |
| `remark` | 备注 | string | 可为空 |
| `review` | 货主评价 | object | 仅该公司有评价时出现：`count`/`avg_rating`/`items[]`（`content`/`rating`/`rating_text`/`nickname`/`waybill_no`/`created_at`）/`this_route`（同结构，本条线路细分） |
| `contact` | 联系方式 | object | **仅 `is_allow_contact=true` 出现**：`contact_person`、`full_phone`；未授权时整个键不存在 |

### 1.4 `summary`

| 英文键 | 中文 | 类型 | 说明 |
| --- | --- | --- | --- |
| `carrier_count` | 承运商家数 | int | — |
| `cargo_counts` | 冷链/普货条数 | object | `普货` / `冷链` 两条数，**不受 `cargo_type` 过滤影响** |
| `vip_count` | VIP 线路条数 | int | 本线路有效期内 VIP 线路条数（VIP 组单独成批） |
| `cargo_type` | 本次货物类型口径 | string | 普货 / 冷链 / 全部 |
| `direct_count` | 直达条数 | int | — |
| `district_count` | 覆盖区县数 | int | — |
| `districts` | 区县名列表 | array | — |
| `price_range` | 价格区间 | object | `min`/`max`/`unit`（元/吨）/`band`（如 1000-5000kg） |
| `transit_rule` | 时效规则 | string | 如「直达T+1，中转T+2」 |
| `distance_km` | 里程 | number | 无数据时为 null，**不得编造** |
| `highway` | 高速 | string | 无数据时为空串 |
| `service_content` | 服务内容 | array | 整车/零担/大件运输/搬运装卸/仓储配送 |

## 1.5 电话解锁 `contact`（GET/POST）

按公司解锁承运商电话——**仅 `route_contact_unlock` 形态的 Key 可调**；匿名 / `route_only` → 403；`route_and_contact`（整批形态）→ 403「无需调用本接口」。

### 1.5.1 请求字段

| 英文键 | 中文 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- | --- |
| `track_id` | 线路号 | int | 是 | routeQuery `result_list[].track_id` 对外线路号 |
| `carrier_name` | 公司名 | string | 否 | 与线路登记公司名不符 → 400 |
| `bad_phone` | 不通号码 | string | 否 | 号码反馈：回传不通的号码，落库并返回下一个备用号（**不扣次数**） |
| `phone_index` | 号码下标 | int | 否 | 0 起下标，传 1 表示主号不通要第 2 个号；与 `bad_phone` 二选一 |

### 1.5.2 返回字段

| 英文键 | 中文 | 类型 | 说明 |
| --- | --- | --- | --- |
| `carrier_name` | 承运公司名 | string | 线路登记名 |
| `contact_person` | 联系人 | string | — |
| `full_phone` | 当前号码 | string | 号码反馈时为备用号 |
| `full_phone_2` | 再下一个备用号 | string | 没有则空串 |
| `phone_index` | 号码下标 | int | 0 起 |
| `feedback_recorded` | 已记录反馈 | int | 1=已落库（换号不扣费） |
| `route` | 线路 | string | 如「长沙市→昆明市」 |
| `charged` | 是否扣费 | int | 1=本次扣额度；0=窗口内重复或换号 |
| `repeat` | 窗口内重复 | int | 1=10 分钟内重复获取（回快照） |
| `window_seconds` | 防双扣窗口 | int | 600 |

> 计费：每次解锁计 1 次；同 Key + 同 `track_id` 10 分钟内重复取免费（repeat=1, charged=0）；换备用号不扣；免费 Key 每日上限 10 次。

## 2. 运价查询 `priceQuery`

### 2.1 请求字段

| 英文键 | 中文 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- | --- |
| `mode` | 口径 | string | 否 | `truck`（默认，整车包车）/ `land`（零担落地分流）/ `table`（分区县四档表） |
| `origin` / `start_city` | 出发地 | string | 否 | 缺省「长沙」；land/table 目前只覆盖长沙出发 |
| `end_city` | 目的地 | string | 是 | 「南宁」/「南宁市」 |
| `dest_id` | 目的地 id | int | 否 | 不传则用 `end_city` 解析 |
| `district` | 到达区县 | string | land 必填 | 与运价表 `destination_district` 精确匹配 |
| `city` | 到达城市（land） | string | 否 | 模糊匹配，防同名区县串档 |
| `town` | 到达乡镇/街道 | string | type=0 必填 | 送货费按区县→乡镇扣档 |
| `type` | 提送货 | int | 否 | `0`=送货上门（默认，需 town）/ `1`=自提（只算中转费） |
| `weight` | 重量 | number | 是 | kg；计费重量 = max(实重, 体积×333.33) |
| `volume` | 体积 | number | 否 | m³ |
| `truck_idx` | 车型序号 | int | 否 | truck 模式指定车型，-1=自动匹配 |

### 2.2 返回字段 · `mode=land`（零担）

| 英文键 | 中文 | 类型 | 说明 |
| --- | --- | --- | --- |
| `available` | 是否有数据 | bool | false 时看顶层 `msg` |
| `transit` | 中转费 | object | 见下 |
| `transit.label` | 计费方式 | string | `按重货计` / `按轻货计` / `按最低一票计` |
| `transit.amount` | 中转费金额 | string | 元，2 位小数 = max(重货额, 轻货额, 最低一票) |
| `transit.unit_price` | 重货单价 | string | **元/吨**（源表 元/kg×1000） |
| `transit.unit` | 重货单位 | string | 恒 `元/吨` |
| `transit.unit_price_light` | 泡货单价 | string | **元/方** |
| `transit.light_unit` | 泡货单位 | string | 恒 `元/方` |
| `transit.chargeable_weight` | 计费重量 | number | kg |
| `transit.min_charge` | 最低一票 | string | 元 |
| `delivery` | 送货费 | object | 仅 `type=0` 且取到档位时出现：`route`（区县→乡镇）、`amount`（元）、`unit`（恒 `元/趟`）、`handover`（`中心送货`/`非中心送货`） |

### 2.3 返回字段 · `mode=table`（分区县四档）

| 英文键 | 中文 | 类型 | 说明 |
| --- | --- | --- | --- |
| `query_key` | 查询键 | string | `出发市-目的市`（带区县时 `-区县`） |
| `chargeable_weight` | 计费重量 | number | kg |
| `band` | 重量档 | string | `0-300kg` / `300-1000kg` / `1000-5000kg` / `5000kg以上` |
| `unit_price` | 单价 | string | **元/吨** |
| `unit` | 单位 | string | 恒 `元/吨` |
| `total_price` | 合计 | string | 元，最低一票 15 元 |
| `min_charge` | 最低一票 | int | 15 |
| `delivery_days` | 时效 | int/null | 天 |
| `district_list` | 分区县价 | array | `[{district, price, unit}]` |
| `price_basis` | 价格口径 | string | `分区县四档报价表（元/吨）`；回退时 `线路均价（未分重量档）` |
| `risk` | 风险标记 | array | 回退均价时含 `price_fallback`，**必须向用户标注** |
| `disclaimer` | 免责 | string | 固定「价格随货量、淡旺季浮动，以专线实时报价为准」 |

### 2.4 返回字段 · `mode=truck`（整车包车）

| 英文键 | 中文 | 类型 | 说明 |
| --- | --- | --- | --- |
| `available` | 是否有执行价 | bool | 非长沙出发通常 false |
| `vehicle` | 车型 | string | 如「4.2米·4吨」 |
| `size` | 车厢尺寸 | string | 如 `4.2×2.1×2.5m` |
| `estimate` | 包车总价 | string | 元，**按趟**（不是元/吨） |
| `unit` | 单位 | string | 恒 `元/趟` |
| `km` | 里程 | int | km |
| `eta` | 预计时效 | string | 如「1天（24小时）」 |
| `msg` | 无价提示 | string | `available=false` 时顶层 `msg` 同文案 |

## 3. 运单查询 `waybill`

### 3.1 请求字段

| 英文键 | 中文 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- | --- |
| `bill_no` | 运单号 | string | 是 | 4~40 位字母数字 |
| `company_code` | 承运商编码 | string | 否 | 如 `sys_22`，取自 `companyList` |
| `company_name` | 承运商名称 | string | 否 | 清单名或应答名均可（如 金城速运 / 金城物流） |

> 解析优先级：`company_code` > `company_name`（清单名/别名/缓存展示名/模糊）> 按运单号反查缓存。三者都不给且缓存无记录 → 400，提示补 `company_code`。

### 3.2 返回字段

| 英文键 | 中文 | 类型 | 说明 |
| --- | --- | --- | --- |
| `company_code` | 承运商编码 | string | 如 `com_1008` |
| `company_name` | 承运商名称 | string | 应答名（可能与清单名不同） |
| `bill_no` | 运单号 | string | — |
| `status` | 当前状态 | string | 如「自提签收」「中转中」 |
| `start_station` | 始发站 | string | — |
| `end_station` | 目的站 | string | — |
| `goods_name` | 货物名称 | string | — |
| `package_num` | 件数 | int | — |
| `sender` | 发货人 | string | 姓名不脱敏（访客可见） |
| `sender_phone` | 发货人电话 | string | **恒脱敏** `151****1202`，有 Key 也不还原 |
| `receiver` | 收货人 | string | — |
| `receiver_phone` | 收货人电话 | string | **恒脱敏** |
| `from_cache` | 是否缓存 | bool | true=命中本地缓存 |
| `query_time` | 查询时间 | string | `YYYY-MM-DD HH:MM:SS` |
| `trace_count` | 轨迹条数 | int | 与 `traces` 长度一致 |
| `traces` | 轨迹 | array | **时间倒序，最新在最前** |
| `traces[].time` | 节点时间 | string | — |
| `traces[].context` | 节点描述 | string | 如「已签收,签收人【老板】」 |
| `traces[].location` | 地点 | string | 可为空 |
| `traces[].status` | 节点状态 | string | 可为空 |
| `traces[].operator` | 操作人 | string | 可为空 |
| `traces[].branch` | 网点 | string | 可为空 |
| `traces[].branch_phone` | 网点电话 | string | **打码**；无网点时 `***` |
| `transfer` | 中转信息 | object | 仅有分流时出现 |
| `transfer_tracking` | 中转单号 | string | 仅有分流时出现 |

## 4. 公司列表 `companyList`

免鉴权参考数据，先取 `code` 再查运单。

| 英文键 | 中文 | 类型 | 说明 |
| --- | --- | --- | --- |
| `list[].code` | 承运商编码 | string | 传给 `waybill.company_code` |
| `list[].name` | 清单名 | string | 也可传给 `waybill.company_name` |
| `list[].alias` | 别名 | string | 可为空 |
| `list[].type` | 对接方式 | string | `api`/`html`/`kuaidi100`/`tms568`/`keppon`/`lanqiao` 等 |
| `list[].company_id` | 站点公司 id | int | 0=系统直连 |
| `usage` | 用法说明 | string | 固定提示语 |

## 5. 货源发布 `lead`

### 5.1 请求字段

| 英文键 | 中文 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- | --- |
| `customer_phone` | 货主手机 | string | 是 | `^1[3-9]\d{9}$` |
| `start_city` | 出发地 | string | 是 | 全国地级市 |
| `end_city` | 目的地 | string | 是 | 全国地级市 |
| `goods_type` | 货物类型 | string | 否 | 缺省普货 |
| `weight` | 重量 | number | 二选一 | kg，与 `volume` 至少填一项 |
| `volume` | 体积 | number | 二选一 | m³ |
| `piece` | 件数 | int | 是 | >0 |
| `need_pickup` | 需上门提货 | bool | 否 | true 时必须给 `sender_address` + 合法 `pickup_time` |
| `sender_address` | 发货地址 | string | 条件 | 提货时必填，≥5 字 |
| `pickup_time` | 预约提货时间 | string | 条件 | `YYYY-MM-DD HH:MM`，不得早于当前 |
| `need_delivery` | 需送货上门 | bool | 否 | true 时必须给 `receiver_address` |
| `receiver_address` | 收货地址 | string | 条件 | 送货时必填，≥5 字 |
| `receiver_phone` | 收货人电话 | string | 否 | 给了就校验格式 |
| `remark` | 备注 | string | 否 | — |

### 5.2 返回字段

| 英文键 | 中文 | 类型 | 说明 |
| --- | --- | --- | --- |
| `dup` | 是否重复 | bool | true=同号同线路 10 分钟内已提交，`msg` 为「已收到，请耐心等待」 |
| `pool_id` | 线索 id | int | `source_pool.id` |
| `pushed_companies` | 已推送家数 | int | 逐家写入销售会话 |
| `matched_carriers` | 命中承运商家数 | int | 与 `pushed_companies` 同值，供前端直接用 |
| `handover` | 交接方式 | string | `pushed`=已实时推送 N 家 / `manual`=该线路无在营专线，转人工对接 |

## 6. 计费字段（付费开发者 Key 调用时出现在 `quota`）

| 英文键 | 中文 | 类型 | 说明 |
| --- | --- | --- | --- |
| `scope` | 计费维度 | string | 恒 `billing`（区别于 `ip`/`key` 免费配额） |
| `dev_id` | 开发者账户 id | int | — |
| `billing_bucket` | 扣费档 | string | `trial` 试用 / `yearly` 包年 / `monthly` 包月当期限额 / `monthly_over` 包月超额 / `pack` 次数包·充值额度包 / `balance` 单次余额 / `exhausted` 全部用尽 |
| `charged_milli` | 本次扣费 | int | **单位厘**（800=0.8 元，28=0.028 元，0=不扣费） |
| `balance_milli` | 扣后余额 | int | 厘 |
| `balance_yuan` | 扣后余额 | number | 元，3 位小数 |
| `trial_left` | 试用剩余 | int | 次 |
| `plan_type` | 套餐类型 | string | `none`/`monthly`/`yearly` |
| `plan_used` | 本周期已用 | int | 次（按付费周期累计，不在自然月 1 号清零） |
| `plan_limit` | 本周期上限 | int | 10000 |
| `plan_expire_at` | 套餐到期 | string/null | 到期后回落 `pack`/`balance`，都没有则 402 |
| `reset_at` | 额度重置时间 | string | 有套餐时=**套餐到期时间**（续期即清零）；无套餐时=下月 1 日 00:00:00 |

## 7. 错误码对照

| code | HTTP | 典型 msg | 处理建议 |
| --- | --- | --- | --- |
| 400 | 400 | 请填写出发地与目的地 / 城市名称无法识别 / 请填写件数 | 修参数，不重试 |
| 401 | 401 | 请先扫码登录 / 登录态已失效 | 重新扫码 |
| 402 | 402 | 调用额度已用尽：试用/套餐/余额均不可用 | 充值或联系客服，`data.billing` 带档位详情 |
| 403 | 403 | Key 无该接口权限 / 请先绑定手机号 | 换 Key 或补权限 |
| 404 | 404 | 未查到该运单 / 该城市对暂无运价数据 | 核对单号/换 `company_code` |
| 429 | 429 | 查询太频繁 / 今日额度已用完 | 退避重试，按响应头算时间 |
| 500/502 | 同码 | 查询服务异常 / 公司列表暂时不可用 | 可重试 1 次，仍失败联系客服 |
