# 03 数据库结构与字段映射（核心）

证据：`backend/src/lib/db.ts:4-264` 的 TypeScript 文档模型、`ensureIndexes()` 和真实读写代码。原生 Driver 无数据库级 Schema 校验声明；`UserDoc` 的必填仅是 TypeScript 静态约束，历史 Mongo 文档可能不符合。没有读取生产数据、系统集合或实际索引清单。下表“必填”指 TS 类型或写入行为，不能等同服务器约束。

## 当前相关集合

所有集合 `_id` 为 Mongo ObjectId（声明为可选，插入时 Driver 自动生成），引用没有 Mongo 外键约束。字段名与索引在 `db.ts`。

| 集合 / 定义 | 字段（类型；缺省/可选） | 索引 | 读写与依赖 |
|---|---|---|---|
| `users` / `UserDoc:6-20` | `username:string`、`password_hash:string`、`sub_token:string|null`、`status:inactive|active|grace|expired|disabled`、`expire_at:Date|null`、`disable_after:Date|null`、`created_at/updated_at:Date`、`last_login_at:Date|null`；`contact/note?:string|null`、`node_group_id?:ObjectId`。注册默认 inactive/null；管理员创建可有期限/token。 | `username` 唯一、`sub_token` 字符串部分唯一、`node_group_id` 普通；`_id` 自带唯一。 | `routes/auth.ts` 注册/登录/改密/查 Session；`routes/stage2.ts` 管理/续费/兑换；`routes/stage4.ts` 订阅；`services/user-lifecycle.ts` 状态。 |
| `admins` / `AdminDoc:22-30` | `username/password_hash:string`、`status:active|disabled`、时间字段。 | `username` 唯一。 | `services/admin-seed.ts` 启动 upsert；`routes/auth.ts` 登录/改密；`requireAdmin` 依赖 Session userType。 |
| `auth_logs` / `AuthLogDoc:32-42` | `user_id:ObjectId|null`、`username/ip/user_agent/action/message:string`、`success:boolean`、`created_at:Date`。 | `created_at`、`username+created_at`。 | `services/auth-log.ts` 写；`routes/auth.ts`、`routes/stage7.ts` 查。ID 转换在 `auth-log.ts`。 |
| `activation_codes` / `ActivationCodeDoc:44-66` | `code:string`、`node_group_id?:ObjectId`、`mode?:add_days|fixed_expire_date`、`duration_days/grace_days:number`、`fixed_expire_date?:string|null`、`status:unused|used|revoked`、`used_by_user_id:ObjectId|null`、`used_by_username:string|null`、`used_at/old_expire_at/new_expire_at/revoked_at:Date|null`、`revoke_reason?/note?`、时间。 | `code` 唯一；组+状态、状态+创建时间、状态+模式+固定到期日。 | `routes/stage2.ts` 批量生成/兑换/管理；`services/activation-code-expiry.ts` 到期。历史记录直接指业务用户 ObjectId。 |
| `renewal_logs` / `RenewalLogDoc:68-86` | `user_id/operator_user_id:ObjectId`、`activation_code_id:ObjectId|null`、用户名/码/模式/期限/旧新时间/操作来源/时间。 | `user_id+created_at`、`created_at`。 | `routes/stage2.ts` 兑换及管理续费；不得随认证 ID 重写。 |
| `sub_access_logs` / `SubAccessLogDoc:133-145` | `user_id:ObjectId|null`、`username:string|null`、`token/target/ip/message:string`、`status_code:number`、`success:boolean`、`response_time_ms?:number|null`、时间。 | `token+created_at`、`user_id+created_at`、`created_at`。 | `routes/stage4.ts` 写、`routes/stage7.ts` 管理查看；日志 token 写入前脱敏。 |
| `node_groups` / `NodeGroupDoc:122-131` | `name:string`、`is_default:boolean`、`nodes:{entry_id:ObjectId,uri:string}[]`、`pool_version:string|null`、`revision:number`、时间。 | `name` 唯一、默认组部分唯一。 | `users.node_group_id` 与 `activation_codes.node_group_id` 指向此集合；`routes/node-groups.ts`、`services/node-groups.ts`。 |
| `system_state` / `SystemStateDoc:160-166` | `key:string`、`sub_version?:string|number`、`payload?:object`、`updated_at:Date`。`runtime_settings`、轮换计划、订阅版本均存在这里。 | `key` 唯一。 | `lib/runtime-settings.ts`、`services/subscription-version.ts`、`services/user-lifecycle.ts`；不得因身份迁移修改业务设置。 |
| `rotation_logs` / `RotationLogDoc:147-158` | `operator_user_id:ObjectId`、`operator_username:string`、版本、原因、人数、结果、时间。 | `created_at`。 | `routes/stage6.ts`、`services/upstream-batch-runner.ts`；管理员 ID 仍是 `admins._id`。 |
| `upstreams`, `node_pool_entries` / `db.ts:89-120` | 上游连接和节点池，不存用户认证数据；节点池 `upstream_id:ObjectId`。 | 见 `db.ts:252-256`。 | 订阅聚合/分组发布；认证改造不应改变其 schema。 |

当前没有独立 `user_subscriptions`、认证 `account/session/verification` 集合，也没有用户表 `email/emailVerified/name/image/role/google_id`。订阅权益直接在 `users` 中。`contact` 是自由文本，不能作为经验证邮箱。

### 关键字段逐项读写位置

| 字段 | 主要写入点 | 主要读取点及影响 |
|---|---|---|
| `users._id` | 注册 `routes/auth.ts:127`、后台创建 `routes/stage2.ts:574` 由 Mongo 生成 | 登录 Session `routes/auth.ts:239`；兑换 `stage2.ts:908`；管理员用户操作 `stage2.ts:465-690`；所有用户引用都要求 ObjectId。 |
| `users.username` | 注册/后台创建 `auth.ts:127`、`stage2.ts:574`；后台编辑目前不改 | 登录 `auth.ts:217`；订阅文件名 `stage4.ts:321`；管理列表/日志；修改用户名需全面评估。 |
| `users.password_hash` | 注册 `auth.ts:125-129`；用户改密 `auth.ts:320-323`；后台创建/编辑 `stage2.ts:572,644` | 登录及旧密码校验 `auth.ts:217-219,306`。 |
| `users.contact/note` | 后台创建/编辑 `stage2.ts:574,620-627` | 管理员列表 `stage2.ts:431-439`；非邮箱认证字段。 |
| `users.sub_token` | 续费/兑换 `stage2.ts:513,961`；生命周期 `services/user-lifecycle.ts:67-85`；主动重置 `auth.ts:413-421`/`stage2.ts:676-683` | `/sub/:token` `stage4.ts:290`、控制台 `auth.ts:63`；不能随 Session 变更。 |
| `users.node_group_id` | 注册/后台创建 `auth.ts:131`、`stage2.ts:580`；编辑/兑换 `stage2.ts:616,962`；旧数据补齐 `services/node-groups.ts:41` | 订阅 `stage4.ts:306-308`；节点组删除保护 `routes/node-groups.ts:141`。 |
| `users.status/expire_at/disable_after` | 注册/后台创建、编辑、续费、兑换 `auth.ts:132-134`、`stage2.ts:472-518,574-584,646,954-963`；生命周期 `services/user-lifecycle.ts:79-85` | 登录禁用检查 `auth.ts:219`，订阅状态 `stage4.ts:354-420`，控制台 `auth.ts:60-62`。认证方式新增不可授权益。 |
| `users.created_at/updated_at/last_login_at` | 注册/后台创建、登录、编辑与生命周期 `auth.ts:135-137,234-236`、`stage2.ts`、`services/user-lifecycle.ts:85` | 管理列表排序 `stage2.ts:450`、管理员视图。 |
| `admins._id/username/password_hash/status` | `services/admin-seed.ts:6-26`，`auth.ts:197-199,284-286` | `auth.ts:165-214` 登录；`middleware/require-role.ts` 当前只依赖 Session 的 userType。 |
| `activation_codes.used_by_user_id/used_by_username/used_at/old_expire_at/new_expire_at/status` | `stage2.ts:926-984` 兑换、管理/到期任务 | `stage2.ts`/`stage7.ts` 查询历史；用户 ID 不可改。 |
| `renewal_logs.user_id/operator_user_id/activation_code_id` | `stage2.ts:519-535,987-1010` | 管理查询 `stage2.ts:692`；跨用户/管理员的 ObjectId 引用。 |
| `auth_logs.user_id`、`sub_access_logs.user_id` | `services/auth-log.ts:15-16`、`routes/stage4.ts:202-205` | 管理日志 `routes/auth.ts:461`、`routes/stage7.ts:240,313`；用于审计。 |

## Better Auth v1.7.31 模型及兼容性

[核心模型](https://better-auth.com/docs/concepts/database)：`user(id:string,name:string,email:string unique,emailVerified:boolean,image?,createdAt,updatedAt)`；`account(id,userId,providerId,accountId,password?,OAuth tokens?,timestamps)`；`session(id,token unique,userId,expiresAt,ipAddress?,userAgent?,timestamps)`；`verification(id,identifier,value,expiresAt,timestamps)`。凭证 hash 在 `account.password`，Google 唯一身份为 `(providerId='google', accountId=Google sub)`；Session token 与订阅 token 毫无关联。Username 插件为 `user.username`（规范化、唯一）及可选 `displayUsername`；Admin 插件为 `user.role/banned/banReason/banExpires`、`session.impersonatedBy`。索引以配置及插件实际 schema 为准；[Mongo adapter](https://better-auth.com/docs/adapters/mongo) 会自动建字段索引，但已存在重复值时失败且继续服务，必须在切流前验证已建成功。Mongo 无自动级联删除。

## 逐字段匹配（方案 A：直接映射 `users`）

| 现有集合 | 现有字段 | 数据类型 | BA 集合 | 对应字段 | 兼容 | 转换方式 | 业务影响 | 风险 |
|---|---|---|---|---|---|---|---|---|
| users | `_id` | ObjectId | user | `id`/Mongo `_id` | 条件性 | adapter 对 24 位字符串/ObjectId 的转换，隔离测试旧行 | 不能改变引用 | 高 |
| users | `username` | string、区分大小写唯一 | user+Username | `username` | 条件性 | 统一规范化及冲突检查；可保留展示大小写 | 登录查找语义变化 | 高 |
| users | 无昵称；`contact` 不等同昵称 | —/string? | user | `name` | 否 | 显式增加，用户自填或用用户名作为展示名（非邮箱） | 新写入字段 | 中 |
| users | 无邮箱；`contact` 可任意值 | —/string? | user | `email` | 否 | 仅用户证明邮箱所有权后写入；不生成假邮箱 | 旧用户无法直接成为完整 BA user | 极高 |
| users | 无 | — | user | `emailVerified` | 否 | 仅验证成功设 true；历史联系信息不能升格 | 防账号接管 | 高 |
| users | `password_hash` | bcrypt hash string | account | `password` | 条件性 | 复制 hash 到 credential account 并自定义 bcrypt verify/hash；或保留旧登录 | 与管理员重置密码双写冲突 | 高 |
| users | 无 | — | user | `image` | 可新增 | 可选、服务端控制 URL | UI 头像 | 低 |
| users | `status` | 五态字符串 | user/Admin | `banned` | 不等价 | disabled→禁止登录、撤销会话；其余状态仍业务判权 | 不得把 inactive/expired 当 banned 或反向授订阅 | 高 |
| users | `created_at/updated_at` | Date | user | `createdAt/updatedAt` | 可映射 | `fields` 映射；核验旧数据类型 | 管理排序 | 中 |
| users | `last_login_at` | Date|null | user 自定义 | 无内置等价 | 自定义 | 在认证成功后写业务表 | 管理列表 | 中 |
| users | `sub_token` | string|null | 无 | 无 | 必须隔离 | 永留 `users`，不暴露到认证模型 | 订阅链接稳定 | 极高 |
| users | `expire_at/disable_after` | Date|null | 无 | 无 | 必须隔离 | 永留业务表 | 期限/空订阅 | 极高 |
| users | `node_group_id` | ObjectId? | 无 | 无 | 必须隔离 | 永留业务表 | 节点组权限 | 高 |
| users | `contact/note` | string|null? | 无 | 无 | 业务字段 | 仍由原业务表管理 | 管理员读写 | 中 |
| admins | `_id/username/password_hash/status` | ObjectId/string | Admin 插件 user | `id/username/password/role/banned` | 不兼容直接合并 | 保留独立管理员认证；若未来合并单独方案 | 防管理员权限丢失/升级 | 极高 |
| activation_codes | `used_by_user_id` | ObjectId|null | 无 | 无 | 必须保持 | 仍指 `users._id` | 历史兑换 | 极高 |
| renewal_logs | `user_id/operator_user_id` | ObjectId | 无 | 无 | 必须保持 | 仍指业务用户/管理员 ObjectId | 审计 | 高 |
| auth_logs/sub_access_logs | `user_id` | ObjectId|null | 无 | 无 | 必须保持 | 仍指业务用户/管理员 ObjectId | 审计、查询 | 中 |

映射能力：BA `modelName/fields/additionalFields` 能处理字段名和简单扩展，不能消除核心 `email` 语义或自动把 `users.password_hash` 移到 `account.password`。[文档](https://better-auth.com/docs/concepts/database) 的 ID 逻辑为 string；[Mongo adapter v1.7.31 源码](https://github.com/better-auth/better-auth/blob/v1.7.31/packages/mongo-adapter/src/mongodb-adapter.ts) 确有 ObjectId 转换，但现有集合混合字段、索引和双写场景仍须隔离 PoC。`getDb()` 可与 adapter 共存，但现有 `MongoClient` 未导出；事务能力由实际 Mongo 拓扑决定。

## ID 与历史用户结论

**业务 ID 永远保留 `users._id:ObjectId`。** 方案 A 若使用同一集合，理论上可沿用旧 `_id`，但无邮箱旧行无法满足 BA 全流程，不能直接批量启用。方案 B 的独立 `auth_user._id` 可由 BA 自行生成，`auth_identity_link(auth_user_id:string unique, business_user_id:ObjectId unique)` 建一对一；业务路由在认证成功后只接受服务端查出的 `business_user_id`，不得接受前端 ID。新用户创建要先确定唯一身份，再创建业务用户并写 link；单机 Mongo 无多文档事务时需带幂等键的补偿/隔离状态。

历史分类：只有用户名密码/无邮箱/空邮箱者继续旧登录，登录后独立绑定邮箱或 Google；不强制注册新号，不使用假邮箱。已有 `contact` 即使像邮箱也仍未验证。重复邮箱、大小写冲突、异常数据、禁用/过期用户的实际数量待只读抽样。过期但历史授权用户仍保留业务 ID 与记录，认证成功不授订阅。管理员继续 `admins` 身份。Google 同邮箱只有在已登录并通过二次认证且 Google `sub` 未绑定他人时可显式绑定；未登录同邮箱不得自动合并。解绑前确认仍有另一种可用登录方法。新增 `email` 与 `(providerId,accountId)`、双向 link 唯一约束必须先在隔离数据验证。

**新 Google 用户的密码规则已确认**：当前 `UserDoc.password_hash:string`，`routes/auth.ts:217-219` 直接调用 bcrypt.compare；因此新 Google 用户在开户时设置真实密码，作为故障/回滚后的登录方式。不能写固定/可猜测的占位密码。若将来允许纯 Google-only 注册，才需重新设计可空密码字段和旧登录兼容逻辑。

## 密码兼容

当前 `bcryptjs.hash(password,12)`、`bcrypt.compare`（`routes/auth.ts:125,181,217,320`；`routes/stage2.ts:572,644`）。[BA 支持自定义 hash/verify](https://better-auth.com/docs/reference/security)，默认 scrypt。可在隔离环境用自定义 bcrypt verify 对复制到 credential account 的旧哈希验证，不需明文或全员重设；新 hash 可继续 bcrypt cost≥12，或设计带版本标识的逐次登录升级。**仅复制 hash 不会自动同步管理员改密和旧流程改密**；并行阶段必须指定单一密码写入主源、双写/事件出站与冲突处理。不可仅靠 BA 密码配置读取业务表 `password_hash`，需验证插件/adapter路径。最后仍须保留无邮箱用户的旧用户名密码通道。

## 迁移前只读检查清单

在生产有只读授权后统计：集合 `listCollections`、`listIndexes`、`buildInfo/hello` 拓扑；用户字段 BSON 类型与缺失/空值、`contact` 邮箱形态与大小写归一化重复、用户名归一化重复、bcrypt 版本/cost 分布、`_id` 类型、孤立 `used_by_user_id`/`renewal_logs.user_id`/`node_group_id`、禁用/到期数量。只输出计数和脱敏样本；不打印密码 hash、token、邮箱明文。隔离副本再测 A/B 的创建、索引、删除、并发和 ObjectId 往返。
