# 公网真实访客 IP 配置

当前生产链路是 Cloudflare → 独立的 `gateway-caddy` → Express。订阅日志记录 `req.ip`，Express 当前设置 `trust proxy = 1`。Caddy 需先从可信的 Cloudflare 连接读取 `CF-Connecting-IP`，再向应用发送单一的 `X-Forwarded-For`。直接连接 Caddy 的请求应使用连接来源 IP，不接受请求自带的访客 IP 标头。

## 待应用的配置

仓库中的 [`deploy/caddy-real-ip/Caddyfile`](../deploy/caddy-real-ip/Caddyfile) 和 [`deploy/caddy-real-ip/sub.889100.xyz.caddy`](../deploy/caddy-real-ip/sub.889100.xyz.caddy) 是根据用户提供的**当前云端配置**制作的完整样板。它们不是运行中的配置。主文件的 `servers` 块添加 Cloudflare 官方 IPv4/IPv6 网段及 `client_ip_headers CF-Connecting-IP`；站点文件只改 `/api/*`、`/sub/*` 等后端反代，明确用 `{client_ip}` 覆盖 `X-Forwarded-For`。如云端 Caddy 有其他本地更改，合并上述设置，不要直接覆盖其他站点配置。

用户提供的《04 gateway-caddy 部署文件：初次构建与日常更新》确认，云端实际挂载源为 `/opt/apps/gateway-caddy/repo/Caddyfile.prod` 和 `/opt/apps/gateway-caddy/repo/sites-prod/`，对应容器内 `/etc/caddy/Caddyfile` 和 `/etc/caddy/sites/`。这些生产文件在云端创建并加入 `.git/info/exclude`，**普通 `git pull` 不会更新它们**。因此本次应在云端备份并编辑这两处挂载文件，再按该文档第 11 节热重载；无需更新或部署 `subscription-manager` 主分支。`docker inspect gateway-caddy --format '{{range .Mounts}}{{println .Source "->" .Destination}}{{end}}'` 可再次核对挂载关系。

**不能把整个 `sites-prod/` 目录或主 Caddyfile 直接替换成此样板**，以免影响共享网关上的其他站点。`servers` 中的可信代理设置会作用于该网关上的所有站点，应先核对其他站点的代理链。无需重建 app、迁移数据库或更改 `.env`。

Cloudflare 网段来自 [IPv4](https://www.cloudflare.com/ips-v4/) 与 [IPv6](https://www.cloudflare.com/ips-v6/) 官方列表；上线前比对是否变化。Caddy 使用的可信连接网段应只包含 Cloudflare，不要添加 `private_ranges`，否则直连的内网请求也可能伪造 `CF-Connecting-IP`。若云端网关前还有其他代理或源站 NAT 改写了来源 IP，应先核对实际 Caddy 连接来源再调整链路。

## 核验

项目内的 [`scripts/apply-gateway-real-ip.sh`](../scripts/apply-gateway-real-ip.sh) 可在**云服务器**执行一次：自动备份 `Caddyfile.prod` 和 `sites-prod/subscription-manager.caddy`，从 Cloudflare 官方地址下载并校验 IPv4/IPv6 网段，只替换所需的两处配置，运行 Caddy `validate`，成功后热重载。失败时恢复两份文件；备份保留在 `/opt/backups/gateway-caddy/real-ip-*`。脚本不能直接在本地开发机运行；未上传到云服务器前，不能通过线上 `git pull` 获得它。执行时确认云端生产文件仍与本说明的路径和结构相符。

1. 读取当前 `gateway-caddy` 的主配置及 `sub.889100.xyz` 站点配置，确认合并范围，并检查容器镜像版本是否支持 `client_ip_headers`。
2. 修改后在宿主机执行 `docker exec gateway-caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`；成功后执行 `docker exec gateway-caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile`。
3. 从已知公网 IP 的浏览器或命令行发起一次自己的订阅请求，在管理后台订阅访问日志核对新记录的 IP。它应等于访客实际出口 IP，不应再是 `104.*`、`141.101.*`、`162.158.*`、`172.64.*` 等 Cloudflare 网段。历史日志不会回填。
4. 从源站直连测试，并附带伪造的 `CF-Connecting-IP`、`X-Forwarded-For` 标头；后端日志不应记录伪造的 IP。若直连可被任意人访问，仍需限制源站入口；仅信任 Cloudflare IP 段不能证明请求来自自己的 Cloudflare 域名。

真实 IP 可改善访问日志和现有按 `req.ip` 的限流，但 IP 仍不等于设备标识；Cloudflare Workers、VPN、移动网络和共享出口可能使 IP 与实际用户不一一对应。若要据此执行账号封禁或访问控制，应先按 [Cloudflare 的源站连接信任要求](https://developers.cloudflare.com/fundamentals/reference/http-headers/#trust-visitor-ip-headers)认证 Cloudflare 到源站的连接。当前工作只准备配置，未修改公网服务。
