#!/usr/bin/env bash
# Run on the cloud host with gateway-caddy's production bind mounts in place.
set -Eeuo pipefail

gateway_dir="${GATEWAY_DIR:-/opt/apps/gateway-caddy/repo}"
backup_root="${GATEWAY_BACKUP_ROOT:-/opt/backups/gateway-caddy}"
main_file="$gateway_dir/Caddyfile.prod"
site_file="$gateway_dir/sites-prod/subscription-manager.caddy"
container="${GATEWAY_CONTAINER:-gateway-caddy}"

test -f "$main_file"
test -f "$site_file"
mkdir -p "$backup_root"
backup_dir="$(mktemp -d "$backup_root/real-ip-XXXXXXXX")"
cp -a "$main_file" "$backup_dir/Caddyfile.prod"
cp -a "$site_file" "$backup_dir/subscription-manager.caddy"

rollback() {
  trap - ERR
  cp -a "$backup_dir/Caddyfile.prod" "$main_file"
  cp -a "$backup_dir/subscription-manager.caddy" "$site_file"
  if [[ "${GATEWAY_DRY_RUN:-0}" != "1" ]]; then
    docker exec "$container" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || true
  fi
  echo "更新失败，已还原原配置。备份：$backup_dir" >&2
}
trap rollback ERR

python3 - "$main_file" "$site_file" <<'PY'
import ipaddress
import re
import subprocess
import sys
from pathlib import Path

main_path, site_path = (Path(path) for path in sys.argv[1:])

def cloudflare_ranges(version: int) -> list[str]:
    output = subprocess.check_output(
        ["curl", "-fsSL", "--max-time", "15", f"https://www.cloudflare.com/ips-v{version}/"],
        text=True,
    )
    ranges = output.split()
    if len(ranges) < 5 or any(ipaddress.ip_network(value, strict=True).version != version for value in ranges):
        raise ValueError(f"Cloudflare IPv{version} 网段列表无效")
    return ranges

ranges = cloudflare_ranges(4) + cloudflare_ranges(6)
main = main_path.read_text()
site = site_path.read_text()

has_trust = bool(re.search(r"(?m)^[ \t]*trusted_proxies[ \t]+", main))
has_header = bool(re.search(r"(?m)^[ \t]*client_ip_headers[ \t]+", main))
if has_trust != has_header:
    raise ValueError("主配置已有部分可信代理设置，请人工核对")
if not has_trust:
    matches = list(re.finditer(r"(?m)^([ \t]*)protocols[ \t]+h1[ \t]+h2[ \t]*$", main))
    if len(matches) != 1:
        raise ValueError("找不到唯一的 protocols h1 h2 行，未修改配置")
    match = matches[0]
    indent = match.group(1)
    insert = (
        f"{match.group(0)}\n"
        f"{indent}trusted_proxies static {' '.join(ranges)}\n"
        f"{indent}client_ip_headers CF-Connecting-IP"
    )
    main = main[:match.start()] + insert + main[match.end():]
elif not re.search(r"(?m)^[ \t]*client_ip_headers[ \t]+CF-Connecting-IP[ \t]*$", main):
    raise ValueError("主配置已有其他访客 IP 标头设置，请人工核对")

if "header_up X-Forwarded-For {client_ip}" not in site:
    matches = list(re.finditer(r"(?m)^([ \t]*)reverse_proxy[ \t]+@backend[ \t]+app:3000[ \t]*$", site))
    if len(matches) != 1:
        raise ValueError("找不到唯一的后端反代行，未修改配置")
    match = matches[0]
    indent = match.group(1)
    replacement = (
        f"{indent}reverse_proxy @backend app:3000 {{\n"
        f"{indent}    header_up X-Forwarded-For {{client_ip}}\n"
        f"{indent}}}"
    )
    site = site[:match.start()] + replacement + site[match.end():]

main_path.write_text(main)
site_path.write_text(site)
print(f"已写入 Cloudflare IPv4/IPv6 网段，共 {len(ranges)} 段")
PY

if [[ "${GATEWAY_DRY_RUN:-0}" == "1" ]]; then
  echo "模拟修改完成；未触碰运行中的 Caddy。备份：$backup_dir"
  exit 0
fi

docker exec "$container" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker exec "$container" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
trap - ERR
echo "Caddy 已热重载。备份：$backup_dir"
