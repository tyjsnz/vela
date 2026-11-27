# 参与贡献 Vela

感谢你愿意让 Vela 变得更好！本文说明本地开发、提交规范和测试方式。

## 本地开发

```bash
npm run install:all   # 安装前后端依赖
npm run seed          # 初始化演示数据（会清空本地业务数据）
npm run dev           # 同时启动前后端
```

- 前端：<http://localhost:5173>
- 后端 API：<http://localhost:3000>
- 平台后台：<http://localhost:5173/platform/login>
- 企业专属入口：<http://localhost:5173/e/default/login>

生产构建：`npm run build`，产物位于 `client/dist`。

## 分支与提交

- 从 `main` 切出功能分支：`feat/xxx`、`fix/xxx`、`docs/xxx`
- 提交信息使用约定式前缀：`feat:` / `fix:` / `docs:` / `chore:` / `test:`
- 一个 PR 只做一件事，描述清楚背景、改动和验证方式
- 不要提交 `.env`、`*.db`、`server/data/`、`server/uploads/` 或任何密钥

## 测试

```bash
cd server && for f in $(find src -name '*.js'); do node --check "$f"; done
npm run build
```

涉及 API 改动时，请说明手动验证过的接口与权限边界（尤其是租户隔离与平台/企业权限分离）。

## PR 检查清单

- [ ] 通过前端构建与后端语法检查
- [ ] 新增功能有对应的文档或注释
- [ ] 未引入敏感信息、生产地址或真实账号
- [ ] 权限与租户隔离相关改动已验证

## 行为准则

参与本项目即表示同意遵守 [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)。
