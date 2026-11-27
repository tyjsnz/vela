<script setup>
import { computed } from 'vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'

const props = defineProps({
  content: { type: String, default: '' },
  emptyText: { type: String, default: '暂无内容' }
})

marked.setOptions({ gfm: true, breaks: true })

const html = computed(() => {
  if (!props.content?.trim()) return ''
  return DOMPurify.sanitize(marked.parse(props.content))
})
</script>

<template>
  <div v-if="html" class="markdown-body" v-html="html"></div>
  <div v-else style="font-size:12.5px;color:#b8c1d1;padding:8px 0">{{ emptyText }}</div>
</template>

<style scoped>
.markdown-body { font-size: 13.5px; line-height: 1.75; color: #2c3646; word-break: break-word; }
.markdown-body :deep(h1) { font-size: 20px; margin: 14px 0 10px; padding-bottom: 6px; border-bottom: 1px solid #eef0f5; }
.markdown-body :deep(h2) { font-size: 17px; margin: 18px 0 8px; }
.markdown-body :deep(h3) { font-size: 15px; margin: 14px 0 6px; }
.markdown-body :deep(p) { margin: 6px 0; }
.markdown-body :deep(ul), .markdown-body :deep(ol) { padding-left: 22px; margin: 6px 0; }
.markdown-body :deep(li) { margin: 2px 0; }
.markdown-body :deep(blockquote) { margin: 8px 0; padding: 6px 12px; border-left: 3px solid #c6dcff; background: #f8fafd; color: #5a6478; }
.markdown-body :deep(code) { background: #f4f6fa; border-radius: 4px; padding: 1px 5px; font-size: 12px; }
.markdown-body :deep(pre) { background: #f7f8fb; border: 1px solid #eef0f5; border-radius: 8px; padding: 10px 12px; overflow: auto; }
.markdown-body :deep(pre code) { background: transparent; padding: 0; }
.markdown-body :deep(table) { border-collapse: collapse; width: 100%; margin: 10px 0; font-size: 12.5px; }
.markdown-body :deep(th), .markdown-body :deep(td) { border: 1px solid #e6ebf3; padding: 6px 9px; text-align: left; }
.markdown-body :deep(th) { background: #fafbfe; font-weight: 600; }
.markdown-body :deep(img) { max-width: 100%; border-radius: 6px; }
.markdown-body :deep(a) { color: #2f6bff; }
.markdown-body :deep(hr) { border: 0; border-top: 1px solid #eef0f5; margin: 14px 0; }
</style>
