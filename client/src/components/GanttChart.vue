<script setup>
import { ref, computed, nextTick } from 'vue'
import dayjs from 'dayjs'

const props = defineProps({
  tasks: { type: Array, default: () => [] },
  milestones: { type: Array, default: () => [] },
  projectStart: String,
  projectEnd: String,
  editable: { type: Boolean, default: false },
  height: { type: String, default: '540px' }
})
const emit = defineEmits(['edit', 'update-range'])

const ROW_H = 38
const HEAD_H = 54
const dayWidth = ref(24)
const scrollRef = ref(null)
const leftRowsRef = ref(null)

const toIdx = s => Math.floor(dayjs(s + 'T00:00:00').valueOf() / 86400000)
const toDate = i => dayjs(i * 86400000).format('YYYY-MM-DD')

const rows = computed(() => {
  const out = []
  const walk = (list, depth) => list.forEach(n => {
    out.push({ ...n, depth })
    walk(n.children || [], depth + 1)
  })
  walk(props.tasks, 0)
  return out
})

const rowIndex = computed(() => {
  const m = new Map()
  rows.value.forEach((r, i) => m.set(r.id, i))
  return m
})

/** 依赖箭头（FS）：前置任务结束 → 后继任务开始 */
const depArrows = computed(() => {
  const out = []
  for (const r of rows.value) {
    if (!r.depends_on || !rowIndex.value.has(r.depends_on)) continue
    const pi = rowIndex.value.get(r.depends_on)
    const pred = rows.value[pi]
    const ti = rowIndex.value.get(r.id)
    const x1 = (toIdx(pred.end_date) - range.value.start + 1) * dayWidth.value
    const y1 = pi * ROW_H + ROW_H / 2
    const x2 = (toIdx(r.start_date) - range.value.start) * dayWidth.value - 3
    const y2 = ti * ROW_H + ROW_H / 2
    let path
    if (x2 > x1 + 14) {
      const mid = x1 + 12
      path = `M${x1},${y1} H${mid} V${y2} H${x2}`
    } else {
      path = `M${x1},${y1} h10 V${y2} H${x2}`
    }
    out.push({ id: r.id, path, critical: !!r.critical })
  }
  return out
})

const range = computed(() => {
  const starts = rows.value.map(r => toIdx(r.start_date))
  const ends = rows.value.map(r => toIdx(r.end_date))
  if (props.projectStart) starts.push(toIdx(props.projectStart) - 3)
  if (props.projectEnd) ends.push(toIdx(props.projectEnd) + 3)
  const s = (starts.length ? Math.min(...starts) : toIdx(dayjs().format('YYYY-MM-DD'))) - 2
  const e = ends.length ? Math.max(...ends) : s + 60
  return { start: s, end: Math.max(e, s + 14) }
})

const milestoneMarkers = computed(() => (props.milestones || [])
  .filter(m => {
    const idx = toIdx(m.due_date)
    return idx >= range.value.start && idx <= range.value.end
  })
  .map(m => ({
    ...m,
    left: (toIdx(m.due_date) - range.value.start) * dayWidth.value + dayWidth.value / 2
  })))

const totalDays = computed(() => range.value.end - range.value.start + 1)
const canvasWidth = computed(() => totalDays.value * dayWidth.value)

const months = computed(() => {
  const out = []
  let cur = null
  for (let i = 0; i < totalDays.value; i++) {
    const d = dayjs((range.value.start + i) * 86400000)
    const key = d.format('YYYY-MM')
    if (!cur || cur.key !== key) {
      cur = { key, label: d.format('YYYY年M月'), left: i * dayWidth.value, days: 0 }
      out.push(cur)
    }
    cur.days++
    cur.width = cur.days * dayWidth.value
  }
  return out
})

const showDayNum = computed(() => dayWidth.value >= 17)

const days = computed(() => {
  const out = []
  for (let i = 0; i < totalDays.value; i++) {
    const d = dayjs((range.value.start + i) * 86400000)
    out.push({
      idx: i,
      num: d.date(),
      weekend: d.day() === 0 || d.day() === 6,
      left: i * dayWidth.value
    })
  }
  return out
})

/** 周末色块（合并连续日期，避免逐格渲染） */
const weekendBlocks = computed(() => {
  const blocks = []
  let start = null
  days.value.forEach((d, i) => {
    if (d.weekend && start === null) start = i
    if ((!d.weekend || i === days.value.length - 1) && start !== null) {
      const end = d.weekend && i === days.value.length - 1 ? i + 1 : i
      blocks.push({ left: start * dayWidth.value, width: (end - start) * dayWidth.value })
      start = null
    }
  })
  return blocks
})

const todayIdx = computed(() => toIdx(dayjs().format('YYYY-MM-DD')))
const todayLeft = computed(() => (todayIdx.value - range.value.start) * dayWidth.value)

function barStyle(r) {
  const dragging = drag.value && drag.value.task.id === r.id ? drag.value.preview : null
  const s = dragging ? dragging.start : r.start_date
  const e = dragging ? dragging.end : r.end_date
  const left = (toIdx(s) - range.value.start) * dayWidth.value
  const width = Math.max(6, (toIdx(e) - toIdx(s) + 1) * dayWidth.value)
  return { left: left + 'px', width: width + 'px' }
}

function barClass(r) {
  return {
    done: r.progress >= 100,
    overdue: r.overdue,
    parent: !r.is_leaf,
    critical: !!r.critical,
    dragging: drag.value?.task.id === r.id
  }
}

/** 计划基线：在原计划日期位置画细灰条（仅在基线 ≠ 当前排期时显示） */
function baselineStyle(r) {
  const s = r.baseline_start
  const e = r.baseline_end
  const left = (toIdx(s) - range.value.start) * dayWidth.value
  const width = Math.max(4, (toIdx(e) - toIdx(s) + 1) * dayWidth.value)
  return { left: left + 'px', width: width + 'px' }
}

const hasBaseline = computed(() => rows.value.some(r =>
  r.baseline_start && r.baseline_end && (r.baseline_start !== r.start_date || r.baseline_end !== r.end_date)))

/* ---------- 拖拽改期 ---------- */
const drag = ref(null)

function onPointerDown(e, task, mode) {
  if (!props.editable) return
  e.preventDefault()
  e.stopPropagation()
  drag.value = {
    task, mode, startX: e.clientX, moved: false, delta: 0,
    origStart: task.start_date, origEnd: task.end_date,
    preview: null
  }
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
}

function onPointerMove(e) {
  const d = drag.value
  if (!d) return
  const dx = e.clientX - d.startX
  if (Math.abs(dx) > 3) d.moved = true
  const delta = Math.round(dx / dayWidth.value)
  if (delta === d.delta && d.preview) return
  d.delta = delta
  let s = d.origStart
  let en = d.origEnd
  if (d.mode === 'move') {
    s = toDate(toIdx(d.origStart) + delta)
    en = toDate(toIdx(d.origEnd) + delta)
  } else if (d.mode === 'left') {
    s = toDate(Math.min(toIdx(d.origStart) + delta, toIdx(d.origEnd)))
  } else {
    en = toDate(Math.max(toIdx(d.origEnd) + delta, toIdx(d.origStart)))
  }
  d.preview = { start: s, end: en }
}

function onPointerUp() {
  const d = drag.value
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  drag.value = null
  if (d && d.moved && d.preview && (d.preview.start !== d.origStart || d.preview.end !== d.origEnd)) {
    emit('update-range', { task: d.task, start_date: d.preview.start, end_date: d.preview.end })
  } else if (d && !d.moved) {
    emit('edit', d.task)
  }
}

function zoom(delta) {
  dayWidth.value = Math.min(72, Math.max(9, dayWidth.value + delta))
}

function scrollToToday(smooth = true) {
  const el = scrollRef.value
  if (!el) return
  const x = todayLeft.value - el.clientWidth * 0.35
  el.scrollTo({ left: Math.max(0, x), behavior: smooth ? 'smooth' : 'auto' })
}

function onScroll() {
  const el = scrollRef.value
  if (el && leftRowsRef.value) leftRowsRef.value.style.transform = `translateY(${-el.scrollTop}px)`
}

defineExpose({ scrollToToday })
nextTick(() => scrollToToday(false))
</script>

<template>
  <div>
    <div class="gantt-toolbar">
      <div class="hint">
        {{ editable ? '拖动色条可调整起止日期，点击色条编辑任务' : '查看模式' }}
        · 共 {{ rows.length }} 个任务/子任务
      </div>
      <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">
        <span class="gantt-legend"><i class="lg-critical"></i>关键路径</span>
        <span class="gantt-legend"><i class="lg-dep"></i>依赖</span>
        <span v-if="hasBaseline" class="gantt-legend"><i class="lg-baseline"></i>计划基线</span>
        <span v-if="milestones.length" class="gantt-legend"><i class="lg-milestone">◆</i>里程碑</span>
        <div style="display:flex;gap:6px;align-items:center">
          <el-button size="small" @click="zoom(-4)">缩小</el-button>
          <span style="font-size:12px;color:var(--pm-text-2);min-width:52px;text-align:center">
            {{ (dayWidth / 24).toFixed(1) }}x
          </span>
          <el-button size="small" @click="zoom(4)">放大</el-button>
          <el-button size="small" type="primary" plain @click="scrollToToday()">定位今天</el-button>
        </div>
      </div>
    </div>

    <div class="gantt" :style="{ height }">
      <div class="gantt-left">
        <div class="gantt-head-left">任务名称</div>
        <div :style="{ height: `calc(${height} - ${HEAD_H}px)`, overflow: 'hidden', position: 'relative' }">
          <div ref="leftRowsRef" :style="{ willChange: 'transform' }">
            <div
              v-for="r in rows" :key="'l' + r.id"
              class="gantt-row-left"
              :style="{ paddingLeft: (12 + r.depth * 16) + 'px' }"
              @click="emit('edit', r)"
            >
              <span class="dot" :style="{ background: r.progress >= 100 ? '#34c07c' : (r.is_leaf ? '#2f6bff' : '#94a3b8') }"
                    style="width:7px;height:7px;border-radius:50%;flex-shrink:0"></span>
              <span class="name" :title="r.name">{{ r.name }}</span>
              <span v-if="r.critical" class="crit-chip" title="关键路径任务：延期将直接顺延项目完工日">关键</span>
              <span class="pct">{{ r.progress }}%</span>
            </div>
          </div>
        </div>
      </div>

      <div class="gantt-right" ref="scrollRef" @scroll="onScroll" :style="{ height }">
        <div :style="{ width: canvasWidth + 'px', position: 'relative' }">
          <div class="gantt-head-right">
            <div
              v-for="m in months" :key="m.key" class="gantt-month"
              :style="{ left: m.left + 'px', width: m.width + 'px' }"
            >{{ m.label }}</div>
            <div
              v-for="d in days" :key="'d' + d.idx" class="gantt-day"
              :class="{ wk: d.weekend }"
              :style="{ left: d.left + 'px', width: dayWidth + 'px' }"
            >{{ showDayNum || d.num === 1 ? d.num : '' }}</div>
            <div v-for="m in milestoneMarkers" :key="'ms' + m.id" class="gantt-milestone"
                 :class="{ achieved: m.status === 'achieved', overdue: m.status !== 'achieved' && m.due_date < (new Date()).toISOString().slice(0,10) }"
                 :style="{ left: m.left + 'px' }"
                 :title="`里程碑：${m.name}（${m.due_date}）${m.status === 'achieved' ? ' · 已达成' : ''}`">◆</div>
          </div>

          <div class="gantt-rows-right" :style="{ height: rows.length * ROW_H + 'px' }">
            <div
              v-for="(b, i) in weekendBlocks" :key="'w' + i"
              class="gantt-cell-weekend"
              :style="{ left: b.left + 'px', width: b.width + 'px' }"
            ></div>
            <div class="gantt-today" :style="{ left: todayLeft + 'px' }"></div>

            <!-- 依赖箭头 -->
            <svg class="gantt-deps" :width="canvasWidth" :height="rows.length * ROW_H">
              <defs>
                <marker id="gantt-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto">
                  <path d="M0,0 L6,3 L0,6 Z" fill="#b6c2d9" />
                </marker>
                <marker id="gantt-arrow-critical" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto">
                  <path d="M0,0 L6,3 L0,6 Z" fill="#f56c6c" />
                </marker>
              </defs>
              <path
                v-for="a in depArrows" :key="'dep' + a.id"
                :d="a.path" fill="none"
                :stroke="a.critical ? '#f56c6c' : '#b6c2d9'"
                :stroke-width="a.critical ? 1.6 : 1.2"
                :stroke-dasharray="a.critical ? '' : '4 3'"
                :marker-end="a.critical ? 'url(#gantt-arrow-critical)' : 'url(#gantt-arrow)'"
              />
            </svg>

            <div
              v-for="(r, ri) in rows" :key="r.id" class="gantt-row-right"
              :style="{ position: 'absolute', top: (ri * ROW_H) + 'px', left: 0, width: canvasWidth + 'px' }"
            >
              <div
                v-if="r.baseline_start && r.baseline_end && (r.baseline_start !== r.start_date || r.baseline_end !== r.end_date)"
                class="gantt-baseline"
                :style="baselineStyle(r)"
                :title="`计划基线：${r.baseline_start} ~ ${r.baseline_end}`"
              ></div>
              <div
                class="gantt-bar"
                :class="barClass(r)"
                :style="barStyle(r)"
                @pointerdown="onPointerDown($event, r, 'move')"
                :title="`${r.name}（${r.start_date} ~ ${r.end_date}）进度 ${r.progress}%` +
                  (r.critical ? `，关键路径任务（浮动 ${r.float_days} 天）` : (r.float_days != null ? `，浮动 ${r.float_days} 天` : '')) +
                  (r.dep_name ? `，前置：${r.dep_name}` : '') +
                  (r.baseline_end ? `，基线截止 ${r.baseline_end}` : '')"
              >
                <div class="fill" :style="{ width: r.progress + '%' }"></div>
                <span class="lbl">{{ r.name }}<template v-if="barStyle(r).width.replace('px','') > 90"> · {{ r.progress }}%</template></span>
                <span class="gantt-handle l" @pointerdown="onPointerDown($event, r, 'left')"></span>
                <span class="gantt-handle r" @pointerdown="onPointerDown($event, r, 'right')"></span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
