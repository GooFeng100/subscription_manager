# 07 数据迁移、灰度与回滚设计

本阶段不执行迁移。推荐方案 C 无需批量重建用户或密码；“迁移”主要是新增身份绑定与持久 Session、逐步启用新登录方式。现有业务用户 `_id`、`sub_token`、期限/节点组、兑换码与日志保持原值。若未来转方案 B，再按本文 B 专项门槛实施。

## 前置与备份

1. 取得项目负责人批准、维护窗口和数据库**只读**审计授权；记录代码 commit、镜像 digest、数据库版本/副本集状态、现有集合及索引、用户总数/状态、兑换码/续费关联计数。生产读取仅输出聚合数和脱敏异常；不得输出邮箱、hash、token。
2. 备份完整 MongoDB、Redis（若保存登录 Session/OTP）、外层部署配置和密钥版本；用隔离环境恢复并证明可读取 `users/admins/activation_codes/renewal_logs/system_state`，记录校验和与恢复耗时。备份/恢复命令由 NAS 运维在指定目录执行，本报告不运行。
3. 检查用户名规范化冲突、`contact` 非邮箱及重复、空/缺失字段、非法 `_id`、孤立关联、`password_hash` 算法/cost、既有 token 重复、实际索引。发现冲突先分类修复方案，不能在迁移脚本里猜测合并。

## 方案 C 结构和写入顺序

预期新增 `user_identities`（`_id`、`user_id:ObjectId`、`provider:'email'|'google'`、`provider_subject` 归一化邮箱或 Google sub、`verified_at`、时间、状态）及会话存储；索引为 `(provider,provider_subject)` 唯一、`user_id+provider` 按产品规则设置唯一/普通。邮箱变更需待验证目标记录与当前主邮箱原子切换，避免同一邮箱被并发抢占；单机 Mongo 用唯一约束、pending+幂等请求 ID/补偿，不声称跨集合原子。旧用户名密码直接登录 `users`，不复制 hash。新邮箱/Google 注册先占位身份，再创建 `users`（初始 inactive、默认节点组、空订阅 token），关联成功才允许登录；失败重试先按幂等键查询，孤儿 pending 由定时审计处理。按后续产品决定，新 Google 用户的用户名自动生成、密码为空，只有 Google 登录；邮箱验证码绑定后可设置密码。**不能**仅凭同邮箱/昵称自动绑定旧业务用户。管理员不迁移。

灰度顺序：安全基线（Session/禁用/CSRF）→ 邮件与绑定（旧登录后显式验证）→ 新邮箱注册/OTP → Google 登录→ 新 UI。每个阶段使用独立功能开关，可回退到用户名密码；旧 `/api/auth/login` 和 Cookie 的兼容窗口需设计，不应突然撤销所有 Session，除非安全事件。新 Session 引入后应让旧内存会话自然失效或引导重新登录，明确公告；订阅 token 无变化。监控注册成功率、OTP 延迟/费用、绑定冲突、孤儿身份、Session 401/403、订阅状态和授权兑换结果。

## 方案 B 专项（若复评选用）

新增 BA `auth_user/account/session/verification` 与双唯一 `auth_identity_link(auth_user_id,business_user_id)`；邮箱验证后再创建 BA 身份，旧无邮箱用户继续旧登录直到主动绑定。不要全量改 `users._id`。隔离 PoC 证明 Mongo adapter ObjectId 往返、唯一索引建成、无事务失败补偿、bcrypt hash 导入、旧与新 Session 桥接、管理员端读写同步。迁移脚本用稳定业务 `_id` 为幂等键、逐条记录 `planned/applied/verified`，只写新增认证集合及 link；校验 auth→business 和 business→auth 唯一、无悬挂账号。切换前必须指定邮箱/密码/禁用状态单一主源，定义出站事件或同步写入及重试。BA `account`/`session` 删除不触发 Mongo 自动级联，删除用户要有审计清理流程。 [Mongo adapter 事务与索引说明](https://better-auth.com/docs/adapters/mongo)。

## 回滚，不丢升级后数据

回滚应优先保留新 Google 用户可用的 Google 登录入口，或先让这类账号绑定邮箱并设置密码，再恢复旧登录流；未兼容可空密码字段的旧代码不能直接接管 Google-only 用户。保留新增集合只读，不直接恢复旧数据库快照覆盖新用户/绑定/密码变更。普通新用户仍同步创建完整 `users`（用户名、真实 bcrypt hash、状态、节点组）；Google 新用户创建 `users` 时用户名自动生成、密码为空，用户后续可通过邮箱验证码设置密码。密码修改采用 `users.password_hash` 作为方案 C 主源，回滚不丢；方案 B 双写失败的请求必须拒绝成功返回并入补偿队列。新增绑定和邮箱变更留在身份表可重放，回滚后的旧登录不使用这些信息，但不删除。备份快照只在灾难恢复中与变更日志回放结合使用，验证新增用户和授权流水数量后再切换。若安全缺陷要求撤销会话，可批量失效**登录 Session**，不得批量重置订阅 token。

## 放行指标

全量用户 ID/订阅 token/到期日/组归属的变更数=0；旧订阅 URL 同状态响应；授权码与历史日志关联计数不减；新身份映射无重复/孤儿；管理员可登录管理；灰度期间所有异常可回滚入口而不丢用户；已做隔离恢复演练并有审计记录。任何一项不满足即停止扩大灰度。

