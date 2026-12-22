# 05 用户端页面规划

现状：`frontend/src/router/index.ts` 一个 Vue SPA，同一前端含用户 `/login,/register,/dashboard,/redeem,/password,/help` 和管理员 `/admin/*`；`frontend/src/components/user/UserMobileLayout.vue`、`components/admin/AdminLayout.vue` 已分布局；`frontend/src/lib/api.ts` 统一同源带 Cookie 请求；样式以组件内 CSS 为主，`frontend/package.json` 没有 Tailwind、Shadcn-vue 或其他成套 UI 库。Pinia 已依赖但未见 store。后台 API 的权限依赖 `backend/src/middleware/require-role.ts`，前端路由守卫仅做展示。

| 方案 | 适配性 | 结论 |
|---|---|---|
| 保留 Vue/Vite 与现有组件，重建用户页 | 重用 API、布局和当前部署，新增统一设计 token 与表单组件 | **推荐**；先落实认证接口，再分段替换页面。 |
| 用户页局部引入 Shadcn-vue | [官方 Vite 指南](https://www.shadcn-vue.com/docs/installation/vite) 要求 Tailwind CSS、构建配置/别名；项目现无 Tailwind，可能产生双样式体系。组件源码可按需复制，MIT | 用小型隔离样式 PoC 检查 Vite 5、Tailwind、移动端尺寸、主题和现有后台 CSS；通过才用，非本期硬依赖。 |
| 用户与管理员拆成两个前端应用 | 路由及 CSS 可物理隔离 | 多构建/部署、登录 Cookie 与 API 跨域/同域策略变复杂；当前规模无必要。 |

## 目标路由与业务关系

| 路由 | 页面 | 数据与权限 |
|---|---|---|
| `/login` | 用户名/邮箱密码、邮箱 OTP、Google；管理员入口保留明确指引 | 不因新登录方式给予订阅权限；统一错误提示。 |
| `/register` | 邮箱注册与验证 | 使用现有注册开关；创建业务用户初始 `inactive` 与默认节点组。 |
| `/forgot-password` | 找回密码 | 仅已验证邮箱；无邮箱老用户走人工身份核验流程，不自动重建账号。 |
| `/dashboard` | 状态、到期日、订阅获取 | 继续读 `/api/auth/me` 和 `/sub/:token`，不同格式；保留当前 token 重置的明显警告。 |
| `/redeem` | 授权码兑换与结果 | 保留 `/api/redeem` 及节点组、期限规则。 |
| `/account/profile` | 用户名/昵称、邮箱状态 | 未验证邮箱须明确显示；不要将 `contact` 自动认作已验证邮箱。 |
| `/account/security` | 改密码、邮箱验证码绑定/更换、Google 绑定/解绑 | 近期二次认证、替代登录方法检查、设备撤销。 |
| `/account/sessions` | 活动设备与退出其他设备 | 新持久 Session 后才开放；显示时间、设备、IP 概略。 |
| `/help` | 使用说明 | 更新邮箱/Google 流程说明。 |
| `/admin/*` | 原管理员后台 | 页面和 API 不被用户新认证途径替换；管理员 Session 单独校验。 |

用户流程：注册/登录→控制台→无授权时兑换码→获得订阅；控制台→账号安全→绑定验证邮箱/Google→会话管理。移动端采用单列、底部/抽屉导航，桌面端双列信息和安全区；表单有清晰错误、加载、成功状态，键盘和屏幕阅读器可用。主题先用 CSS 变量实现浅/深色，再决定组件库。用户安全 API 与管理员管理 API 分命名空间，后端再次授权。

