# 01 现有系统审计

审计日期：2026-12-23。证据范围：当前工作区源码；未连接生产数据库、容器或接口。历史文档仅用来识别待核对的部署差异，不作为运行现状证据。项目负责人已确认项目目录是 `/srv/projects/subscription-manager`。所有“实际数据分布”“线上配置”均待只读核验。

## 技术与部署

| 项目 | 源码证据与结论 |
|---|---|
| 前端 | `frontend/package.json`：Vue `^3.5.17`、Vite `^5.4.19`、TypeScript `^5.8.3`、Vue Router `^4.5.1`、Pinia `^3.0.3`；实际未发现 Pinia store。`frontend/src/router/index.ts` 是单 SPA 路由。 |
| 后端 | `backend/package.json`、`backend/tsconfig.json`：Express `^4.21.2`、Node `>=20`、ESM（`type: module`）、NodeNext、TypeScript。`backend/Dockerfile` 固定 `node:20-alpine`，具体补丁版本随构建时间变化，需锁定镜像 digest。 |
| 数据 | `backend/src/lib/db.ts`：原生 MongoDB Driver `^6.18.0`、`MongoClient`，无 Mongoose/ODM。`compose.yaml` 本仓库未定义 Mongo/Redis 服务，使用外部 `data_net`；数据库服务版本和副本集状态待核验。 |
| Redis | `backend/src/lib/redis.ts`、`services/login-guard.ts`、`services/register-guard.ts` 及订阅缓存相关文件：限流和订阅缓存；**未用于登录 Session 存储**。 |
| 部署 | `compose.yaml`：web、app、subconverter 三服务，连接外部 `gateway_net`/`data_net`；`frontend/nginx.conf` 仅静态 SPA。外层 Caddy/HTTPS 配置未在仓库实际配置中，不能从文档推断线上状态。 |
| 配置 | `backend/src/config/env.ts` 用 dotenv+Zod；`compose.yaml` 用 `.env` 和 Compose 变量；`backend/src/lib/runtime-settings.ts` 将运行设置放在 `system_state.payload`。`compose.yaml` 将 `SESSION_COOKIE_SECURE` 明确设为 `false`，公开 HTTPS 场景必须重新核验。 |

## 认证调用链

1. `backend/src/routes/auth.ts:72-150`：现有注册仅用户名、密码；检查注册开关和 Redis 按 IP 限额；bcryptjs cost 12；写 `users`（初始 `inactive`、无订阅 token）。没有邮箱注册/验证。注册前查重后写入，最终靠唯一索引防并发，但重复键异常没有明确转成业务 409。
2. `auth.ts:152-252`：同一 `/api/auth/login` 先查 `admins` 后查 `users`；bcrypt.compare；Redis 失败计数；写 `req.session.userId/userType/username`。没有 JWT 签发。管理员账号由 `services/admin-seed.ts` 在每次启动 `ensureDefaultAdmin()` 中按环境密码重置哈希，这对管理员口令变更和回滚有影响。
3. `backend/src/index.ts:29-46`：Express 4 `express-session`，没有配置 store，因而使用默认内存存储；七天 Cookie、HttpOnly、SameSite=Lax、Secure 取环境值。会话服务端持有，重启/跨实例不可持续；并非 Redis Session。登录没有显式 `regenerate()`，有 Session 固定风险。`auth.ts:338-354` 的销毁是异步回调但响应未等待；未见清除 cookie 或其他设备会话撤销。
4. `backend/src/middleware/require-role.ts` 只检查 Session 字段和 `userType`。不重新读取 `users/admins` 的状态；禁用/删除后已有会话可能继续访问受保护 API。`auth.ts:356-395` 的 `/me` 和 `/session` 对用户重新查库，但不拒绝 `disabled`；管理员视图连查库都不做。业务路由还需逐条核验。
5. `auth.ts:254-335`：修改密码校验旧密码、重新 bcrypt cost 12、仅销毁当前 Session；管理员后台 `stage2.ts:596-646` 可改用户密码，未撤销其已有会话。没有找回密码、邮箱 OTP、Google OAuth、设备列表。`auth_logs` 记录登录/改密/退出，未覆盖未来绑定事件。
6. 前端 `frontend/src/router/index.ts` 用 `/api/auth/me` 路由守卫，`frontend/src/lib/api.ts` 带 Cookie。前端守卫仅是体验层，后端 `requireAdmin/requireUser` 才是权限边界。`frontend/src/lib/auth-cache.ts` 只是页面加载临时内存缓存，不是认证令牌。

## 四类 Token 的边界

| 类型 | 实际状态 | 不可混用原因 |
|---|---|---|
| 登录认证 Token/JWT | 源码未签发 JWT，`compose.yaml` 虽有 `JWT_SECRET`，后端未读取 | 不应从环境变量存在推断 JWT 已启用。 |
| Session Token | `express-session` Cookie `sm_session`（可配置）；服务端 MemoryStore | 仅用于登录态；默认随进程失效。 |
| API Token | 未发现面向用户的独立 API key 机制 | 不应把订阅 token 当 API key。 |
| 订阅 Token | `users.sub_token`；`backend/src/routes/stage4.ts:280-290` 的 `/sub/:token` 独立验证 | 用于客户端订阅获取；不会随登录 Session 退出而撤销。 |

## 订阅和授权依赖

`backend/src/lib/db.ts:6-86,122-145` 定义用户、节点组、兑换码、续费日志和订阅访问日志。`routes/stage2.ts:902-1018` 使用 Session 中的业务用户 ObjectId 兑换码，写 `activation_codes.used_by_user_id`、`renewal_logs.user_id`、`users.status/expire_at/disable_after/sub_token/node_group_id`；兑换码状态抢占有条件更新与局部补偿，但无跨集合事务。`routes/stage4.ts:280-420` 用订阅 token 查业务用户，调用 `syncUserLifecycle()`，禁用、未激活、到期返回空订阅；具体 URL 不依赖登录 Session。`services/user-lifecycle.ts` 可能按状态生成 token，但不因退出登录改变 token。管理员用户 CRUD 和重置 token 在 `routes/stage2.ts:444-690`；定时到期处理在 `services/activation-code-expiry.ts`，节点发布/轮换在 `services/upstream-batch-runner.ts`、`routes/stage6.ts`。这些模块的主键与状态必须维持原业务语义。

## 当前风险与待验证

- 高：默认 MemoryStore、Session 未再生、权限中间件不读禁用状态；管理员和用户同一登录入口、同一 Cookie，依赖 `userType`。见上述代码。
- 高：源码未见业务写接口统一 Origin/CSRF 检查；SameSite=Lax 不能替代完整 CSRF 防护。`app.set('trust proxy',1)` 需要核验实际代理链与转发头。
- 中：`compose.yaml` 的 Secure=false 与 HTTPS 目标不一致；`backend/src/config/env.ts` 有弱默认管理员凭证，生产真实值不得在报告中展示。
- 中：`contact` 是自由文本，并非邮箱；数据库中的空值、重复邮箱、异常 ObjectId、密码哈希 cost 和真实索引状态均未读取，不能给出发生率。
- 代码和既有部署文档对 Turnstile 的描述不一致：当前 `backend/src/index.ts`/`routes/auth.ts` 未见 siteverify 调用，`backend/src/config/env.ts` 未解析 Turnstile 变量；本轮按源码判定为未接入当前认证链，部署镜像是否同版待核验。

