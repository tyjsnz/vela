<script setup>
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { get } from '../../api.js'

const router = useRouter()
const loading = ref(false)
const all = ref([])
const keyword = ref('')
const scope = ref('default')

const scopes = [
  { value: 'default', label: '进行中' },
  { value: 'completed', label: '已完成' },
  { value: 'all', label: '全部' }
]

async function load() {
  loading.value = true
  try { all.value = await get(`/projects?scope=${scope.value}`) } finally { loading.value = false }
}
function changeScope(v) {
  scope.value = v
  load()
}

const list = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return all.value.filter(p => !kw || p.name.toLowerCase().includes(kw) || (p.code || '').toLowerCase().includes(kw))
})
const statusTag = p => {
  if (p.status === 'completed') return { text: '已完成', cls: 'green' }
  if (p.read_only) return { text: '只读', cls: 'gray' }
  if (p.overdue_tasks) return { text: `${p.overdue_tasks} 项逾期`, cls: 'red' }
  return { text: '进行中', cls: '' }
}

onMounted(load)
</script>

<template>
  <div v-loading="loading">
    <div class="m-search">
      <el-icon><Search /></el-icon>
      <input v-model="keyword" type="search" placeholder="搜索项目名称 / 编号" />
    </div>
    <div class="m-chips">
      <button v-for="s in scopes" :key="s.value" class="m-chip" :class="{ active: scope === s.value }"
              @click="changeScope(s.value)">{{ s.label }}</button>
    </div>

    <div class="m-list">
      <div v-for="p in list" :key="p.id" class="m-item tap" @click="router.push(`/project/${p.id}`)">
        <div class="m-row" style="align-items:flex-start">
          <div class="grow">
            <div class="m-ellipsis" style="font-size:14px;font-weight:650">{{ p.name }}</div>
            <div class="m-tiny" style="margin-top:3px">{{ p.code || '' }} · {{ p.owner_name || '未指派负责人' }}</div>
          </div>
          <span class="m-tag" :class="statusTag(p).cls">{{ statusTag(p).text }}</span>
        </div>
        <div class="m-row" style="margin-top:12px;gap:9px">
          <div class="m-progress"><i :style="{ width: p.progress + '%' }" /></div>
          <span style="font-size:12px;font-weight:600;color:#2f6bff;min-width:38px;text-align:right">{{ p.progress }}%</span>
        </div>
        <div class="meta">
          <span class="m-tiny">{{ p.done_tasks }}/{{ p.total_tasks }} 任务</span>
          <span v-if="p.open_issues" class="m-tag red">{{ p.open_issues }} 缺陷</span>
          <span v-if="p.days_left !== null" class="m-tiny" :style="{ color: p.days_left < 0 ? '#f56c6c' : '' }">
            {{ p.days_left < 0 ? `逾期 ${-p.days_left} 天` : `剩 ${p.days_left} 天` }}
          </span>
        </div>
      </div>
      <div v-if="!list.length && !loading" class="m-empty">
        <el-icon><FolderOpened /></el-icon>
        暂无项目
      </div>
    </div>
  </div>
</template>
