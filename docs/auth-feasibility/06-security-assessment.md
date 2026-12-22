# 06 安全审计与外部服务

## 已确认缺口及措施

| 风险 | 现有证据 | 后续措施与验收 |
|---|---|---|
| 会话固定、进程重启失效 | `backend/src/index.ts:33-46` 无 store；`routes/auth.ts:202-204,239-241` 登录未 regenerate | 用共享持久 Session store，登录前再生 ID；退出等待销毁/清 Cookie；多实例可撤销。 |
| 禁用/删除后仍可持 Session 调 API | `middleware/require-role.ts` 只查 Session 字段；`routes/auth.ts:356-395` 用户虽查库但不拒绝 disabled、管理员不查库 | 每次敏感请求查当前用户/管理员状态和角色，禁用/删除时撤销全部 Session；订阅 token 独立保留原规则。 |
| CSRF/Origin | 现有业务写路由无统一保护；Cookie SameSite=Lax | 同源 Origin/Fetch Metadata 校验、CSRF token 方案；只允许可信回调与 HTTPS。BA 自带 [Origin/CSRF](https://better-auth.com/docs/reference/security) 仅覆盖其 handler，业务路由仍需防护。 |
| Cookie/代理 | `compose.yaml` 明确 Secure=false；`index.ts` trust proxy=1 | 生产 HTTPS Secure+HttpOnly+SameSite、Host/Proto 可信代理链核验；不要盲目信任客户端转发头。 |
| 密钥与默认凭证 | `config/env.ts` 默认管理员口令；`services/admin-seed.ts` 每启动重设管理员 hash | 生产启动拒绝弱/缺失密钥，取消启动重设口令；密钥轮换、日志脱敏、最小权限。 |
| 用户名枚举/限流 | 注册明确 409；`login-guard.ts` 用户名+IP；`register-guard.ts` 检查与计数分离 | 统一外部提示、原子限流及 IP+账号维度；独立限 OTP、找回、Google、绑定；后台分析异常。 |
| XSS/泄露 | 订阅 URL 含 `sub_token`，控制台可复制 | 不在第三方资源/分析日志暴露 URL；CSP、输出转义、Referrer-Policy；token 泄露只旋转订阅 token，Session 泄露只撤销登录会话。 |

## 邮箱与 OTP

建议 `MailSender.send(template,to,requestId)` 抽象，首选按真实目标收件域试投递后决定 Resend API 或 SMTP/Nodemailer。 [Resend 价格页](https://resend.com/pricing) 当前显示免费 3000 封/月、100 封/日、3 域名，Pro $20/月；价格可能变，采购前复核。 [Nodemailer SMTP](https://nodemailer.com/smtp.html) 便于切供应商，但费用取决于 SMTP 服务商；国内 QQ/163/企业邮箱送达率不能从通用文档推断，需小样本实测投递/退信/延迟。发信域完成 SPF、DKIM、DMARC；验证码发送失败不写“已发送”成功态，记录不含 OTP 的 requestId，重试幂等。OTP 存哈希或加密、有效期约 5 分钟、尝试次数≤3、原子一次性消费；对邮箱/IP/设备和全局成本限制。若选择 BA Email OTP，要覆盖其默认明文存储并测试单机 Mongo 下的失败一致性。费用上限与 provider 限额由运行配置控制。

## Google OAuth

使用 Google Cloud 项目创建 Web OAuth Client ID/Secret，回调 URI 精确匹配公开 HTTPS 域名（例如 BA 默认 `/api/auth/callback/google`，方案 C 自定 `/api/auth/google/callback`），Secret 只存服务端。只申请 `openid email profile`，以签名验证的 ID token `sub` 作身份标识；校验 issuer/audience/exp/nonce、state、PKCE（适用代码流），严格回调 allowlist。 [Google OIDC](https://developers.google.com/identity/openid-connect/reference) 和 [Web OAuth 指南](https://developers.google.com/identity/protocols/oauth2/web-server) 是配置依据。公开品牌、域名与隐私政策要求见 [Google 验证要求](https://support.google.com/cloud/answer/13464321)；仅非敏感 scopes 不一定需要敏感权限审核，但品牌验证仍可能要求。中国大陆用户可用性需实际网络测试；始终保留用户名密码/邮箱登录。Google 服务异常不触发自动合并或创建重复业务用户。

## 人机验证、绑定与依赖安全

当前源码仅看到 Compose 里 Turnstile 环境变量，未见 server side siteverify；以当前工作区源码为准标记未接入。实施时对注册/登录/OTP 请求适用分级挑战，服务端调用 [Cloudflare Siteverify](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)，检查 success、hostname、action，并理解 token 5 分钟、一次性与并发重放窗口；不能只在页面渲染。绑定/解绑 Google、改邮箱、改密需近期认证；未经验证邮箱绝不自动合并；唯一索引处理并发。留下安全审计日志但不写原始密码、OTP、OAuth token、完整订阅 URL。

Better Auth [安全公告](https://github.com/better-auth/better-auth/security/advisories) 历史包含 OAuth 未验证邮箱、OTP 并发和 admin 权限问题；不能因为使用框架就免于复核。若未来采用，锁定同一稳定补丁线（本报告基线 v1.7.31），发布前查公告/依赖审计、隔离回归、逐步升级；v1.7.31 [发布说明](https://github.com/better-auth/better-auth/releases/tag/v1.7.31) 修复 Captcha 基路径绕过。方案 C 同样要定期升级 OIDC、SMTP、Session 依赖。
