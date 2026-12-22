# 用户认证与用户端重构可行性总报告

日期：2026-12-23。范围：只读审计当前工作区源码及官方资料；**没有**访问生产数据库、运行 API/界面测试、改业务代码、改配置或迁移数据。项目负责人已明确项目目录为 `/srv/projects/subscription-manager`，覆盖旧 AGENTS 文件中的 NAS 路径。运行容器状态、真实历史数据质量、实际 Mongo 拓扑、外层 Caddy/HTTPS 配置仍待验证。

## 选型建议

已确认 **方案 C：在现有用户和业务表上补强认证，新增身份绑定模型及邮件/Google 能力**，先修复 Session、禁用状态与 CSRF，再分阶段开放邮箱/Google 与用户端页面。邮箱绑定采用验证码。量化分数 C 8.10/10、B 7.20/10、A 4.05/10，见 [04 方案比较](04-architecture-comparison.md)。Better Auth 在技术栈上可运行，但直接接管现有 `users` 不适合。未来业务规模/认证复杂度增加时，可用“独立认证用户 + 双唯一业务 ID 映射”的 B 方案重新评估。本报告记录分析阶段结论；后续实现见 [`docs/auth-module/README.md`](../auth-module/README.md)。

## 必答问题

| 问题 | 结论与依据 |
|---|---|
| 1 适合引入 Better Auth？ | **技术可集成，当前不宜直接替换**。项目 Node/ESM/Express/Mongo 与框架相容，但无邮箱旧用户、独立管理员、旧业务会话让替换成本高；见 [02](02-better-auth-compatibility.md)、`backend/src/index.ts`。 |
| 2 可直接用现有用户数据库？ | **不能原样直接用**：`users` 无必需 email/name/emailVerified，密码在 `password_hash` 而非 account；`backend/src/lib/db.ts:6-20` 对照 [BA 核心模型](https://better-auth.com/docs/concepts/database)。 |
| 3 原 MongoDB 用户 ID 能完整保留？ | **业务 ID 必须保留，推荐 C 原样保留**。B 可通过一对一映射保留；A 的 ObjectId adapter 往返仍需隔离 PoC；见 [03](03-database-mapping.md)、`routes/stage2.ts:908`。 |
| 4 原密码可继续用？ | **可以**：C 保留 bcryptjs cost 12；B 可设计自定义 bcrypt verify 与 hash 复制，但要验证双写。见 `routes/auth.ts:125,217`、[BA 安全配置](https://better-auth.com/docs/reference/security)。 |
| 5 没邮箱的老用户？ | 保留用户名密码登录；登录后自愿绑定并验证真实邮箱或 Google；不填假邮箱、不强制重注册，见 [03](03-database-mapping.md)。 |
| 6 必须新建认证用户集合？ | **推荐 C 不必**；只需身份绑定/会话数据。若选择 B 则须独立 BA user/account/session/verification 与映射表。 |
| 7 需要迁移已有用户数据？ | **推荐 C 无须批量迁移**；只读审计后渐进绑定。B 会逐步新建认证身份/映射；见 [07](07-migration-and-rollback.md)。 |
| 8 要修改订阅及授权业务？ | 目标为**不修改业务规则和接口**，认证适配层提供原业务 ObjectId；需回归 `routes/stage2.ts:902-1018`、`routes/stage4.ts:280-420`。 |
| 9 影响管理员后台？ | 保留 `admins` 与 `/admin/*`，后端修复实时状态检查；不能把 BA Admin role 直接映射业务状态。见 `lib/db.ts:22-30`、`middleware/require-role.ts`。 |
| 10 影响原订阅链接与 Token？ | **设计上不应影响**；`/sub/:token` 直接按 `users.sub_token` 查询，不依赖 Session；需按 [08](08-implementation-roadmap.md) 回归。 |
| 11 BA 与扩展自研成本？ | B 可复用 OAuth/OTP/Session 插件，长期扩展优；但双身份一致性、旧用户迁移/回滚显著增加一次性成本。C 安全功能新增代码较多，现有业务兼容/部署成本低；见 [04](04-architecture-comparison.md)、[08](08-implementation-roadmap.md)。 |
| 12 最合适架构与 UI？ | 当前推荐 C + 保留单 Vue SPA 和管理员端、重建用户端页面；Shadcn-vue 仅在局部隔离 PoC 后决定。见 [05](05-user-portal-plan.md)。 |

## 文档导航

1. [01 现有系统审计](01-current-system-audit.md)
2. [02 Better Auth 兼容性](02-better-auth-compatibility.md)
3. [03 数据库结构与字段映射](03-database-mapping.md)（核心）
4. [04 架构方案比较](04-architecture-comparison.md)
5. [05 用户端规划](05-user-portal-plan.md)
6. [06 安全与外部服务](06-security-assessment.md)
7. [07 迁移、灰度与回滚](07-migration-and-rollback.md)
8. [08 实施路线与验收矩阵](08-implementation-roadmap.md)

**优先待核验**：真实历史用户/索引分布、Mongo 版本与事务拓扑、实际部署镜像与当前源码一致性、公开 HTTPS/Cookie/Caddy 代理、邮件送达与 Google 可用性。详情见各报告的待验证项。

**后续产品决策（2026-12-23）**：用户改为要求 Google 首次授权直接注册并登录，无须输入用户名或密码。现有实现自动生成用户名，`users.password_hash` 对这类账号为 `null`；旧用户密码不变。邮箱仍须用户通过验证码绑定，之后可凭邮箱验证码设置密码。以下报告中先前要求“Google 注册时设置密码”的规划以此决定为准进行调整；当前实现细节见 [认证模块说明](../auth-module/README.md)。
