<script setup>
import { ref, computed, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { helpSections } from '../helpDoc.js'
import MarkdownView from '../components/MarkdownView.vue'

const query = ref('')
const activeId = ref(helpSections[0].id)
const rootEl = ref(null)
const sectionEls = new Map()
let observer = null
let lockUntil = 0

/** 搜索过滤：按标题或正文关键字筛选章节 */
const sections = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return helpSections
  return helpSections.filter(s =>
    s.title.toLowerCase().includes(q) || s.md.toLowerCase().includes(q)
  )
})

const quickLinks = [
  { id: 'start', label: '快速开始', icon: 'Position' },
  { id: 'tasks', label: '拆解任务', icon: 'Files' },
  { id: 'progress', label: '上报工时 / 验收', icon: 'Timer' },
  { id: 'roles', label: '角色权限', icon: 'User' }
]

const totalCount = helpSections.length

/** 点击目录平滑滚动到章节 */
function go(id) {
  const el = document.getElementById('sec-' + id)
  if (!el) return
  activeId.value = id
  lockUntil = Date.now() + 1600 // 平滑滚动期间保持点击项高亮
  el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function setSectionRef(id, el) {
  if (el) sectionEls.set(id, el)
  else sectionEls.delete(id)
}

/** 以章节卡片在可视区中的位置判断当前阅读章节 */
function onScroll() {
  if (Date.now() < lockUntil) return
  const scroller = rootEl.value?.closest('.content')
  const top = (scroller ? scroller.getBoundingClientRect().top : 0) + 130
  let current = sections.value[0]?.id || ''
  for (const s of sections.value) {
    const el = sectionEls.get(s.id)
    if (!el) continue
    if (el.getBoundingClientRect().top <= top) current = s.id
  }
  if (current) activeId.value = current
}

onMounted(() => {
  const scroller = rootEl.value?.closest('.content')
  scroller?.addEventListener('scroll', onScroll, { passive: true })
  onScroll()
})

onBeforeUnmount(() => {
  const scroller = rootEl.value?.closest('.content')
  scroller?.removeEventListener('scroll', onScroll)
  observer?.disconnect()
})

/** 搜索结果变化后，校正当前高亮章节 */
function onQueryChange() {
  nextTick(() => {
    if (!sections.value.some(s => s.id === activeId.value)) {
      activeId.value = sections.value[0]?.id || ''
    }
    onScroll()
  })
}
</script>

<template>
  <div ref="rootEl" class="help-page">
    <!-- 顶部介绍 -->
    <div class="help-hero">
      <div class="hero-text">
        <div class="hero-title">
          <el-icon :size="22"><Reading /></el-icon>
          使用文档
        </div>
        <div class="hero-desc">
          从登录到结项，覆盖任务、工时、验收、迭代、文档与权限的完整操作指南。
          <span class="hero-meta">共 {{ totalCount }} 章 · 适用 Vela v1.1</span>
        </div>
        <div class="hero-links">
          <span class="hero-link" v-for="q in quickLinks" :key="q.id" @click="go(q.id)">
            <el-icon><component :is="q.icon" /></el-icon>{{ q.label }}
          </span>
        </div>
      </div>
      <div class="hero-search">
        <el-input v-model="query" placeholder="搜索功能，如：验收 / 工时 / 权限" clearable
                  @input="onQueryChange">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <div class="hero-tip">支持按章节标题与正文关键字搜索</div>
      </div>
    </div>

    <div class="help-body">
      <!-- 目录 -->
      <aside class="help-toc">
        <div class="toc-title">目录</div>
        <nav>
          <a v-for="s in sections" :key="s.id" class="toc-item"
             :class="{ active: activeId === s.id }" @click.prevent="go(s.id)">
            <el-icon><component :is="s.icon" /></el-icon>
            <span>{{ s.title }}</span>
          </a>
          <div v-if="!sections.length" class="toc-empty">没有匹配的章节</div>
        </nav>
        <div class="toc-foot">
          <el-icon><InfoFilled /></el-icon>
          疑问？联系项目管理员
        </div>
      </aside>

      <!-- 正文 -->
      <div class="help-main">
        <section v-for="s in sections" :key="s.id" :id="'sec-' + s.id"
                 :ref="el => setSectionRef(s.id, el)" class="help-sec card">
          <div class="sec-head">
            <span class="sec-icon"><el-icon><component :is="s.icon" /></el-icon></span>
            <h2>{{ s.title }}</h2>
          </div>
          <MarkdownView :content="s.md" />
        </section>
        <div v-if="!sections.length" class="help-empty card">
          没有找到与「{{ query }}」相关的内容，试试其他关键字。
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.help-page { max-width: 1180px; }

/* 顶部介绍 */
.help-hero {
  display: flex; align-items: center; justify-content: space-between; gap: 24px;
  background: linear-gradient(120deg, #eef3ff 0%, #f7f9ff 55%, #eefbf6 100%);
  border: 1px solid #e3ebfb; border-radius: 12px;
  padding: 20px 24px; margin-bottom: 16px;
}
.hero-title { display: flex; align-items: center; gap: 8px; font-size: 20px; font-weight: 700; color: #1f2d3d; }
.hero-title .el-icon { color: var(--pm-primary); }
.hero-desc { font-size: 13px; color: #5a6478; margin-top: 7px; line-height: 1.7; }
.hero-meta { color: #9aa5b8; font-size: 12px; margin-left: 6px; }
.hero-links { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.hero-link {
  display: inline-flex; align-items: center; gap: 5px; cursor: pointer;
  font-size: 12.5px; color: #2f5fd0; background: #fff; border: 1px solid #dbe5fb;
  border-radius: 999px; padding: 5px 12px; transition: all .18s;
}
.hero-link:hover { background: var(--pm-primary); border-color: var(--pm-primary); color: #fff; box-shadow: 0 3px 10px rgba(47,107,255,.28); }
.hero-search { width: 280px; flex-shrink: 0; }
.hero-tip { font-size: 11.5px; color: #9aa5b8; margin-top: 6px; }

/* 主体两栏 */
.help-body { display: flex; gap: 18px; align-items: flex-start; }
.help-toc {
  width: 208px; flex-shrink: 0; position: sticky; top: 0;
  background: #fff; border: 1px solid var(--pm-border); border-radius: 12px;
  padding: 14px 10px 10px; box-shadow: 0 1px 3px rgba(31,45,61,.04);
}
.toc-title { font-size: 12px; font-weight: 600; color: #9aa5b8; letter-spacing: .5px; padding: 0 10px 8px; }
.toc-item {
  display: flex; align-items: center; gap: 8px; cursor: pointer;
  padding: 7px 10px; border-radius: 8px; font-size: 13px; color: #4a5568;
  line-height: 1.35; transition: background .15s, color .15s;
}
.toc-item + .toc-item { margin-top: 1px; }
.toc-item:hover { background: #f4f7ff; color: var(--pm-primary); }
.toc-item.active { background: #eef3ff; color: var(--pm-primary); font-weight: 600; }
.toc-item .el-icon { flex-shrink: 0; font-size: 14px; }
.toc-empty { font-size: 12px; color: #b8c1d1; padding: 10px; }
.toc-foot {
  display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: #9aa5b8;
  border-top: 1px dashed #eef0f5; margin-top: 10px; padding: 10px 10px 2px;
}

/* 章节卡片 */
.help-main { flex: 1; min-width: 0; }
.help-sec { scroll-margin-top: 12px; padding: 20px 24px 16px; }
.help-sec + .help-sec { margin-top: 14px; }
.sec-head { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
.sec-head h2 { font-size: 17px; font-weight: 650; color: #1f2d3d; margin: 0; }
.sec-icon {
  width: 30px; height: 30px; border-radius: 9px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  background: #eef3ff; color: var(--pm-primary); font-size: 15px;
}
.help-empty { text-align: center; color: #9aa5b8; font-size: 13px; padding: 36px; }

/* 文档正文排版微调 */
.help-sec :deep(.markdown-body h3) { color: #2c3646; margin-top: 18px; }
.help-sec :deep(.markdown-body table) { background: #fff; }
.help-sec :deep(.markdown-body blockquote) { border-radius: 0 6px 6px 0; }

@media (max-width: 980px) {
  .help-hero { flex-direction: column; align-items: stretch; }
  .hero-search { width: 100%; }
  .help-toc { display: none; }
}
</style>
