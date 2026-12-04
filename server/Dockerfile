FROM node:22-bookworm-slim

# 时区（SQLite localtime、日志时间）
ENV TZ=Asia/Shanghai \
    NODE_ENV=production

# 国内构建改用镜像源：deb.debian.org 在大陆偶尔会长时间挂起，导致镜像构建卡住
# 同时兼容 Debian 12 的 deb822（debian.sources）与旧版 sources.list
RUN set -e; \
    for f in /etc/apt/sources.list /etc/apt/sources.list.d/debian.sources; do \
      [ -f "$f" ] && sed -i 's#deb.debian.org#mirrors.aliyun.com#g; s#security.debian.org#mirrors.aliyun.com#g' "$f" || true; \
    done; \
    apt-get update \
    && apt-get install -y --no-install-recommends tzdata ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 依赖层（利用 Docker 缓存）
# better-sqlite3 自带 linux-x64 预编译文件，跳过 node-gyp 编译（无需 build 工具，节省内存）
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

# 业务代码
COPY src ./src

# 数据与上传目录（生产环境由 volume 挂载覆盖）
RUN mkdir -p /app/data /app/uploads

EXPOSE 3000
CMD ["node", "src/index.js"]
