import express from 'express'
import cors from 'cors'
import db from './db.js'
import authRoutes from './routes/auth.js'
import userRoutes from './routes/users.js'
import projectRoutes from './routes/projects.js'
import taskRoutes from './routes/tasks.js'
import meRoutes from './routes/me.js'
import notificationRoutes from './routes/notifications.js'
import documentRoutes from './routes/documents.js'
import auditRoutes from './routes/audit.js'
import aiRoutes from './routes/ai.js'
import searchRoutes from './routes/search.js'
import workbenchRoutes from './routes/workbench.js'
import viewRoutes from './routes/views.js'
import statusFlowRoutes from './routes/task-status-flow.js'
import taskIoRoutes from './routes/task-io.js'
import milestoneRoutes from './routes/milestones.js'
import contributionRoutes from './routes/contribution.js'
import requirementRoutes from './routes/requirements.js'
import templateRoutes from './routes/templates.js'
import pmoRoutes from './routes/pmo.js'
import jobRoutes from './routes/jobs.js'
import imRoutes from './routes/im.js'
import systemRoutes from './routes/system.js'
import mcpTokenRoutes from './routes/mcp-tokens.js'
import mcpConnectionRoutes from './routes/mcp-connections.js'
import { mcpAuth, mcpHandler } from './mcp/server.js'
import platformRoutes from './routes/platform.js'
import platformAuthRoutes from './routes/platform-auth.js'
import { startScheduler } from './jobs.js'

const app = express()
app.locals.db = db
// 位于宝塔 Nginx 反向代理之后，使用 X-Forwarded-For 识别真实 IP（登录限流依赖）
app.set('trust proxy', 1)
app.use(cors())
app.use(express.json({ limit: '1mb' }))

app.get('/api/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }))
app.use('/api/auth', authRoutes)
// 平台后台使用独立账号，必须先于其它 /api 挂载点登记，避免被企业鉴权中间件拦截
app.use('/api/platform/auth', platformAuthRoutes)
app.use('/api/platform', platformRoutes)
app.use('/api/users', userRoutes)
app.use('/api/projects', projectRoutes)
app.use('/api', taskRoutes)
app.use('/api/me', meRoutes)
app.use('/api/notifications', notificationRoutes)
app.use('/api', documentRoutes)
app.use('/api/audit', auditRoutes)
app.use('/api/ai', aiRoutes)
app.use('/api/search', searchRoutes)
app.use('/api/workbench', workbenchRoutes)
app.use('/api', viewRoutes)
app.use('/api', statusFlowRoutes)
app.use('/api', taskIoRoutes)
app.use('/api', milestoneRoutes)
app.use('/api', contributionRoutes)
app.use('/api', requirementRoutes)
app.use('/api', templateRoutes)
app.use('/api/pmo', pmoRoutes)
app.use('/api/jobs', jobRoutes)
app.use('/api/im', imRoutes)
app.use('/api/system', systemRoutes)
app.use('/api/mcp/connections', mcpConnectionRoutes)
app.use('/api/mcp', mcpTokenRoutes)

// MCP Streamable HTTP 单端点：与业务 /api 分离，使用专用 Token 鉴权
app.all('/mcp', mcpAuth(db), mcpHandler(db))

app.use((req, res) => res.status(404).json({ message: '接口不存在' }))
app.use((err, req, res, next) => {
  console.error(err)
  res.status(500).json({ message: err.message || '服务器内部错误' })
})

const PORT = process.env.PORT || 3000
startScheduler(db)
app.listen(PORT, () => {
  console.log(`[vela-server] 已启动: http://localhost:${PORT}`)
})
