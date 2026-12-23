# 用户认证扩展模块（`codex/auth-module`）

本分支采用已确认的方案 C。保留 `users`、`admins`、原业务 `_id`、`sub_token`、授权记录与订阅接口；新增 `user_identities`，通过 `user_id:ObjectId` 绑定已验证邮箱或 Google `sub`。原有无邮箱用户仍可使用用户名与原密码登录。

## 已实现入口

| 功能 | 接口或页面 |
|---|---|
| 新用户注册 | `/register`：用户名、邮箱、密码、六位邮箱验证码；`POST /api/auth/email/register-code` 与原 `/api/auth/register`。 |
| 密码登录 | `/login`：用户名或已验证邮箱 + 密码；管理员仍使用原账号。 |
| 邮箱免密登录 | `POST /api/auth/email/login-code`、`POST /api/auth/email/login`。 |
| 老用户绑定/解除绑定邮箱 | `/account/security`；绑定使用 `POST /api/auth/email/bind-code`、`POST /api/auth/email/bind`，有密码账号两步都核对当前密码；Google 首次注册的无密码账号凭已登录会话与邮箱验证码绑定。解绑在页面二次确认后调用 `POST /api/auth/email/unbind`，提交 `confirm:true`，无需密码。后端绑定接口仍支持更换邮箱，但页面引导先解绑再绑定。 |
| 密码找回 | `/forgot-password`；验证码核对后修改 `users.password_hash` 并撤销全部用户会话。 |
| Google 登录/注册 | `GET /api/auth/google/start` → `/api/auth/google/callback`；首次授权以 Google 邮箱 `@` 前的部分生成本站用户名（遵守原用户名格式与唯一性，冲突时加短后缀），创建无密码账号并直接登录。旧版自动生成的长用户名在下一次 Google 登录时安全缩短。Google 邮箱不自动成为本站已绑定邮箱。 |
| Google 绑定/解绑 | `/account/security`；已有账号输入当前密码后进行 Google 授权绑定，Google `sub` 唯一，页面显示授权账号邮箱；解绑需当前密码，无密码账号须先绑定邮箱并通过验证码设置密码。不会因邮箱相同自动合并账号。 |
| 设备管理 | `GET /api/auth/sessions`、`DELETE /api/auth/sessions/:id`、`POST /api/auth/sessions/revoke-others`；公开设备 ID 是 Session ID 的 SHA-256 摘要。 |

验证码存于 Redis，HMAC 哈希、五分钟有效、三次尝试、原子单次消费；同一邮箱同一用途一分钟后可重发，新码发出后旧码失效，发送请求另按邮箱/IP 限流。登录和找回密码请求在发信前核对有效的邮箱绑定和账号状态：未绑定返回 404“邮箱未绑定”，禁用账号返回 403“账号已禁用”，均不发送邮件或启动重发倒计时。登录 Session 改为 Redis 存储，登录时重新生成 Session ID；受保护接口每次核对当前用户/管理员状态。密码变更、找回可撤销会话。新增变更请求检查 Origin 和 `Sec-Fetch-Site`；邮箱验证码请求可启用 Turnstile 服务端验证。Google OAuth 使用 state、PKCE、nonce，并验证 Google 签名、issuer、audience、期限及邮箱验证声明。

## 运行配置

截至 2026-12-23，认证模块在 `/srv/projects/subscription-manager` 的本地开发环境运行和验证，尚未部署到公网服务器。Resend 邮件已在本地配置并验证真实收件，Google 凭据已配置且用户通过 SSH 隧道完成真实 Google 授权登录。当前仅准备既有公网服务器和域名的生产配置，不推送代码或启用 Funnel 等额外入口。Resend 与 Google 凭据现由管理员在“系统设置”中维护，已从本地 `.env` 迁入加密数据库记录。新注册要求用户名、邮箱、密码和六位邮箱验证码；旧用户继续可用用户名和原密码登录。

登录、注册和用户端页面已沿用现有卡片布局整合新功能：登录页共用“用户名或邮箱”输入框，输入邮箱后才显示密码/验证码选择；表单外只保留带 Google 彩色图标的额外登录入口，注册页没有额外 Google 按钮。服务未配置时对应入口显示“待启用”且无法提交。注册按钮允许点击检查未满足的要求，并显示首个具体问题、聚焦对应输入框；提交过程中禁用以防重复注册。账号安全页集中展示邮箱、Google、修改密码和登录设备；已有账号可输入密码后使用 Google 授权绑定，Google 新用户无需当前密码即可凭邮箱验证码绑定邮箱。未绑定邮箱时只显示“绑定”，点击后才展开验证表单；绑定后只显示“解除绑定”，点击后出现二次确认提示，确认后解除绑定。Google 新用户绑定邮箱后，可在找回密码页凭验证码设置本站密码。登录、注册、绑定、找回密码的发信结果与错误均显示在验证码控件附近；发送中禁用按钮，成功后显示 1 分钟重发倒计时。订阅控制台提供账号安全入口；原 `/password` 地址跳转到账户安全页。

管理员 `/admin/users` 的邮箱列、筛选、详情和编辑弹窗只显示 `user_identities` 中的有效邮箱绑定，列表隐藏内部用户编号。编辑弹窗中的邮箱为灰色只读；新增用户时没有邮箱输入项。管理员新增或修改用户接口拒绝提交 `email` 字段，邮箱只能由用户在账户安全页通过验证码绑定。历史 `users.contact` 是自由文本，不自动迁移或显示为已绑定邮箱。内部用户 ID 仍用于 API 定位用户，不影响订阅记录。

部署时仍需在服务器基础环境设置以下值；Resend 和 Google 的开关、发件邮箱、客户端 ID 与密钥在管理后台“系统设置”中填写并保存，无须再编辑 `.env` 来更改这两项服务：

| 变量 | 用途 |
|---|---|
| `APP_BASE_URL` | 公开访问站点的准确 HTTPS 地址；用于 Origin、Turnstile hostname 及 Google 回调。 |
| `SESSION_SECRET` | 强随机密钥；也用于验证码 HMAC。 |
| `SESSION_COOKIE_SECURE=true` | HTTPS 站点应启用 Secure Cookie；Compose 从 `.env` 读取该值，本地 HTTP 测试默认 `false`。 |
| `AUTH_ALLOWED_ORIGINS` | 可选，额外允许的前端 Origin，逗号分隔；仅填可信开发/正式来源。 |
| `TURNSTILE_ENABLED=true`、`TURNSTILE_SITE_KEY`、`TURNSTILE_SECRET_KEY` | 验证码发送入口启用 Turnstile；前端提交 token，服务端核对 success、hostname、action。 |

后台认证配置存于 `system_state` 的独立记录；Resend API Key 和 Google 客户端密钥使用由现有 `SESSION_SECRET` 派生的 AES-256-GCM 密钥加密。读取接口只返回是否已配置，密钥输入框留空时保留旧值。更换 `SESSION_SECRET` 前必须先安排密钥迁移，否则既有加密配置无法读取。保存后发信、Google 授权和公开 `/config` 立即读取新配置，无需重启。Google Cloud 中还须精确登记系统设置页面展示的回调地址；该外部登记无法由本站后台代替。

`/config` 只返回公开的邮箱、Google、Turnstile 功能状态及 Turnstile Site Key，绝不返回私钥。邮箱和 Google 服务不开启时，旧用户名密码注册及登录仍可使用。Google 身份另存授权时返回的 Google 邮箱，仅在本人账户安全页展示；它不会被当作本站邮箱验证码绑定。旧 Google 身份在再次 Google 登录时补齐显示邮箱。新 Google 用户初始只有 Google 登录方式；如需邮箱验证码登录，应在账号安全页用验证码绑定邮箱，随后可通过找回密码流程设置本站密码。来源校验同时接受 `.env` 中的 `APP_BASE_URL` 和后台运行设置 `site_domain` 的 origin。

任意联网设备测试时，先建立固定 HTTPS 入口，再将该入口写入 `APP_BASE_URL` 并在 Google Cloud 的 Web OAuth 客户端登记完全相同的回调地址。所有 Google 登录/绑定操作都应从该 HTTPS 入口开始，以保证 state Cookie 与回调在同一主机名下。切换至 HTTPS 后把 `SESSION_COOKIE_SECURE` 设为 `true`，重建本地 web、重启 app，再测试授权、会话和退出。仅改变 `AUTH_ALLOWED_ORIGINS` 不能让 Google 回调在局域网 HTTP IP 上生效。

## 数据与发布

启动时 `ensureIndexes()` 在新增 `user_identities` 上创建 `(provider,provider_subject)` 唯一索引、`(user_id,provider)` 条件唯一索引。无需重建或导入 `users`，也不修改现有订阅 token。2026-12-23 已备份本地 Mongo/Redis 至项目内忽略目录 `backups/auth-20261223/`，重建本地 app/web 并完成局域网验证；原有 13 名用户的订阅字段摘要与真实 SS 订阅响应摘要部署前后一致。未来公网部署使用现有 `https://sub.889100.xyz` 和云端外层 Compose；发布前备份云端数据库与外层配置，在云端基础配置中设 `SESSION_COOKIE_SECURE=true`，上线后在管理后台填写 Resend 与 Google 参数，并在 Google Cloud 登记 `https://sub.889100.xyz/api/auth/google/callback`。部署后验收真实邮件送达、Google 回调、HTTPS Cookie 与退出，以及反向代理 Origin；不启用本地 Funnel。

## 本地验证

后端及前端构建已通过。`backend/test/auth-smoke.mjs` 只允许连接名称含 `sm_auth_check_*` 的隔离容器，覆盖注册、用户名和邮箱密码登录、邮箱 OTP、老用户绑定、邮箱更换、找回与改密、会话撤销、禁用状态、跨站 Origin 拒绝；`backend/test/google-direct-login.mjs` 使用隔离 Google 签名响应覆盖首次授权直接注册/登录、邮箱前缀用户名、用户名冲突、旧用户名缩短、Google 邮箱展示、已有账号绑定、邮箱冲突、无密码邮箱绑定和设置密码。用户已在本地通过真实 Google 授权登录；本轮调整后需再登录一次，以补齐旧账号的 Google 邮箱并缩短旧用户名。
