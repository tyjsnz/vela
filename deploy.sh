#!/usr/bin/env bash
# 项目管理系统 · 一键发布脚本（本地执行）
# 用法：
#   ./deploy.sh              # 构建前端 + 同步代码 + 重建容器
#   ./deploy.sh --no-build   # 跳过前端构建（仅同步已构建产物）
#   ./deploy.sh --seed       # 首次部署时初始化演示数据（会清空现有数据，谨慎）
set -euo pipefail

HOST="${DEPLOY_HOST:-root@YOUR_SERVER_IP}"
KEY="${DEPLOY_KEY:-$HOME/.ssh/vela_deploy}"
DIR="${DEPLOY_DIR:-/www/wwwroot/vela}"
SSH_OPTS=(-i "$KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=15)

NO_BUILD=0
SEED=0
for arg in "$@"; do
  case "$arg" in
    --no-build) NO_BUILD=1 ;;
    --seed) SEED=1 ;;
    *) echo "未知参数: $arg"; exit 1 ;;
  esac
done

cd "$(dirname "$0")"
echo "==> 目标服务器: $HOST:$DIR"

if [ "$NO_BUILD" = "0" ]; then
  echo "==> [1/4] 构建前端"
  (cd client && npm run build)
else
  echo "==> [1/4] 跳过前端构建"
fi

echo "==> [2/4] 同步代码（保留 data / uploads / .env）"
rsync -az --delete \
  --exclude node_modules --exclude data --exclude uploads --exclude '*.log' --exclude .env \
  server/ "$HOST:$DIR/server/"
rsync -az docker-compose.yml "$HOST:$DIR/"
rsync -az deploy/ "$HOST:$DIR/deploy/"
rsync -az --delete client/dist/ "$HOST:$DIR/client/dist/"

echo "==> [3/4] 重建并启动后端容器"
ssh "${SSH_OPTS[@]}" "$HOST" "cd $DIR && docker compose up -d --build"

if [ "$SEED" = "1" ]; then
  echo "==> 初始化演示数据（会清空现有业务数据）"
  ssh "${SSH_OPTS[@]}" "$HOST" "cd $DIR && docker compose exec -T pm-server node src/seed.js"
fi

echo "==> [4/4] 检查服务健康状态"
ssh "${SSH_OPTS[@]}" "$HOST" "cd $DIR && docker compose ps && nginx -t >/dev/null && nginx -s reload"
sleep 2
curl -fsS https://vela.example.com/api/health && echo
echo "==> 发布完成: https://vela.example.com"
