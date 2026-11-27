#!/usr/bin/env bash
# 项目管理系统 · 每日备份（服务器 crontab 调用）
# 备份 SQLite 数据库与上传文件，保留最近 14 天
set -euo pipefail

DIR="${PM_DIR:-/www/wwwroot/vela}"
BACKUP_DIR="${VELA_BACKUP_DIR:-/www/backup/vela}"
KEEP_DAYS="${PM_KEEP_DAYS:-14}"
STAMP="$(date +%Y%m%d_%H%M%S)"

mkdir -p "$BACKUP_DIR"
cd "$DIR"

# 用 sqlite 在线备份，避免直接拷贝正在写入的 db
if [ -f server/data/pm.db ]; then
  docker compose exec -T pm-server node -e "
    const Database = require('better-sqlite3');
    const db = new Database('data/pm.db', { readonly: true });
    db.backup('/tmp/vela-$STAMP.db').then(() => db.close());
  " >/dev/null 2>&1 || cp server/data/pm.db "$BACKUP_DIR/vela-$STAMP.db"
  docker cp "pm-server:/tmp/vela-$STAMP.db" "$BACKUP_DIR/vela-$STAMP.db" >/dev/null 2>&1 || true
  docker compose exec -T pm-server rm -f "/tmp/vela-$STAMP.db" >/dev/null 2>&1 || true
fi

tar -czf "$BACKUP_DIR/uploads-$STAMP.tar.gz" -C "$DIR/server" uploads 2>/dev/null || true

find "$BACKUP_DIR" -type f -mtime +"$KEEP_DAYS" -delete
echo "[vela-backup] $(date '+%F %T') 备份完成：$BACKUP_DIR"
