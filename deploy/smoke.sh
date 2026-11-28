#!/usr/bin/env bash
# 线上冒烟检查：HTTPS、证书、验证码、登录防护、前端页面
set -euo pipefail
DOMAIN="${VELA_DOMAIN:-${PM_DOMAIN:-vela.example.com}}"
BASE="https://$DOMAIN"
ok() { printf '✅ %s\n' "$1"; }
fail() { printf '❌ %s\n' "$1"; exit 1; }

echo "== 1. HTTPS / 证书 =="
CERT=$(echo | openssl s_client -servername "$DOMAIN" -connect "$DOMAIN:443" 2>/dev/null | openssl x509 -noout -subject -issuer -dates 2>/dev/null) || fail "无法获取证书"
echo "$CERT"
echo "$CERT" | grep -q "Let's Encrypt\|ZeroSSL" || fail "证书颁发者异常"
ok "证书有效"

echo "== 2. 接口健康 =="
H=$(curl -fsS --max-time 15 "$BASE/api/health") || fail "健康检查失败"
echo "$H"
echo "$H" | grep -q '"ok":true' || fail "健康检查返回异常"
ok "后端健康"

echo "== 3. 登录安全 =="
CFG=$(curl -fsS --max-time 15 "$BASE/api/auth/config") || fail "登录配置接口失败"
echo "$CFG"
CAP=$(echo "$CFG" | grep -o '"captcha":[a-z]*' | cut -d: -f2)
[ "$CAP" = "true" ] && ok "图形验证码已开启" || printf '⚠️  图形验证码未开启（生产环境建议 LOGIN_CAPTCHA=1）\n'

if [ "$CAP" = "true" ]; then
  IMG=$(curl -fsS --max-time 15 "$BASE/api/auth/captcha") || fail "验证码接口失败"
  echo "$IMG" | grep -q 'data:image/svg+xml' || fail "验证码图片异常"
  ok "验证码接口正常"
  CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 -X POST "$BASE/api/auth/login" \
    -H 'Content-Type: application/json' -d '{"username":"admin","password":"admin123"}')
  [ "$CODE" = "400" ] || fail "未携带验证码的登录未被拒绝（HTTP $CODE）"
  ok "无验证码登录已被拒绝"
else
  ok "已跳过验证码登录检查"
fi

echo "== 4. 前端页面 =="
# 生产根路径为宣传站，应用入口在企业专属路径下
APP_PAGE=$(curl -fsS --max-time 15 "$BASE/e/default/login") || fail "应用入口不可访问"
echo "$APP_PAGE" | grep -q '/assets/' || fail "应用入口内容异常"
ok "应用入口正常"

echo "== 5. 企业专属入口 =="
CFG=$(curl -fsS --max-time 15 "$BASE/api/auth/config") || fail "登录配置接口失败"
echo "$CFG" | grep -q '"tenants"' && fail "登录配置泄露企业列表"
ok "登录配置不公开企业列表"
ENTRY_CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$BASE/e/default/login")
[ "$ENTRY_CODE" = "200" ] || fail "企业专属入口返回 HTTP $ENTRY_CODE"
ok "企业专属入口可访问"
curl -fsS --max-time 15 "$BASE/api/auth/manifest?tenant=default" | grep -q '"start_url":"/e/default/"' || fail "企业入口 manifest 异常"
ok "企业入口 manifest 租户化"

echo "== 6. 平台超级后台 =="
PLAT_PAGE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$BASE/platform/login")
[ "$PLAT_PAGE" = "200" ] || fail "平台后台入口返回 HTTP $PLAT_PAGE"
ok "平台后台入口可访问"
PLAT_DENY=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$BASE/api/platform/tenants")
[ "$PLAT_DENY" = "401" ] || fail "平台接口未鉴权返回 HTTP $PLAT_DENY"
ok "平台接口要求平台登录态"

echo "== 7. MCP 端点 =="
MCP_DENY=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 -X POST "$BASE/mcp" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{}')
[ "$MCP_DENY" = "401" ] || fail "MCP 端点未鉴权返回 HTTP $MCP_DENY"
ok "MCP 端点要求专用令牌"
MCP_CONN_DENY=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$BASE/api/mcp/connections")
[ "$MCP_CONN_DENY" = "401" ] || fail "外部 MCP 连接配置接口未鉴权返回 HTTP $MCP_CONN_DENY"
ok "外部 MCP 连接配置接口要求登录态（管理员专用）"

echo
echo "全部通过：$BASE"
