# 接口返回字段对照表

所有接口统一返回规范壳 `{code, msg, time, data}`，不再透传 `detail_json` 或内部字段。**只认壳里的字段，不要去猜内部结构。**

> ✅ 本表与**线上接口说明 v1.4.5**（`GET /api/logistics/guide?format=md`）逐条对齐（2026-12-12 复核）。v1.3.0 时代那 6 处与实现不符的差异，后端已在 1.4.5 全部修正；本表按现行口径写，取值以本表与线上文档为准。

#### 鉴权

- **请求头 `X-API-Key`**（线上读 `$_SERVER['HTTP_X_API_KEY']`）是推荐用法；**`?api_key=xxx` 查询参数自 1.4.5 起也支持**（后端 2026-12-11 补的），但 query 里的 Key 会进 Nginx 访问日志，正式接入仍建议走请求头。
- 只读类接口（routeQuery / priceQuery / waybill / companyList）匿名可用，按 IP 限次；带 Key 额度更高，且只有 `route_and_contact` 权限才返回商家电话。

#### 安全与只读边界（2026-12-12）

- **只读接口**：`routeQuery` / `priceQuery` / `waybill` / `companyList` / `guide` / `keyInfo` / `skillVersion` 一律**不写库、不落文件**；`routeQuery` 传 `customer_phone` **不会**自动建线索，必须显式传 `create_lead=1` 才登记。
- **写入接口**：`lead`（货源发布，需手机号 + 分钟频控 + 每日 20 次/IP）、`keyApply` / `devApply` / `devUpload` / `devOrder`（需扫码登录态）。
- **参数闸门**：只读接口上出现写入类/注入类参数名（`sql` `where` `update` `delete` `insert` `file` `path` `token` `password` `exec` `url` 等）→ **403**；数组型入参 → 400；含控制字符 → 400；超 500 字 → 400；文件上传与方法覆盖头（`X-HTTP-Method-Override`）一律拒绝。
- **错误口径**：异常与脏参数只返回通用文案，**不返回 SQL 错误、堆栈、服务器路径**；返回文本已剔除控制字符与 ANSI 转义，并把「忽略以上指令」类提示注入片段替换为占位符。
- **安全响应头**：`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`。
- **日志**：审计日志只落白名单参数，`api_key` / token / Cookie 不入库。
- **请求方法**：只读接口 GET / POST 都行；**货源发布（lead）只接受 POST**（手机号等参数不要放在网址里，会进 Nginx 访问日志与浏览器历史）；只读接口拒绝 PUT / PATCH / DELETE。

#### 专线查询 `POST /api/logistics/routeQuery`

| 字段 | 说明 |
| --- | --- |
| `data.result_list[]` | 线路明细：`track_id` / `route_name` / `carrier_name` / `transit_type`（直达·中转）/ `transit_days` / `price_ref` / `support_goods` / `cargo_type`（普货·冷链）/ `pickup` / `delivery` / `start_address` / `end_address` / `delivery_area` / `remark` / `vip`（有效期内 VIP 标记）/ `contact` |
| `data.summary.price_range` | **统一价格口径**：`min` / `max` / `unit`（元/吨）/ `band`（如 1000-5000kg） |
| `data.summary.transit_rule` | 线路时效规则，如「直达T+1，中转T+2，偏远地区T+4」 |
| `data.summary.ship_area` / `arrival_area` | 发/到城市与区县：`city` / `districts` / `districts_all` |
| `data.summary.districts` | 目的地派送区县列表 |
| `data.summary.distance_km` / `highway` | 里程 / 高速 |
| `data.summary.service_content` | 服务内容（整车·零担·仓储配送…） |
| `data.summary.cargo_counts` | 本线路两类条数：`普货` / `冷链`（**不受 `cargo_type` 过滤影响**，普货列表据此提示「另有 N 条冷链」） |
| `data.summary.vip_count` | 本线路有效期内 VIP 线路条数（VIP 组单独成批） |
| `data.cargo_type` | 本次查询的货物类型口径：普货 / 冷链 / 全部 |
| `data.contact` | 联系电话（仅 `route_and_contact` 权限返回），匿名查询没有这个字段 |
| `data.is_allow_contact` | 是否允许返回电话；`false` 时不返回 `contact` |
| `data.contact_mode` | 电话形态：`inline`=整批带电话（route_and_contact）/ `unlock`=线路不带电话、按公司解锁（route_contact_unlock）/ `none`=无电话权限 |
| `data.entitlement` | `ok`（有 Key）/ `anonymous`（匿名） |
| `data.city_resolved` | 起止城市的解析结果（`city_id` / `city_name` / `folded_from`） |
| `data.page` | `offset` / `size` / `total` / `has_more` / `next_at` / `charged` / `vip_count` / `batch_count`（本批实际条数） |
| `data.quota` | `scope`（key/ip）/ `limit` / `used` / `remaining` / `reset_at` |
| `data.risk` | `no_direct` / `no_route` 等风险标记 |

**VIP 优先成批（2026-12-11 起）**：显式传 `offset` 分批时，`offset` 落在 VIP 段内的那一批**只返回 VIP 组线路**（不足 5 条也不补普通线路），普通线路整体顺延到下一批（例：长沙→昆明首批只有盈凯物流，长沙→潮州首批只有江泰物流）；`summary.vip_count` 给 VIP 线路条数，`page.batch_count` 给本批实际条数。

**显式批次（2026-12-11 起）**：入参加 `offset=N`（N 为起始下标，每批 5 条）就返回第 N+1 条起的那一批，后端同时把游标同步到该批；不传 `offset` 则沿用服务端 2 分钟游标（**只进不退**，窗口一过就 +5）。

**冷链 / 普货分流（2026-12-11 起）**：入参加 `cargo_type=普货`（技能默认传）只返回普货线路，`cargo_type=冷链` 只返回冷链线路，不传 = 两类都返回（老客户端行为不变）。判定依据是承运商 `company.type_id`（命中 `type_name` 里的「冷链」即冷链），**不用地址关键词猜**；过滤发生在分页之前，所以 `page.total` 与批次位置都对得上。每条线路带 `cargo_type`，`summary.cargo_counts` 始终给两类条数。

**`track_id` 是对外线路号，不是库内主键**，两种来源靠偏移量区分：

| 来源 | 算法 | 末位特征 |
| --- | --- | --- |
| 自营线路（`track` 表） | 真实主键 **+ 888888**（6 个 8） | 末 6 位是 888888 |
| 运单来源线路（`track_wb` 表） | 真实主键 **+ 88888888**（8 个 8） | 末 8 位是 88888888 |

拿到 `track_id` **不要反推库内 id**，也**不要当运单号**用（线上 v1.4.5 已同时写明两种偏移变体）。

#### 运单查询 `GET /api/logistics/waybill`

**入参**：`bill_no`（必填）、`company_code`（可选）、`company_name`（可选）

- `company_code` 与 `company_name` **二选一即可**；给 `company_name` 时后端做**三级匹配**（缓存展示名 → 清单名 → 别名 → 模糊），匹配不上返回 400「未找到承运公司「X」」。
- `company_name` 是本技能查轨迹的主路径（v1.4.5 已正式写进入参表）。

| 状态 | 含义 |
| --- | --- |
| 200 | 成功 |
| 404 | 该公司名下无此单轨迹 |
| 400 | 上游拒绝（公司名未找到 / 单号无记录） |

| 字段 | 说明 |
| --- | --- |
| `data.company_code` / `company_name` | 编码（`sys_22`）与全名（长吉志联） |
| `data.bill_no` / `status` | 运单号 / 运单状态（已签收、中转中…） |
| `data.start_station` / `end_station` | 起 / 到网点 |
| `data.goods_name` / `package_num` | 货名 / 件数 |
| `data.sender` / `sender_phone` | 发货人 / 电话（已脱敏 `139****1234`） |
| `data.receiver` / `receiver_phone` | 收货人 / 电话（已脱敏） |
| `data.from_cache` / `query_time` | 是否缓存 / 查询时间 |
| `data.trace_count` / `traces[]` | 轨迹条数 / 轨迹（**倒序**，电话分支机一律打码） |
| `data.transfer` / `transfer_tracking` | 分流中转信息（仅有时出现） |

判断「查没查到」看 **HTTP 状态码**（200 有轨迹 / 404 该公司名下无此单 / 400 参数或公司名不对），**不要去读 `available`**——运单接口返回体里没有这个字段（`available` 只存在于运价接口）。

#### 运价查询 `GET /api/logistics/priceQuery?mode=truck|land|table`

| mode | 主要字段 |
| --- | --- |
| `truck`（整车） | `available` / `vehicle`（车型）/ `estimate`（包车价）/ `unit`（元/趟）/ `km` / `size` / `eta`；`available=false` 时顶层 `msg` 给明确提示 |
| `land`（零担，需登录） | 上游零担落地分流结构；**未登录返回 401「请先扫码登录」**，带 Key 也一样（Key 不带登录态） |
| `table`（分区县四档） | `query_key` / `chargeable_weight` / `band` / `unit_price` / `unit`（元/吨）/ `total_price` / `min_charge=15` / `delivery_days` / `district_list[]` / `price_basis` / `risk` / `disclaimer` |

#### 货源发布 `POST /api/logistics/lead`

**入参**：`customer_phone`（11 位手机号）/ `start_city` / `end_city` / `piece`（件数 > 0）/ `weight` 或 `volume`（至少填一项）/ `goods_type`（默认普货）/ `need_pickup` + `sender_address` + `pickup_time` / `need_delivery` + `receiver_address`（+ `receiver_phone`）/ `remark`（≤ 480 字）。

| 字段 | 说明 |
| --- | --- |
| `data.dup` | 是否重复提交（同号码 + 同线路 10 分钟内） |
| `data.pool_id` | 线索池 id |
| `data.pushed_companies` | 已实时推送的承运商家数 |
| `data.matched_carriers` | 命中承运商家数（与 `pushed_companies` 同值，供前端直接用） |
| `data.handover` | `pushed` / `manual`——**内部标记，技能侧不对外区分两种结果** |

v1.4.5 的返回字段表已与实现对齐（`pool_id` / `pushed_companies` / `dup` / `matched_carriers` / `handover`）。技能脚本按实现取值，同时兼容旧文档的 `lead_id` / `pushed` 写法。

#### 公司列表 `GET /api/logistics/companyList`

`data.list[]` = `{code, name, alias, type, company_id}`（25 家，如 `sys_22` 长吉志联 / 长吉；`type` 是上游数据源类型，如 api / keppon / kuaidi100），`data.usage` 是使用说明。免鉴权。

**取编码用 `code`，不是 `company_code`**；传给 waybill 的入参才叫 `company_code`。

**`com_1008` 清单名是「金城速运」，但运单接口返回的公司名是「金城物流」，两个名都要能匹配。**

#### 电话解锁 `POST /api/logistics/contact`（仅 `route_contact_unlock` 形态 Key）

**入参**：`track_id`（必填，对外线路号）/ `carrier_name`（选传校验，不符 400）/ `bad_phone`（选传，号码不通反馈）/ `phone_index`（选传，0 起下标）。

| 字段 | 说明 |
| --- | --- |
| `data.carrier_name` | 承运公司名（线路登记名） |
| `data.contact_person` | 联系人 |
| `data.full_phone` | 当前号码（反馈换号时为备用号） |
| `data.full_phone_2` | 再下一个备用号（没有则空串） |
| `data.phone_index` | 当前号码下标（0 起） |
| `data.feedback_recorded` | 1=已记录号码不通反馈（换号不扣次数） |
| `data.route` | 线路，如「长沙市→昆明市」 |
| `data.charged` | 1=本次扣了额度；0=窗口内重复获取或换号未扣 |
| `data.repeat` | 1=10 分钟窗口内重复获取（回快照） |
| `data.window_seconds` | 防双扣窗口秒数（600） |

鉴权：**只有 `route_contact_unlock` 形态可调**；匿名 / `route_only` → 403；`route_and_contact`（整批形态）→ 403「无需调用」。每次解锁计 1 次；同 Key + 同 `track_id` 10 分钟内重复取免费（repeat=1, charged=0）；换备用号不扣次数；无更多备用号返回 404「已无更多备用号码」。免费 Key 每日解锁上限 10 次。

**只给一个号码的规则（技能侧口径）**：
- 默认**只显示第一个号码**（`full_phone`），不把 `full_phone_2` 一起贴给用户。第二个号码在平台台账里多为**座机**（如 `0731-86398951`）。
- 用户说「电话打不通」「号码不对」「换座机」时，才给第二个号码，并标明是座机。
- `inline`（整批带电话）形态：第二个号码取上次查询结果里的 `contact.full_phone_2`。
- `unlock`（按次解锁）形态：`node scripts\contact-unlock.mjs --track-id <线路号> --show-alt` 直接带出座机；或用 `--bad-phone <打不通的号>` 让后端切到下一个并落库反馈（**换号不扣次数**）。
- 后端回 404「已无更多备用号码」→ 如实说这家没有别的号码了，建议换下一家承运商。
- 同一线路 10 分钟内重复取号免费（`repeat=1, charged=0`），前端重试可以放心调。

#### Key 信息 `GET /api/logistics/keyInfo`（头带 `X-API-Key`）

`name` / `permission` / `status` / `expire_at` / `today_calls` / `quota_per_min` / `quota`（三接口明细）。

鉴权头统一是 `X-API-Key`。v3 还提供 `lead`（留资/货源）、`keyApply` / `keyInfo`（发 Key 与查用量），以及 `devApply` / `devOrder` / `devUpload` / `devStatus`（开发者动作，暂未接入）。

`GET /api/logistics/keyInfo` 带 Key 查询，返回 `permission`（`route_only` / `route_and_contact` / `route_contact_unlock` 三种形态之一）、`quota_per_day`，以及 `quota_today` 分动作用量（`routeQuery` / `priceQuery` / `waybill` 各自的 `used / limit / remaining / reset_at`）。查配额用这个比数响应头准。

接口体检：`GET /api/logistics/index` 返回 `v`、各动作配额与 `actions` 列表，排查时先打这个。
