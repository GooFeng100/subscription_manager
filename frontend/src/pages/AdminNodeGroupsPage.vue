<template>
  <AdminLayout>
    <header class="head">
      <div>
        <h1>节点组</h1>
        <p>每个组独立选节点；默认组必须保留。上游刷新或重新筛选后，需重新分配各组节点。</p>
      </div>
      <button type="button" @click="reload">刷新</button>
    </header>

    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <div class="create-row">
      <input v-model.trim="newName" maxlength="60" placeholder="新节点组名称" aria-label="新节点组名称" />
      <button type="button" :disabled="busy || !newName" @click="createGroup">增加节点组</button>
    </div>

    <div class="layout">
      <aside class="group-list">
        <button v-for="group in groupItems" :key="group.id" type="button" class="group-card"
          :class="{ active: group.id === selectedGroupId }" @click="selectGroup(group.id)">
          <strong>{{ group.name }}</strong>
          <span>{{ group.is_default ? '系统默认组 · ' : '' }}{{ group.node_count }} 个节点</span>
          <small v-if="group.pool_version !== poolVersion || group.node_count === 0">待配置</small>
        </button>
      </aside>

      <section v-if="selectedGroup" class="editor">
        <div class="editor-head">
          <div>
            <h2>{{ selectedGroup.name }}</h2>
            <p>已选 {{ selectedIds.size }} / {{ availableNodes.length }} 个 Redis 节点池节点</p>
          </div>
          <div class="actions">
            <button v-if="!selectedGroup.is_default" type="button" :disabled="busy" @click="renameGroup">改名</button>
            <button v-if="!selectedGroup.is_default" type="button" class="danger" :disabled="busy" @click="deleteGroup">删除</button>
            <button type="button" class="primary" :disabled="busy || !poolVersion || !dirty" @click="saveNodes">{{ busy ? '保存中...' : '保存节点' }}</button>
          </div>
        </div>
        <p v-if="poolError" class="warning">{{ poolError }}</p>
        <div v-else>
          <div class="toolbar">
            <input v-model.trim="search" placeholder="搜索机场、节点或协议" aria-label="搜索节点" />
            <button type="button" :disabled="busy" @click="selectAll">全选</button>
            <button type="button" :disabled="busy" @click="selectedIds = new Set()">全不选</button>
            <button type="button" :disabled="!!normalizedSearch || !visibleBlocks.length" @click="expandAll">全部展开</button>
            <button type="button" :disabled="!!normalizedSearch || !visibleBlocks.length" @click="collapseAll">全部收起</button>
          </div>
          <div v-for="block in visibleBlocks" :key="block.id" class="upstream">
            <h3>
              <button type="button" class="upstream-toggle" :aria-expanded="isExpanded(block.id)"
                :aria-controls="`upstream-nodes-${block.id}`" :disabled="!!normalizedSearch"
                :title="normalizedSearch ? '清除搜索后可折叠' : undefined" @click="toggleUpstream(block.id)">
                <span class="chevron" :class="{ collapsed: !isExpanded(block.id) }" aria-hidden="true">▼</span>
                <span class="upstream-name">{{ block.name }}</span>
                <small>已选 {{ selectedCount(block.nodes) }} / {{ block.nodes.length }} 个节点</small>
              </button>
            </h3>
            <div :id="`upstream-nodes-${block.id}`" v-show="isExpanded(block.id)" class="nodes">
              <label v-for="node in block.nodes" :key="node.id" class="node" :class="{ selected: selectedIds.has(node.id) }">
                <input type="checkbox" :checked="selectedIds.has(node.id)" :disabled="busy" @change="toggle(node.id)" />
                <span :title="node.name">{{ node.name }}</span>
                <small>{{ node.protocol.toUpperCase() }}</small>
              </label>
            </div>
          </div>
          <p v-if="!visibleBlocks.length">没有可显示的节点。请先在“节点筛选”页面完成筛选。</p>
        </div>
      </section>
    </div>
  </AdminLayout>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import AdminLayout from '../components/admin/AdminLayout.vue';
import { api } from '../lib/api';

type Group = { id: string; name: string; is_default: boolean; node_count: number; node_ids: string[]; pool_version: string | null; revision: number };
type Node = { id: string; name: string; protocol: string; upstream_id: string; upstream_name: string };
const groupItems = ref<Group[]>([]);
const availableNodes = ref<Node[]>([]);
const poolVersion = ref('');
const poolError = ref('');
const selectedGroupId = ref('');
const selectedIds = ref(new Set<string>());
const newName = ref('');
const search = ref('');
const notice = ref('');
const busy = ref(false);
const collapsedIds = ref(new Set<string>());
const normalizedSearch = computed(() => search.value.trim().toLowerCase());
const selectedGroup = computed(() => groupItems.value.find((item) => item.id === selectedGroupId.value));
const originalIds = computed(() => new Set(selectedGroup.value?.pool_version === poolVersion.value ? selectedGroup.value?.node_ids : []));
const dirty = computed(() => selectedIds.value.size !== originalIds.value.size || [...selectedIds.value].some((id) => !originalIds.value.has(id)));
const visibleBlocks = computed(() => {
  const query = normalizedSearch.value;
  const blocks = new Map<string, { id: string; name: string; nodes: Node[] }>();
  for (const node of availableNodes.value) {
    if (query && !`${node.upstream_name} ${node.name} ${node.protocol}`.toLowerCase().includes(query)) continue;
    let block = blocks.get(node.upstream_id);
    if (!block) {
      block = { id: node.upstream_id, name: node.upstream_name, nodes: [] };
      blocks.set(node.upstream_id, block);
    }
    block.nodes.push(node);
  }
  return [...blocks.values()];
});

function isExpanded(id: string) { return !!normalizedSearch.value || !collapsedIds.value.has(id); }
function selectedCount(nodes: Node[]) { return nodes.filter((node) => selectedIds.value.has(node.id)).length; }
function toggleUpstream(id: string) {
  const next = new Set(collapsedIds.value);
  if (next.has(id)) next.delete(id); else next.add(id);
  collapsedIds.value = next;
}
function expandAll() { collapsedIds.value = new Set(); }
function collapseAll() { collapsedIds.value = new Set(visibleBlocks.value.map((block) => block.id)); }

function selectGroup(id: string) {
  selectedGroupId.value = id;
  const group = groupItems.value.find((item) => item.id === id);
  selectedIds.value = new Set(group?.pool_version === poolVersion.value ? group.node_ids : []);
  notice.value = '';
}

async function reload() {
  try {
    const groups = await api<{ items: Group[] }>('/api/admin/node-groups');
    groupItems.value = groups.items;
    try {
      const nodes = await api<{ version: string; items: Node[] }>('/api/admin/node-groups/available-nodes');
      availableNodes.value = nodes.items;
      poolVersion.value = nodes.version;
      poolError.value = '';
      const availableUpstreamIds = new Set(nodes.items.map((node) => node.upstream_id));
      collapsedIds.value = new Set([...collapsedIds.value].filter((id) => availableUpstreamIds.has(id)));
    } catch (error) {
      availableNodes.value = [];
      poolVersion.value = '';
      poolError.value = (error as Error).message;
    }
    selectGroup(groupItems.value.some((group) => group.id === selectedGroupId.value) ? selectedGroupId.value : groupItems.value[0]?.id || '');
  } catch (error) {
    notice.value = `读取节点组失败：${(error as Error).message}`;
  }
}

async function createGroup() {
  busy.value = true;
  try {
    const data = await api<{ item: Group }>('/api/admin/node-groups', { method: 'POST', body: JSON.stringify({ name: newName.value }) });
    newName.value = '';
    selectedGroupId.value = data.item.id;
    await reload();
    notice.value = '节点组已创建，请选择节点。';
  } catch (error) { notice.value = (error as Error).message; }
  finally { busy.value = false; }
}

async function renameGroup() {
  if (!selectedGroup.value) return;
  const name = window.prompt('节点组新名称', selectedGroup.value.name)?.trim();
  if (!name || name === selectedGroup.value.name) return;
  busy.value = true;
  try {
    await api(`/api/admin/node-groups/${selectedGroup.value.id}`, { method: 'PATCH', body: JSON.stringify({ name }) });
    await reload();
    notice.value = '节点组已改名。';
  } catch (error) { notice.value = (error as Error).message; }
  finally { busy.value = false; }
}

async function deleteGroup() {
  if (!selectedGroup.value || !window.confirm(`删除节点组“${selectedGroup.value.name}”？`)) return;
  busy.value = true;
  try {
    await api(`/api/admin/node-groups/${selectedGroup.value.id}`, { method: 'DELETE' });
    selectedGroupId.value = '';
    await reload();
    notice.value = '节点组已删除。';
  } catch (error) { notice.value = (error as Error).message; }
  finally { busy.value = false; }
}

function toggle(id: string) {
  const next = new Set(selectedIds.value);
  if (next.has(id)) next.delete(id); else next.add(id);
  selectedIds.value = next;
}

function selectAll() { selectedIds.value = new Set(availableNodes.value.map((node) => node.id)); }

async function saveNodes() {
  if (!selectedGroup.value) return;
  busy.value = true;
  try {
    await api(`/api/admin/node-groups/${selectedGroup.value.id}/nodes`, {
      method: 'PUT', body: JSON.stringify({ nodeIds: [...selectedIds.value] })
    });
    await reload();
    notice.value = '节点组成员已保存，订阅将使用此组节点。';
  } catch (error) { notice.value = (error as Error).message; }
  finally { busy.value = false; }
}

onMounted(() => { void reload(); });
</script>

<style scoped>
h1,h2,h3,p { margin: 0; }
.head,.editor-head,.toolbar,.actions,.create-row { display: flex; align-items: center; gap: 10px; }
.head,.editor-head { justify-content: space-between; margin-bottom: 16px; }
.head p,.editor-head p { color: #64748b; margin-top: 6px; }
button,input { border: 1px solid #cbd5e1; border-radius: 8px; padding: 9px 11px; background: white; }
button { cursor: pointer; }
button:disabled { opacity: .5; cursor: not-allowed; }
.primary,.create-row button { color: white; background: #2563eb; border-color: #2563eb; }
.danger { color: #b91c1c; }
.create-row { margin-bottom: 16px; }
.create-row input,.toolbar input { min-width: 0; flex: 1; }
.toolbar input { flex: 1 1 240px; }
.layout { display: grid; grid-template-columns: 220px minmax(0,1fr); gap: 18px; --selected-bg: #92b1f5; --selected-border: #6f97ed; --selected-text: #0f172a; --unselected-bg: #f8fafc; --unselected-border: #dbe4f0; --unselected-text: #0f172a; }
.group-list { display: grid; align-content: start; gap: 8px; }
.group-list .group-card { text-align: left; display: grid; gap: 4px; border-color: var(--unselected-border); background: var(--unselected-bg); color: var(--unselected-text); }
.group-list .group-card.active { border-color: var(--selected-border); background: var(--selected-bg); color: var(--selected-text); }
.group-card span,.group-card small { color: #64748b; }
.group-card.active span,.group-card.active small { color: #334155; }
.editor { min-width: 0; }
.notice,.warning { padding: 10px; border-radius: 8px; margin-bottom: 14px; background: #fef3c7; }
.toolbar { margin-bottom: 14px; flex-wrap: wrap; }
.upstream { margin: 16px 0; }
.upstream h3 { font-size: 16px; margin-bottom: 8px; }
.upstream .upstream-toggle { display: flex; align-items: center; gap: 9px; width: 100%; text-align: left; border-color: #e2e8f0; background: #f8fafc; color: #0f172a; }
.upstream .upstream-toggle:hover:not(:disabled) { background: #f1f5f9; }
.upstream-toggle:disabled { opacity: 1; cursor: default; }
.upstream-toggle small { margin-left: auto; font-weight: 400; color: #64748b; white-space: nowrap; }
.upstream-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 700; }
.chevron { color: #64748b; font-size: 10px; transition: transform .16s ease; }
.chevron.collapsed { transform: rotate(-90deg); }
.nodes { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 7px; }
.node { display: flex; align-items: center; gap: 7px; border: 1px solid var(--unselected-border); border-radius: 8px; padding: 9px; min-width: 0; background: var(--unselected-bg); color: var(--unselected-text); cursor: pointer; }
.node.selected { border-color: var(--selected-border); background: var(--selected-bg); color: var(--selected-text); }
.node:focus-within { outline: 2px solid var(--selected-border); outline-offset: 2px; }
.node input { flex: none; accent-color: var(--selected-border); }
.node span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
.node small { color: #64748b; }
.node.selected small { color: #334155; }
@media(max-width:1000px) { .nodes { grid-template-columns: repeat(2,minmax(0,1fr)); } }
@media(max-width:720px) { .layout { grid-template-columns: 1fr; } .group-list { grid-template-columns: repeat(2,minmax(0,1fr)); } .head,.editor-head { align-items: flex-start; flex-direction: column; } .nodes { grid-template-columns: 1fr; } .actions { flex-wrap: wrap; } }
</style>
