import { Router } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { activationCodesCol, nodeGroupsCol, nodePoolEntriesCol, usersCol, type NodeGroupDoc } from "../lib/db.js";
import { getNodePoolCacheSnapshot, sanitizeNodePoolText } from "../lib/node-pool.js";
import { clearNodeGroupTemplateCache } from "../lib/subscription-template-cache.js";
import { acquireNodePoolOperationLock, releaseNodePoolOperationLock } from "../lib/node-pool-operation-lock.js";
import { requireAdmin } from "../middleware/require-role.js";
import { getCurrentSubVersion } from "../services/subscription-version.js";

const router = Router();
const nameSchema = z.object({ name: z.string().trim().min(1).max(60) });
const nodesSchema = z.object({ nodeIds: z.array(z.string().regex(/^[a-f\d]{24}$/iu)).max(10000) });

function view(group: NodeGroupDoc & { _id: ObjectId }) {
  return {
    id: group._id.toHexString(),
    name: group.name,
    is_default: group.is_default,
    node_count: group.nodes.length,
    node_ids: group.nodes.map((node) => node.entry_id.toHexString()),
    pool_version: group.pool_version,
    revision: group.revision
  };
}

function selectedNodesExistInSnapshot(text: string | undefined, entries: Array<{ uri: string }>) {
  if (!text || !entries.length) return false;
  const lines = new Set(text.split(/\r?\n/u));
  return entries.every((entry) => lines.has(sanitizeNodePoolText(entry.uri)));
}

router.get("/admin/node-groups", requireAdmin, async (_req, res) => {
  const groups = await nodeGroupsCol().find({}).sort({ is_default: -1, created_at: 1 }).toArray();
  return res.json({ items: groups.map((group) => view(group as NodeGroupDoc & { _id: ObjectId })) });
});

router.get("/admin/node-groups/available-nodes", requireAdmin, async (_req, res) => {
  const version = (await getCurrentSubVersion()).version;
  const snapshot = await getNodePoolCacheSnapshot(version);
  const entries = await nodePoolEntriesCol().find({ selected: true }).sort({ upstream_order: 1, node_order: 1 }).toArray();
  if (!selectedNodesExistInSnapshot(snapshot?.text, entries)) {
    return res.status(409).json({ message: "Redis 节点池与筛选结果不一致，请重新确认筛选" });
  }
  return res.json({
    version,
    items: entries.map((entry) => ({
      id: entry._id!.toHexString(),
      name: entry.node_name,
      protocol: entry.protocol,
      upstream_id: entry.upstream_id.toHexString(),
      upstream_name: entry.upstream_name
    }))
  });
});

router.post("/admin/node-groups", requireAdmin, async (req, res) => {
  const parsed = nameSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "节点组名称需为 1-60 个字符" });
  const now = new Date();
  try {
    const result = await nodeGroupsCol().insertOne({
      name: parsed.data.name,
      is_default: false,
      nodes: [],
      pool_version: null,
      revision: 1,
      created_at: now,
      updated_at: now
    });
    const group = await nodeGroupsCol().findOne({ _id: result.insertedId });
    return res.status(201).json({ item: view(group as NodeGroupDoc & { _id: ObjectId }) });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === 11000) {
      return res.status(409).json({ message: "节点组名称已存在" });
    }
    throw error;
  }
});

router.patch("/admin/node-groups/:id", requireAdmin, async (req, res) => {
  if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ message: "节点组 ID 无效" });
  const parsed = nameSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "节点组名称需为 1-60 个字符" });
  try {
    const group = await nodeGroupsCol().findOneAndUpdate(
      { _id: new ObjectId(req.params.id), is_default: false },
      { $set: { name: parsed.data.name, updated_at: new Date() } },
      { returnDocument: "after" }
    );
    if (!group) return res.status(404).json({ message: "节点组不存在或默认组不可改名" });
    return res.json({ item: view(group as NodeGroupDoc & { _id: ObjectId }) });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === 11000) {
      return res.status(409).json({ message: "节点组名称已存在" });
    }
    throw error;
  }
});

router.put("/admin/node-groups/:id/nodes", requireAdmin, async (req, res) => {
  if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ message: "节点组 ID 无效" });
  const parsed = nodesSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "节点 ID 列表无效" });
  const lock = await acquireNodePoolOperationLock("node-group");
  if (!lock) return res.status(409).json({ message: "节点池正在更新，请稍后重试" });
  try {
    const version = (await getCurrentSubVersion()).version;
    const [snapshot, group, entries] = await Promise.all([
      getNodePoolCacheSnapshot(version),
      nodeGroupsCol().findOne({ _id: new ObjectId(req.params.id) }),
      nodePoolEntriesCol().find({ selected: true }).sort({ upstream_order: 1, node_order: 1 }).toArray()
    ]);
    if (!group) return res.status(404).json({ message: "节点组不存在" });
    if (!selectedNodesExistInSnapshot(snapshot?.text, entries)) {
      return res.status(409).json({ message: "节点池尚未发布，请先完成节点筛选" });
    }
    const ids = new Set(parsed.data.nodeIds.map((id) => new ObjectId(id).toHexString()));
    const nodes = entries.filter((entry) => ids.has(entry._id!.toHexString()))
      .map((entry) => ({ entry_id: entry._id!, uri: entry.uri }));
    if (nodes.length !== ids.size) return res.status(400).json({ message: "只能选择当前 Redis 节点池中的节点" });
    const updated = await nodeGroupsCol().findOneAndUpdate(
      { _id: group._id },
      { $set: { nodes, pool_version: version, updated_at: new Date() }, $inc: { revision: 1 } },
      { returnDocument: "after" }
    );
    await clearNodeGroupTemplateCache(version, group._id!.toHexString());
    return res.json({ item: view(updated as NodeGroupDoc & { _id: ObjectId }) });
  } finally {
    await releaseNodePoolOperationLock(lock);
  }
});

router.delete("/admin/node-groups/:id", requireAdmin, async (req, res) => {
  if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ message: "节点组 ID 无效" });
  const id = new ObjectId(req.params.id);
  const group = await nodeGroupsCol().findOne({ _id: id });
  if (!group) return res.status(404).json({ message: "节点组不存在" });
  if (group.is_default) return res.status(409).json({ message: "默认组不能删除" });
  const [users, unusedCodes] = await Promise.all([
    usersCol().countDocuments({ node_group_id: id }),
    activationCodesCol().countDocuments({ node_group_id: id, status: "unused" })
  ]);
  if (users || unusedCodes) {
    return res.status(409).json({ message: `节点组仍被 ${users} 个用户、${unusedCodes} 个未使用兑换码引用` });
  }
  await nodeGroupsCol().deleteOne({ _id: id, is_default: false });
  if (group.pool_version) await clearNodeGroupTemplateCache(group.pool_version, id.toHexString());
  return res.json({ message: "deleted" });
});

export default router;
