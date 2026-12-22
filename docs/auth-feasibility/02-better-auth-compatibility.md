# 02 Better Auth 兼容性

基线：2026-12-23 查到最新稳定 [v1.7.31](https://github.com/better-auth/better-auth/releases/tag/v1.7.31)，不采用 1.8 beta。下列判断是文档/源码审计，不是本项目运行验证。Better Auth 核心与官方插件为 [MIT](https://github.com/better-auth/better-auth/blob/main/LICENSE.md)；Mongo adapter [包元数据](https://github.com/better-auth/better-auth/blob/v1.7.31/packages/mongo-adapter/package.json) 标注 MIT，Passkey 另需 `@better-auth/passkey`。不使用商业基础设施插件；具体依赖树和授权需在隔离锁版本阶段核验。

## 运行与集成

| 项目 | 结论、依据和项目影响 |
|---|---|
| Node/TS/ESM | 仓库 `backend/package.json` 用 Node>=20、TS、ESM；[Express 官方集成](https://better-auth.com/docs/integrations/express) 明确不支持 CJS。与源码模块体系匹配。v1.7.31 所有依赖的精确 Node engine 尚未通过隔离安装核验；`node:20-alpine` 实际补丁版本需锁定后试装。 |
| Express | Express 4 用 `app.all('/api/auth/*', toNodeHandler(auth))`，并置于 `express.json()` 前。现有 `index.ts:31,87` 顺序相反，且 `/api/auth/*` 被旧路由占用；需要明确新路径/分流设计。 |
| Mongo | [官方适配文档](https://better-auth.com/docs/adapters/mongo) 使用原生 `MongoClient`，适配器 v1.7.31 peer 允许 mongodb `^6 || ^7`，与本项目 `^6.18.0` 匹配。可共用 driver/Db，但现有 `getDb()` 不暴露 client；同库共存不等于现有 `users` 可原样使用。 |
| ID/索引/事务 | [v1.7.31 adapter 源码](https://github.com/better-auth/better-auth/blob/v1.7.31/packages/mongo-adapter/src/mongodb-adapter.ts) 可将有效 24 位字符串转 ObjectId，`id` 映射 `_id`；仍需隔离验证旧 ObjectId 的插入、关联、筛选、插件字段及混合 ID。Mongo 适配器会异步建唯一索引；已有脏数据会导致建索引失败但继续服务。单机 Mongo 不支持多文档事务；有 `client` 且副本集/分片时支持事务与冲突重试。 |
| Redis | [secondaryStorage 文档](https://better-auth.com/docs/concepts/database) 可接 ioredis 实现接口，使用命名空间和原子 `getAndDelete/increment+TTL`。Session 默认入 secondary storage；可配置同时入库。现有 Redis 不能自动继承旧 `express-session`。 |
| Vue/Cookie | [Vue 客户端](https://better-auth.com/docs/concepts/client) 可用 `better-auth/vue`；默认 `/api/auth`。若同源 Caddy 转发，无跨域 CORS；若分域，必须精确 `trustedOrigins`、CORS credentials 和 Cookie 属性。 [安全文档](https://better-auth.com/docs/reference/security) 有 Origin/CSRF 校验，代理必须正确转发 Host/Proto。 |
| Docker | 仍可在 app 容器内运行，但需要 `BETTER_AUTH_SECRET`、可信公开 HTTPS URL、Google 密钥、邮件服务；生产容器及反向代理不可在本阶段更改。 |

## 功能逐项

| 功能 | Better Auth 路径 | 本项目必须补充 |
|---|---|---|
| 用户名密码 | [Username 官方插件](https://better-auth.com/docs/plugins/username) | 插件注册仍要求 email；默认小写规范化，可能与现有区分大小写的 `users.username` 冲突。旧无邮箱用户需保留旧登录入口。 |
| 邮箱注册、登录、验证、改密、找回 | [核心 email/password](https://better-auth.com/docs/authentication/email-password) | 邮件发送、注册开关、邮箱唯一与业务用户关联；旧 bcrypt hash 需自定义 verify 或迁移。 |
| 邮箱 OTP 登录/验证/找回/改邮箱 | [Email OTP 官方插件](https://better-auth.com/docs/plugins/email-otp) | 发送器、限流、异常处理；默认 300 秒、3 次尝试、存储默认明文，应改为加密/哈希并设计重发策略。改邮箱需显式启用；旧无邮箱用户需独立绑定流程。 |
| Google OAuth 与绑定解绑 | [核心 OAuth](https://better-auth.com/docs/concepts/oauth) | Google 配置、同业务用户映射、二次认证、禁止隐式同邮箱合并；设置 `accountLinking.disableImplicitLinking=true` 并验证。以 `(providerId, accountId)` 为身份键。 |
| Session/设备列表/撤销 | [核心 Session](https://better-auth.com/docs/concepts/session-management) | 业务用户状态同步、管理员旧 Session 保留/切换、UI；不要开启会掩盖即时撤销的长缓存。 |
| 禁用/权限 | [Admin 官方插件](https://better-auth.com/docs/plugins/admin) 提供 role/banned | 不能直接替换现有业务 `status` 或独立 `admins`；建议初期不启用 Admin 插件。 |
| 请求限流/人机验证 | 核心 rateLimit、[Captcha 官方插件](https://better-auth.com/docs/plugins/captcha) 支持 Turnstile | OTP、OAuth、绑定等端点需配置覆盖；不能只依赖默认 email/password 路径；v1.7.31 修复 baseURL 路径绕过。 |
| 2FA/Passkey | 官方 [2FA](https://better-auth.com/docs/plugins/two-factor)、[Passkey](https://better-auth.com/docs/plugins/passkey) 插件 | 后续扩展，需要新增集合、恢复流程、设备兼容测试；本期不实施。 |

**结论**：运行技术栈基本相容，但“现有用户无邮箱 + ObjectId + 独立管理员 + 旧 Session/业务 ID”使直接接管风险高。对 Node 20 精确运行版本、adapter 索引、旧 bcrypt 及 Mongo 拓扑的结论均列为实施前验证门槛。详见 [03](03-database-mapping.md)。

