<script setup>
import { ref, computed, onMounted, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { get, post, put, del, upload, downloadFile, downloadBlob } from '../api.js'
import { store } from '../store.js'
import MarkdownView from './MarkdownView.vue'

const props = defineProps({
  project: { type: Object, required: true },
  tasks: { type: Array, default: () => [] },
  users: { type: Array, default: () => [] },
  canEdit: { type: Boolean, default: false },
  writable: { type: Boolean, default: false }
})

const CATEGORIES = {
  requirement: '需求', design: '设计', technical: '技术', test: '测试',
  meeting: '会议', acceptance: '验收', contract: '合同', plan: '计划',
  'task-attachment': '任务附件', overview: '项目概况', other: '其他'
}

const folders = ref([])
const docs = ref([])
const overview = ref(null)
const loading = ref(false)
const folderId = ref(null)         // null=全部, 'none'=未分类
const category = ref('')
const keyword = ref('')

const fileInput = ref(null)
const versionInputRef = ref(null)
const pendingFile = ref(null)
const preview = ref({ show: false, title: '', kind: 'markdown', content: '', url: '' })
const history = ref({ show: false, doc: null, versions: [] })
const saving = ref(false)

const createDialog = ref(false)
const createMode = ref('file')
const createForm = ref({})

const editDialog = ref(false)
const editForm = ref({})

const versionDialog = ref(false)
const versionForm = ref({})
const versionFile = ref(null)

const overviewDialog = ref(false)
const overviewForm = ref({ content: '', change_note: '' })

const folderDialog = ref(false)
const folderName = ref('')

const categoryOptions = computed(() => Object.fromEntries(Object.entries(CATEGORIES).filter(([k]) => !['overview'].includes(k))))

const taskOptions = computed(() => {
  const out = []
  const walk = (list, depth) => list.forEach(n => {
    out.push({ id: n.id, label: '　'.repeat(depth) + (depth ? '└ ' : '') + n.name })
    walk(n.children || [], depth + 1)
  })
  walk(props.tasks)
  return out
})

const filteredDocs = computed(() => docs.value)

const fmtSize = n => {
  if (n == null) return ''
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
  return (n / 1024 / 1024).toFixed(1) + ' MB'
}
const fmtTime = t => (t || '').slice(0, 16)
const isImage = d => /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(d.file_name || d.title || '')
const isPdf = d => /\.pdf$/i.test(d.file_name || '')
const isMarkdown = d => d.doc_type === 'markdown'
const canManageDoc = d => props.canEdit || d.created_by === store.user?.id || d.owner_id === store.user?.id

async function loadAll() {
  loading.value = true
  try {
    await Promise.all([loadFolders(), loadDocs(), loadOverview()])
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    loading.value = false
  }
}

async function loadFolders() {
  folders.value = await get(`/projects/${props.project.id}/document-folders`)
}

async function loadDocs() {
  const params = new URLSearchParams()
  if (folderId.value === 'none') params.set('folder_id', '0')
  else if (folderId.value) params.set('folder_id', folderId.value)
  if (category.value) params.set('category', category.value)
  if (keyword.value.trim()) params.set('q', keyword.value.trim())
  const qs = params.toString()
  const rows = await get(`/projects/${props.project.id}/documents${qs ? '?' + qs : ''}`)
  docs.value = folderId.value === 'none' ? rows.filter(d => !d.folder_id) : rows
}

async function loadOverview() {
  overview.value = await get(`/projects/${props.project.id}/overview`)
}

function selectFolder(id) {
  folderId.value = id
  loadDocs()
}

watch(category, loadDocs)
let searchTimer = null
watch(keyword, () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(loadDocs, 300)
})

/* ---------------- 新建文档 ---------------- */
function pickUpload() {
  if (!props.writable) return
  createMode.value = 'file'
  pendingFile.value = null
  createForm.value = {
    title: '', category: 'other',
    folder_id: typeof folderId.value === 'number' ? folderId.value : null,
    task_id: null, description: '', change_note: '初始版本', content: ''
  }
  createDialog.value = true
  setTimeout(() => fileInput.value?.click(), 50)
}

function openMarkdownCreate() {
  if (!props.writable) return
  createMode.value = 'markdown'
  pendingFile.value = null
  createForm.value = {
    title: '', category: 'other',
    folder_id: typeof folderId.value === 'number' ? folderId.value : null,
    task_id: null, description: '', change_note: '初始版本', content: ''
  }
  createDialog.value = true
}

function onPickFile(e) {
  const file = e.target.files?.[0]
  e.target.value = ''
  if (!file) return
  if (file.size > 50 * 1024 * 1024) return ElMessage.warning('文件超过 50MB')
  pendingFile.value = file
  if (!createForm.value.title) createForm.value.title = file.name.replace(/\.[^.]+$/, '')
  createDialog.value = true
}

async function submitCreate() {
  const f = createForm.value
  if (!f.title?.trim()) return ElMessage.warning('请输入文档标题')
  if (createMode.value === 'file' && !pendingFile.value) return ElMessage.warning('请选择文件')
  if (createMode.value === 'markdown' && !f.content?.trim()) return ElMessage.warning('请输入 Markdown 内容')
  saving.value = true
  try {
    const fields = {
      title: f.title,
      category: f.category,
      folder_id: f.folder_id || '',
      task_id: f.task_id || '',
      description: f.description,
      change_note: f.change_note || '初始版本'
    }
    if (createMode.value === 'file') {
      await upload(`/projects/${props.project.id}/documents`, pendingFile.value, fields)
    } else {
      await post(`/projects/${props.project.id}/documents`, { ...fields, doc_type: 'markdown', content: f.content })
    }
    ElMessage.success('文档已创建')
    createDialog.value = false
    pendingFile.value = null
    await Promise.all([loadDocs(), loadFolders()])
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    saving.value = false
  }
}

/* ---------------- 编辑 / 删除 ---------------- */
function openEdit(doc) {
  editForm.value = {
    id: doc.id, title: doc.title, category: doc.category,
    folder_id: doc.folder_id || null, task_id: doc.task_id || null,
    description: doc.description || '', owner_id: doc.owner_id || null
  }
  editDialog.value = true
}

async function submitEdit() {
  if (!editForm.value.title?.trim()) return ElMessage.warning('请输入标题')
  saving.value = true
  try {
    await put(`/documents/${editForm.value.id}`, editForm.value)
    ElMessage.success('已保存')
    editDialog.value = false
    await Promise.all([loadDocs(), loadFolders()])
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    saving.value = false
  }
}

async function removeDoc(doc) {
  try {
    await ElMessageBox.confirm(`删除文档「${doc.title}」？文件与历史版本将保留在回收数据中。`, '删除文档', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' })
    await del(`/documents/${doc.id}`)
    ElMessage.success('文档已删除')
    await Promise.all([loadDocs(), loadFolders()])
  } catch (e) {
    if (e !== 'cancel' && e?.message) ElMessage.error(e.message)
  }
}

/* ---------------- 新版本 ---------------- */
async function openVersion(doc) {
  try {
    const detail = await get(`/documents/${doc.id}`)
    versionFile.value = null
    versionForm.value = {
      id: doc.id, doc_type: doc.doc_type, title: doc.title,
      content: detail.current?.content || '', change_note: ''
    }
    versionDialog.value = true
  } catch (e) {
    ElMessage.error(e.message)
  }
}

function onVersionFile(e) {
  const file = e.target.files?.[0]
  e.target.value = ''
  if (!file) return
  if (file.size > 50 * 1024 * 1024) return ElMessage.warning('文件超过 50MB')
  versionFile.value = file
}

async function submitVersion() {
  const f = versionForm.value
  if (!f.change_note?.trim()) return ElMessage.warning('请填写变更说明')
  if (f.doc_type === 'markdown' && !f.content?.trim()) return ElMessage.warning('请输入 Markdown 内容')
  if (f.doc_type === 'file' && !versionFile.value) return ElMessage.warning('请选择新版本文件')
  saving.value = true
  try {
    if (f.doc_type === 'markdown') {
      await post(`/documents/${f.id}/versions`, { content: f.content, change_note: f.change_note })
    } else {
      await upload(`/documents/${f.id}/versions`, versionFile.value, { change_note: f.change_note })
    }
    ElMessage.success('新版本已上传')
    versionDialog.value = false
    await Promise.all([loadDocs(), loadFolders()])
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    saving.value = false
  }
}

/* ---------------- 历史 / 预览 / 下载 ---------------- */
async function openHistory(doc) {
  try {
    const detail = await get(`/documents/${doc.id}`)
    history.value = { show: true, doc, versions: detail.versions || [] }
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function previewDoc(doc) {
  try {
    const detail = await get(`/documents/${doc.id}`)
    if (doc.doc_type === 'markdown') {
      preview.value = { show: true, title: doc.title, kind: 'markdown', content: detail.current?.content || '', url: '' }
      return
    }
    if (isImage(doc)) {
      const { blob } = await downloadBlob(`/document-versions/${doc.current_version_id}/download`)
      preview.value = { show: true, title: doc.title, kind: 'image', content: '', url: URL.createObjectURL(blob) }
    } else if (isPdf(doc)) {
      const { blob } = await downloadBlob(`/document-versions/${doc.current_version_id}/download`)
      preview.value = { show: true, title: doc.title, kind: 'pdf', content: '', url: URL.createObjectURL(blob) }
    } else {
      await downloadFile(`/document-versions/${doc.current_version_id}/download`, doc.file_name || doc.title)
    }
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function downloadDoc(doc) {
  try {
    await downloadFile(`/document-versions/${doc.current_version_id}/download`, doc.file_name || doc.title)
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function downloadVersion(v) {
  try {
    await downloadFile(`/document-versions/${v.id}/download`, v.file_name || '版本文件')
  } catch (e) {
    ElMessage.error(e.message)
  }
}

function previewVersion(v) {
  preview.value = { show: true, title: `${history.value.doc.title} · v${v.version}`, kind: 'markdown', content: v.content || '', url: '' }
}

/* ---------------- 项目概况 ---------------- */
function openOverviewEdit() {
  if (!props.writable || !props.canEdit) return
  overviewForm.value = {
    content: overview.value?.content || '',
    change_note: ''
  }
  overviewDialog.value = true
}

async function submitOverview() {
  if (!overviewForm.value.content?.trim()) return ElMessage.warning('项目概况内容不能为空')
  saving.value = true
  try {
    await put(`/projects/${props.project.id}/overview`, {
      content: overviewForm.value.content,
      change_note: overviewForm.value.change_note || '更新项目概况'
    })
    ElMessage.success('项目概况已保存')
    overviewDialog.value = false
    await loadOverview()
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    saving.value = false
  }
}

/* ---------------- 文件夹 ---------------- */
function openFolderDialog() {
  if (!props.canEdit || !props.writable) return
  folderName.value = ''
  folderDialog.value = true
}

async function submitFolder() {
  if (!folderName.value.trim()) return ElMessage.warning('请输入文件夹名称')
  try {
    await post(`/projects/${props.project.id}/document-folders`, { name: folderName.value })
    ElMessage.success('文件夹已创建')
    folderDialog.value = false
    await loadFolders()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function removeFolder(f) {
  try {
    await ElMessageBox.confirm(`删除文件夹「${f.name}」？其中的文档会移动到未分类。`, '删除文件夹', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' })
    await del(`/document-folders/${f.id}`)
    ElMessage.success('文件夹已删除')
    if (folderId.value === f.id) folderId.value = null
    await Promise.all([loadFolders(), loadDocs()])
  } catch (e) {
    if (e !== 'cancel' && e?.message) ElMessage.error(e.message)
  }
}

onMounted(loadAll)
</script>

<template>
  <div>
    <!-- 项目概况 -->
    <div class="card overview-card">
      <div class="card-title">
        <span>项目概况</span>
        <div style="display:flex;gap:8px;align-items:center">
          <span class="sub" v-if="overview">v{{ overview.version }} · {{ (overview.versions?.[0]?.created_at || '').slice(0, 16) }}</span>
          <el-button v-if="writable && canEdit" size="small" type="primary" plain @click="openOverviewEdit">编辑概况</el-button>
        </div>
      </div>
      <el-skeleton v-if="!overview" :rows="4" animated />
      <div v-else class="overview-body">
        <MarkdownView :content="overview.content" empty-text="暂无项目概况，点击右上角编辑" />
      </div>
    </div>

    <div class="card" style="margin-bottom:0">
      <div class="card-title">
        <span>资源文档（{{ docs.length }}）</span>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <el-select v-model="category" clearable placeholder="全部分类" size="small" style="width:120px">
            <el-option v-for="(label, key) in categoryOptions" :key="key" :label="label" :value="key" />
          </el-select>
          <el-input v-model="keyword" clearable placeholder="搜索文档" size="small" style="width:180px" />
          <template v-if="writable">
            <el-button size="small" type="primary" @click="pickUpload">上传文件</el-button>
            <el-button size="small" @click="openMarkdownCreate">新建文档</el-button>
            <el-button v-if="canEdit" size="small" @click="openFolderDialog">新建文件夹</el-button>
          </template>
        </div>
      </div>

      <div class="doc-layout">
        <aside class="folder-pane">
          <div class="folder-item" :class="{ active: folderId === null }" @click="selectFolder(null)">
            <span>全部文档</span><span class="count">{{ docs.length }}</span>
          </div>
          <div v-for="f in folders" :key="f.id" class="folder-item" :class="{ active: folderId === f.id }" @click="selectFolder(f.id)">
            <span class="truncate">📁 {{ f.name }}</span>
            <span class="count">{{ f.doc_count }}</span>
            <el-icon v-if="canEdit && writable" class="folder-del" @click.stop="removeFolder(f)"><Close /></el-icon>
          </div>
          <div class="folder-item" :class="{ active: folderId === 'none' }" @click="selectFolder('none')">
            <span>未分类</span>
          </div>
        </aside>

        <main class="doc-main">
          <el-table :data="filteredDocs" v-loading="loading" size="small" style="width:100%"
                    :header-cell-style="{ background: '#fafbfe', color: '#6b778c', fontWeight: 500 }">
            <el-table-column label="文档" min-width="240">
              <template #default="{ row }">
                <div class="doc-title">
                  <span class="doc-icon" :class="{ md: isMarkdown(row), img: isImage(row) }">
                    {{ isMarkdown(row) ? 'MD' : (isImage(row) ? 'IMG' : (isPdf(row) ? 'PDF' : 'DOC')) }}
                  </span>
                  <div style="min-width:0">
                    <div class="truncate" style="font-weight:500">{{ row.title }}</div>
                    <div class="doc-sub truncate">{{ row.description || row.file_name }}</div>
                  </div>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="分类" width="90">
              <template #default="{ row }"><el-tag size="small" effect="plain">{{ CATEGORIES[row.category] || row.category }}</el-tag></template>
            </el-table-column>
            <el-table-column label="文件夹" width="100">
              <template #default="{ row }"><span style="font-size:12px;color:#6b778c">{{ row.folder_name || '未分类' }}</span></template>
            </el-table-column>
            <el-table-column label="关联任务" width="140">
              <template #default="{ row }">
                <span class="truncate" style="font-size:12px;color:#6b778c" :title="row.task_name">{{ row.task_name || '—' }}</span>
              </template>
            </el-table-column>
            <el-table-column label="版本" width="70">
              <template #default="{ row }"><span class="tag-soft">v{{ row.version }}</span></template>
            </el-table-column>
            <el-table-column label="大小" width="80">
              <template #default="{ row }">{{ fmtSize(row.size) }}</template>
            </el-table-column>
            <el-table-column label="更新" width="150">
              <template #default="{ row }">
                <div style="font-size:12px">{{ row.version_user || '—' }}</div>
                <div style="font-size:11px;color:#9aa5b8">{{ fmtTime(row.version_at) }}</div>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="250" fixed="right">
              <template #default="{ row }">
                <div class="table-actions">
                  <el-button size="small" text type="primary" @click="previewDoc(row)">{{ isMarkdown(row) ? '查看' : '预览' }}</el-button>
                  <el-button size="small" text @click="downloadDoc(row)">下载</el-button>
                  <el-button size="small" text @click="openHistory(row)">历史</el-button>
                  <el-button v-if="writable" size="small" text type="success" @click="openVersion(row)">新版本</el-button>
                  <el-button v-if="writable && canManageDoc(row)" size="small" text @click="openEdit(row)">编辑</el-button>
                  <el-button v-if="writable && canManageDoc(row)" size="small" text type="danger" @click="removeDoc(row)">删除</el-button>
                </div>
              </template>
            </el-table-column>
          </el-table>
          <div v-if="!filteredDocs.length" class="empty">暂无文档，上传第一份项目资料吧</div>
        </main>
      </div>
    </div>

    <input ref="fileInput" type="file" style="display:none" @change="onPickFile" />

    <!-- 新建文档 -->
    <el-dialog v-model="createDialog" :title="createMode === 'file' ? '上传文档' : '新建 Markdown 文档'" width="700px" destroy-on-close>
      <el-form :model="createForm" label-width="86px">
        <el-form-item label="标题" required>
          <el-input v-model="createForm.title" maxlength="160" show-word-limit />
        </el-form-item>
        <el-form-item label="分类">
          <el-select v-model="createForm.category" style="width:100%">
            <el-option v-for="(label, key) in categoryOptions" :key="key" :label="label" :value="key" />
          </el-select>
        </el-form-item>
        <el-form-item label="文件夹">
          <el-select v-model="createForm.folder_id" clearable placeholder="未分类" style="width:100%">
            <el-option v-for="f in folders" :key="f.id" :label="f.name" :value="f.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="关联任务">
          <el-select v-model="createForm.task_id" clearable filterable placeholder="不关联任务" style="width:100%">
            <el-option v-for="t in taskOptions" :key="t.id" :label="t.label" :value="t.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="文档说明">
          <el-input v-model="createForm.description" type="textarea" :rows="2" maxlength="1000" placeholder="文档用途、适用范围等" />
        </el-form-item>
        <el-form-item v-if="createMode === 'file'" label="文件">
          <div style="font-size:12.5px;color:#6b778c">
            {{ pendingFile ? pendingFile.name + ' · ' + fmtSize(pendingFile.size) : '尚未选择文件' }}
            <el-button size="small" text type="primary" @click="fileInput?.click()">重新选择</el-button>
          </div>
        </el-form-item>
        <el-form-item v-else label="内容" required>
          <el-input v-model="createForm.content" type="textarea" :rows="10" placeholder="支持 Markdown：标题、列表、表格、代码块…" />
        </el-form-item>
        <el-form-item label="变更说明">
          <el-input v-model="createForm.change_note" maxlength="300" placeholder="初始版本说明（选填）" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createDialog = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitCreate">保存</el-button>
      </template>
    </el-dialog>

    <!-- 编辑文档信息 -->
    <el-dialog v-model="editDialog" title="编辑文档信息" width="620px" destroy-on-close>
      <el-form :model="editForm" label-width="86px">
        <el-form-item label="标题" required><el-input v-model="editForm.title" maxlength="160" /></el-form-item>
        <el-form-item label="分类">
          <el-select v-model="editForm.category" style="width:100%">
            <el-option v-for="(label, key) in categoryOptions" :key="key" :label="label" :value="key" />
          </el-select>
        </el-form-item>
        <el-form-item label="文件夹">
          <el-select v-model="editForm.folder_id" clearable placeholder="未分类" style="width:100%">
            <el-option v-for="f in folders" :key="f.id" :label="f.name" :value="f.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="关联任务">
          <el-select v-model="editForm.task_id" clearable filterable placeholder="不关联任务" style="width:100%">
            <el-option v-for="t in taskOptions" :key="t.id" :label="t.label" :value="t.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="文档说明">
          <el-input v-model="editForm.description" type="textarea" :rows="2" maxlength="1000" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editDialog = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitEdit">保存</el-button>
      </template>
    </el-dialog>

    <!-- 新版本 -->
    <el-dialog v-model="versionDialog" :title="`更新版本 · ${versionForm.title || ''}`" width="720px" destroy-on-close>
      <el-form label-width="86px">
        <el-form-item v-if="versionForm.doc_type === 'file'" label="新文件">
          <div style="font-size:12.5px;color:#6b778c">
            {{ versionFile ? versionFile.name + ' · ' + fmtSize(versionFile.size) : '尚未选择文件' }}
            <el-button size="small" text type="primary" @click="versionInputRef?.click()">选择文件</el-button>
            <input ref="versionInputRef" type="file" style="display:none" @change="onVersionFile" />
          </div>
        </el-form-item>
        <el-form-item v-else label="Markdown">
          <el-input v-model="versionForm.content" type="textarea" :rows="12" />
        </el-form-item>
        <el-form-item label="变更说明" required>
          <el-input v-model="versionForm.change_note" maxlength="300" show-word-limit
                    placeholder="必填：这次改了什么、为什么改" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="versionDialog = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitVersion">上传新版本</el-button>
      </template>
    </el-dialog>

    <!-- 版本历史 -->
    <el-dialog v-model="history.show" :title="`版本历史 · ${history.doc?.title || ''}`" width="760px">
      <div v-for="v in history.versions" :key="v.id" class="version-item">
        <div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start">
          <div style="min-width:0">
            <div><b>v{{ v.version }}</b>
              <span v-if="v.version === history.doc?.version" class="tag-soft" style="margin-left:6px">当前版本</span>
            </div>
            <div style="font-size:12px;color:#6b778c;margin-top:3px">{{ v.change_note || '无变更说明' }}</div>
            <div style="font-size:11px;color:#9aa5b8;margin-top:2px">{{ v.uploaded_by_name || '—' }} · {{ fmtTime(v.created_at) }}</div>
          </div>
          <div style="display:flex;gap:4px;flex-shrink:0">
            <el-button v-if="v.content" size="small" text type="primary" @click="previewVersion(v)">查看</el-button>
            <el-button size="small" text @click="downloadVersion(v)">下载</el-button>
          </div>
        </div>
      </div>
      <div v-if="!history.versions.length" class="empty">暂无版本记录</div>
    </el-dialog>

    <!-- 项目概况编辑 -->
    <el-dialog v-model="overviewDialog" title="编辑项目概况" width="820px" destroy-on-close>
      <el-form label-width="86px">
        <el-form-item label="Markdown">
          <el-input v-model="overviewForm.content" type="textarea" :rows="16"
                    placeholder="支持 Markdown：背景、目标、范围、里程碑、团队职责等" />
        </el-form-item>
        <el-form-item label="变更说明">
          <el-input v-model="overviewForm.change_note" maxlength="300" placeholder="例如：补充范围边界与里程碑" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="overviewDialog = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitOverview">保存为新版本</el-button>
      </template>
    </el-dialog>

    <!-- 新建文件夹 -->
    <el-dialog v-model="folderDialog" title="新建文件夹" width="420px">
      <el-input v-model="folderName" maxlength="40" placeholder="如：需求、设计、会议纪要" />
      <template #footer>
        <el-button @click="folderDialog = false">取消</el-button>
        <el-button type="primary" @click="submitFolder">创建</el-button>
      </template>
    </el-dialog>

    <!-- 预览 -->
    <el-dialog v-model="preview.show" :title="preview.title" width="820px" destroy-on-close>
      <MarkdownView v-if="preview.kind === 'markdown'" :content="preview.content" />
      <img v-else-if="preview.kind === 'image'" :src="preview.url" style="max-width:100%;display:block;margin:0 auto" />
      <iframe v-else-if="preview.kind === 'pdf'" :src="preview.url" style="width:100%;height:70vh;border:0" />
      <div v-else class="empty">该文件类型暂不支持在线预览，请下载查看</div>
    </el-dialog>
  </div>
</template>

<style scoped>
.overview-card { border-left: 3px solid #2f6bff; }
.overview-body { max-height: 360px; overflow: auto; padding-right: 6px; }
.doc-layout { display: flex; gap: 16px; align-items: flex-start; }
.folder-pane { width: 180px; flex-shrink: 0; border-right: 1px solid #eef0f5; padding-right: 12px; }
.folder-item {
  display: flex; align-items: center; justify-content: space-between; gap: 6px;
  padding: 7px 9px; border-radius: 7px; font-size: 13px; color: #4a5568; cursor: pointer; margin-bottom: 2px;
}
.folder-item:hover { background: #f6f9ff; }
.folder-item.active { background: #eef2ff; color: #2f6bff; font-weight: 600; }
.folder-item .count { font-size: 11px; color: #9aa5b8; background: #f1f3f8; border-radius: 8px; padding: 0 6px; }
.folder-item .folder-del { color: #c0c6d1; font-size: 12px; }
.folder-item .folder-del:hover { color: #f56c6c; }
.doc-main { flex: 1; min-width: 0; }
.doc-title { display: flex; align-items: center; gap: 9px; min-width: 0; }
.doc-icon {
  width: 30px; height: 30px; border-radius: 7px; flex-shrink: 0;
  background: #eef3ff; color: #2f6bff; font-size: 10px; font-weight: 700;
  display: inline-flex; align-items: center; justify-content: center;
}
.doc-icon.img { background: #eefaf3; color: #34c07c; }
.doc-icon.md { background: #fff6e8; color: #E6A23C; }
.doc-sub { font-size: 11px; color: #9aa5b8; margin-top: 2px; }
.version-item { padding: 10px 0; border-bottom: 1px dashed #eef0f5; }
.version-item:last-child { border-bottom: 0; }
</style>
