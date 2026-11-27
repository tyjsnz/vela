const SYSTEM_PROMPT = `你是资深项目管理顾问，熟悉瀑布、敏捷与混合项目管理，擅长进度、范围、成本、质量、资源与风险管理。
你会收到一个项目的结构化快照。请遵守：
1. 只依据快照数据，不得编造任务、风险、数字或人员；数据不足时要明确说明。
2. 区分“事实”与“建议”；建议必须具体、可执行、可验证，并尽量引用快照中的任务名/风险名作为证据。
3. 不评价个人绩效，不做人事结论；涉及个人时只讨论任务与资源安排。
4. 使用简体中文，只输出一个 JSON 对象，不要 Markdown、不要代码围栏。`

const SCHEMA_HINT = `请严格按以下 JSON 结构输出：
{
  "summary": "80 字以内的整体判断",
  "health": { "score": 0-100 的整数, "level": "健康|关注|风险", "reasons": ["依据1", "依据2"] },
  "dimensions": [
    { "key": "schedule|scope|cost|quality|resource|risk", "label": "进度|范围|成本|质量|资源|风险", "status": "good|warn|risk", "finding": "事实描述", "advice": "建议" }
  ],
  "actions": [
    { "priority": "P0|P1|P2", "title": "行动标题", "detail": "具体做法", "owner_role": "项目负责人|任务负责人|测试负责人|...", "due_hint": "建议完成时间", "evidence": "引用的任务/风险名称" }
  ],
  "next_steps": ["下阶段建议1", "下阶段建议2"],
  "risks": ["需要持续关注的风险1"]
}
要求：dimensions 覆盖 6 个维度；actions 3～5 条，按优先级排序；不要输出 schema 之外的字段。`

export function normalizeResult(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {}
  const str = v => String(v ?? '').trim()
  const dims = Array.isArray(obj.dimensions) ? obj.dimensions.slice(0, 6).map(d => ({
    key: str(d.key).slice(0, 20),
    label: str(d.label).slice(0, 10),
    status: ['good', 'warn', 'risk'].includes(d.status) ? d.status : 'warn',
    finding: str(d.finding).slice(0, 600),
    advice: str(d.advice).slice(0, 600)
  })) : []
  const actions = Array.isArray(obj.actions) ? obj.actions.slice(0, 8).map((a, i) => ({
    priority: ['P0', 'P1', 'P2'].includes(a.priority) ? a.priority : (i === 0 ? 'P0' : 'P1'),
    title: str(a.title).slice(0, 100),
    detail: str(a.detail).slice(0, 800),
    owner_role: str(a.owner_role).slice(0, 30),
    due_hint: str(a.due_hint).slice(0, 50),
    evidence: str(a.evidence).slice(0, 200)
  })).filter(a => a.title) : []
  return {
    summary: str(obj.summary).slice(0, 500) || '本次分析未返回摘要。',
    health: {
      score: Math.max(0, Math.min(100, Number(obj.health?.score) || 0)),
      level: ['健康', '关注', '风险'].includes(obj.health?.level) ? obj.health.level : '关注',
      reasons: Array.isArray(obj.health?.reasons) ? obj.health.reasons.slice(0, 5).map(x => str(x).slice(0, 200)) : []
    },
    dimensions: dims,
    actions,
    next_steps: Array.isArray(obj.next_steps) ? obj.next_steps.slice(0, 6).map(x => str(x).slice(0, 300)) : [],
    risks: Array.isArray(obj.risks) ? obj.risks.slice(0, 6).map(x => str(x).slice(0, 300)) : []
  }
}

function parseJsonContent(content) {
  let text = String(content || '').trim()
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) text = text.slice(start, end + 1)
  return JSON.parse(text)
}

function endpoint(baseUrl, path) {
  return String(baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '') + path
}

/** 调用 DeepSeek Chat Completions，返回结构化分析 */
export async function callDeepseek({ baseUrl, apiKey, model, snapshot, timeoutMs = 60000 }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const started = Date.now()
  try {
    const res = await fetch(endpoint(baseUrl, '/chat/completions'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: model || 'deepseek-chat',
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `项目快照（JSON）：\n${JSON.stringify(snapshot)}\n\n${SCHEMA_HINT}` }
        ],
        temperature: 0.2,
        max_tokens: 2200,
        stream: false,
        // deepseek-reasoner 不支持 response_format，仍通过提示词约束 JSON
        ...(model === 'deepseek-reasoner' ? {} : { response_format: { type: 'json_object' } })
      }),
      signal: controller.signal
    })
    const data = await res.json().catch(() => null)
    if (!res.ok) {
      const msg = data?.error?.message || data?.message || `DeepSeek 接口返回 ${res.status}`
      throw new Error(msg)
    }
    const content = data?.choices?.[0]?.message?.content
    if (!content) throw new Error('DeepSeek 未返回分析内容')
    const parsed = normalizeResult(parseJsonContent(content))
    if (!parsed.actions.length) throw new Error('AI 返回内容缺少可执行建议，请重试')
    return {
      result: parsed,
      usage: {
        prompt_tokens: data.usage?.prompt_tokens || 0,
        completion_tokens: data.usage?.completion_tokens || 0,
        total_tokens: data.usage?.total_tokens || 0
      },
      duration_ms: Date.now() - started,
      model: data.model || model
    }
  } finally {
    clearTimeout(timer)
  }
}

/** 测试连接：优先 /models，失败则发一条最小对话 */
export async function testDeepseek({ baseUrl, apiKey, model }) {
  const started = Date.now()
  try {
    const r = await fetch(endpoint(baseUrl, '/models'), {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15000)
    })
    if (r.ok) {
      const data = await r.json().catch(() => null)
      return { ok: true, latency_ms: Date.now() - started, models: (data?.data || []).map(m => m.id).slice(0, 20) }
    }
  } catch { /* 继续尝试 chat */ }
  const r = await fetch(endpoint(baseUrl, '/chat/completions'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: model || 'deepseek-chat',
      messages: [{ role: 'user', content: '只回复 OK' }],
      max_tokens: 5,
      stream: false
    }),
    signal: AbortSignal.timeout(20000)
  })
  const data = await r.json().catch(() => null)
  if (!r.ok) throw new Error(data?.error?.message || `连接失败（HTTP ${r.status}）`)
  return { ok: true, latency_ms: Date.now() - started, models: [] }
}

/** 本地 Mock：用于自动化测试与无 Key 演示 */
export function mockAnalysis(snapshot, meta) {
  const overdue = snapshot.overdue_tasks || []
  const active = snapshot.active_tasks || []
  const risks = snapshot.risks || []
  const firstTask = overdue[0]?.name || active[0]?.name || '当前任务'
  const firstRisk = risks[0]?.title
  const actions = [
    {
      priority: 'P0',
      title: overdue.length ? `优先处理逾期任务「${firstTask}」` : '盯紧关键路径任务',
      detail: overdue.length
        ? `与任务负责人确认剩余工作量，拆分阻塞项，必要时调整排期或增加人手；完成后立即更新工时与状态。`
        : `对关键路径任务建立每日同步机制，确保排期不出现新的偏差。`,
      owner_role: '项目负责人',
      due_hint: '3 天内',
      evidence: overdue.length ? `逾期 ${overdue.length} 项，最严重「${firstTask}」逾期 ${overdue[0].days_overdue} 天` : `进行中任务 ${active.length} 项`
    },
    {
      priority: 'P1',
      title: '压缩待验收任务的在途时间',
      detail: `梳理待验收任务，安排验收人集中评审，避免“已完成但未关闭”持续占用进度。`,
      owner_role: '项目负责人',
      due_hint: '本周内',
      evidence: `待验收 ${snapshot.counts?.pending_review || 0} 项`
    },
    {
      priority: firstRisk ? 'P1' : 'P2',
      title: firstRisk ? `落实高风险「${firstRisk}」的缓解措施` : '保持风险登记册更新',
      detail: firstRisk
        ? '明确风险负责人、触发条件与缓解动作，并在周报中跟踪变化。'
        : '每周例会复核风险概率与影响，新增风险及时登记。',
      owner_role: '项目负责人',
      due_hint: '本周内',
      evidence: firstRisk ? `风险分 ${risks[0].score}` : '暂无高风险'
    }
  ]
  return {
    result: {
      summary: `项目当前进度 ${snapshot.project?.progress ?? 0}%，健康度 ${snapshot.health?.score ?? '—'}，逾期任务 ${overdue.length} 项。建议先处理逾期与关键路径，再压缩验收周期。`,
      health: {
        score: snapshot.health?.score ?? 70,
        level: overdue.length >= 3 ? '风险' : (overdue.length ? '关注' : '健康'),
        reasons: [
          `逾期任务 ${overdue.length} 项`,
          `待验收 ${snapshot.counts?.pending_review ?? 0} 项`,
          `高风险 ${snapshot.counts?.high_risks ?? 0} 项`
        ]
      },
      dimensions: [
        { key: 'schedule', label: '进度', status: overdue.length ? 'risk' : 'good', finding: `当前进度 ${snapshot.project?.progress ?? 0}%，逾期 ${overdue.length} 项`, advice: '优先处理逾期任务，校准剩余排期' },
        { key: 'scope', label: '范围', status: 'good', finding: `任务 ${snapshot.counts?.tasks ?? 0} 项，叶子任务 ${snapshot.counts?.leaves ?? 0} 项`, advice: '变更需求需同步评估工期与工时' },
        { key: 'cost', label: '成本', status: meta?.include_cost ? 'warn' : 'good', finding: meta?.include_cost ? '已按授权纳入成本数据' : '本次分析未包含成本金额', advice: '关注工时消耗与预估偏差' },
        { key: 'quality', label: '质量', status: (snapshot.counts?.open_issues || 0) ? 'warn' : 'good', finding: `未解决问题 ${snapshot.counts?.open_issues ?? 0} 个`, advice: '验收前集中清理阻塞性问题' },
        { key: 'resource', label: '资源', status: (snapshot.workload || []).some(w => w.utilization > 90) ? 'warn' : 'good', finding: '按未来 10 个工作日容量估算负载', advice: '负载过高时调整指派或排期' },
        { key: 'risk', label: '风险', status: (snapshot.counts?.high_risks || 0) ? 'risk' : 'good', finding: `开放风险 ${snapshot.counts?.open_risks ?? 0} 个，高风险 ${snapshot.counts?.high_risks ?? 0} 个`, advice: '高风险必须有明确负责人和截止日' }
      ],
      actions,
      next_steps: ['每周复盘逾期与关键路径任务', '对待验收任务安排集中评审', '更新风险登记册并同步周报'],
      risks: firstRisk ? [`「${firstRisk}」仍是当前最高风险`] : ['当前无高优先级风险，但需持续关注排期偏差']
    },
    usage: { prompt_tokens: 1200, completion_tokens: 600, total_tokens: 1800 },
    duration_ms: 800,
    model: 'mock-deepseek',
    mock: true
  }
}
