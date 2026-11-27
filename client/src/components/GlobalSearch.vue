<script setup>
import { ref, watch, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { get } from '../api.js'

const props = defineProps({ modelValue: Boolean })
const emit = defineEmits(['update:modelValue'])
const router = useRouter()
const q = ref('')
const loading = ref(false)
const data = ref(null)
const inputRef = ref(null)
let timer = null

const open = ref(props.modelValue)
watch(() => props.modelValue, v => {
  open.value = v
  if (v) nextTick(() => inputRef.value?.focus?.())
})
watch(open, v => emit('update:modelValue', v))

function reset() {
  q.value = ''
  data.value = null
  loading.value = false
}

function onInput() {
  clearTimeout(timer)
  const text = q.value.trim()
  if (!text) { data.value = null; loading.value = false; return }
  loading.value = true
  timer = setTimeout(async () => {
    try {
      data.value = await get('/search?q=' + encodeURIComponent(text))
    } catch {
      data.value = { projects: [], tasks: [], documents: [], issues: [], total: 0 }
    } finally {
      loading.value = false
    }
  }, 250)
}

function go(path) {
  open.value = false
  router.push(path)
}
function goProject(p) { go(`/project/${p.id}`) }
function goTask(t) { go({ path: `/project/${t.project_id}`, query: { tab: 'tasks', task: String(t.id) } }) }
function goDoc(d) { go({ path: `/project/${d.project_id}`, query: { tab: 'documents' } }) }
function goIssue(i) { go({ path: `/project/${i.project_id}`, query: { tab: 'tasks', task: String(i.task_id) } }) }

const STATUS = { todo: '未开始', in_progress: '进行中', blocked: '受阻', paused: '暂停', done: '已完成' }
</script>

<template>
  <el-dialog v-model="open" title="全局搜索" width="700px" class="global-search" @closed="reset">
    <el-input ref="inputRef" v-model="q" size="large" clearable
              placeholder="搜索项目、任务、文档或问题…" @input="onInput" />
    <div class="results" v-loading="loading">
      <div v-if="!q.trim()" class="hint-block">
        输入关键词开始搜索，支持：
        <span class="chip">项目名称 / 编号</span>
        <span class="chip">任务名称 / 说明</span>
        <span class="chip">文档标题</span>
        <span class="chip">问题内容</span>
      </div>
      <template v-else-if="data">
        <div v-if="!data.total" class="empty-block">没有找到与「{{ q }}」相关的内容</div>
        <template v-else>
          <section v-if="data.projects.length" class="group">
            <div class="group-title"><el-icon><FolderOpened /></el-icon>项目</div>
            <div v-for="p in data.projects" :key="'p' + p.id" class="item" @click="goProject(p)">
              <div class="item-main">
                <div class="item-title">{{ p.name }}</div>
                <div class="item-sub">{{ p.code || '无编号' }} · {{ p.visibility === 'private' ? '私有' : '公开' }}</div>
              </div>
              <el-icon><ArrowRight /></el-icon>
            </div>
          </section>
          <section v-if="data.tasks.length" class="group">
            <div class="group-title"><el-icon><Tickets /></el-icon>任务</div>
            <div v-for="t in data.tasks" :key="'t' + t.id" class="item" @click="goTask(t)">
              <div class="item-main">
                <div class="item-title">{{ t.name }}</div>
                <div class="item-sub">{{ t.project_name }} · {{ STATUS[t.status] || t.status }} · 进度 {{ t.progress }}% · {{ t.owner_name || '未指派' }}</div>
              </div>
              <el-icon><ArrowRight /></el-icon>
            </div>
          </section>
          <section v-if="data.documents.length" class="group">
            <div class="group-title"><el-icon><Document /></el-icon>文档</div>
            <div v-for="d in data.documents" :key="'d' + d.id" class="item" @click="goDoc(d)">
              <div class="item-main">
                <div class="item-title">{{ d.title }}</div>
                <div class="item-sub">{{ d.project_name }} · {{ (d.updated_at || '').slice(0, 10) }}</div>
              </div>
              <el-icon><ArrowRight /></el-icon>
            </div>
          </section>
          <section v-if="data.issues.length" class="group">
            <div class="group-title"><el-icon><ChatDotRound /></el-icon>问题</div>
            <div v-for="i in data.issues" :key="'i' + i.id" class="item" @click="goIssue(i)">
              <div class="item-main">
                <div class="item-title">{{ i.content }}</div>
                <div class="item-sub">{{ i.project_name }} · {{ i.task_name }} · {{ i.status === 'open' ? '待解决' : '已解决' }}</div>
              </div>
              <el-icon><ArrowRight /></el-icon>
            </div>
          </section>
        </template>
      </template>
    </div>
  </el-dialog>
</template>

<style scoped>
.results { margin-top: 12px; min-height: 120px; max-height: 60vh; overflow: auto; }
.hint-block { font-size: 12.5px; color: #9aa5b8; line-height: 2; padding: 10px 2px; }
.chip { display: inline-block; background: #f4f7ff; border: 1px solid #e3ebfb; color: #5a6b8c; border-radius: 999px; padding: 1px 9px; margin: 0 4px; font-size: 11.5px; }
.empty-block { text-align: center; color: #9aa5b8; font-size: 13px; padding: 36px 0; }
.group + .group { margin-top: 14px; }
.group-title { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; color: #6b778c; margin-bottom: 6px; padding-left: 2px; }
.item { display: flex; align-items: center; gap: 10px; padding: 9px 10px; border-radius: 8px; cursor: pointer; }
.item:hover { background: #f6f9ff; }
.item-main { min-width: 0; flex: 1; }
.item-title { font-size: 13px; color: #1f2d3d; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.item-sub { font-size: 11.5px; color: #9aa5b8; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.item .el-icon { color: #c0c8d6; flex-shrink: 0; }
</style>
