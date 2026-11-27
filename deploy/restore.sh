#!/usr/bin/env bash
# 项目管理系统 · 数据恢复（服务器执行）
# 用法：
#   ./deploy/restore.sh /www/backup/vela/vela-YYYYMMDD_HHMMSS.db [uploads-xxx.tar.gz]
set -euo pipefail

DIR="${PM_DIR:-/www/wwwroot/vela}"
DB_FILE="${1:-}"
UPLOAD_FILE="${2:-}"

[ -n "$DB_FILE" ] || { echo "用法: $0 <数据库备份.db> [uploads备份.tar.gz]"; exit 1; }
[ -f "$DB_FILE" ] || { echo "备份文件不存在: $DB_FILE"; exit 1; }
if [ -n "$UPLOAD_FILE" ] && [ ! -f "$UPLOAD_FILE" ]; then echo "附件备份不存在: $UPLOAD_FILE"; exit 1; fi

echo "即将恢复："
echo "  数据库: $DB_FILE"
[ -n "$UPLOAD_FILE" ] && echo "  附件:   $UPLOAD_FILE"
echo "  目标:   $DIR"
echo
read -r -p "恢复会覆盖当前数据，输入 yes 继续: " CONFIRM
[ "$CONFIRM" = "yes" ] || { echo "已取消"; exit 1; }

cd "$DIR"
STAMP="$(date +%Y%m%d_%H%M%S)"
echo "==> 1/5 停止后端容器"
docker compose stop pm-server >/dev/null 2>&1 || true

echo "==> 2/5 备份当前数据（回滚用）"
mkdir -p /www/backup/vela
[ -f server/data/pm.db ] && cp server/data/pm.db "/www/backup/vela/pre-restore-$STAMP.db" || true

echo "==> 3/5 恢复数据库与附件"
cp "$DB_FILE" server/data/pm.db
rm -f server/data/pm.db-wal server/data/pm.db-shm
if [ -n "$UPLOAD_FILE" ]; then
  rm -rf server/uploads
  mkdir -p server/uploads
  tar -xzf "$UPLOAD_FILE" -C server
fi

echo "==> 4/5 启动后端容器"
docker compose up -d pm-server >/dev/null

echo "==> 5/5 健康检查"
for i in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:3100/api/health >/dev/null 2>&1; then
    echo "恢复完成: $(date '+%F %T')"
    curl -s http://127.0.0.1:3100/api/health; echo
    exit 0
  fi
  sleep 1
done
echo "❌ 健康检查失败，请查看 docker compose logs"
exit 1
