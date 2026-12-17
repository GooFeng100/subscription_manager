import { ObjectId } from "mongodb";
import { activationCodesCol, nodeGroupsCol, nodePoolEntriesCol, usersCol, type NodeGroupDoc } from "../lib/db.js";
import { getNodePoolCacheSnapshot, sanitizeNodePoolText } from "../lib/node-pool.js";
import { getCurrentSubVersion } from "./subscription-version.js";

export async function getDefaultNodeGroup() {
  const group = await nodeGroupsCol().findOne({ is_default: true });
  if (!group?._id) throw new Error("default node group is missing");
  return group as NodeGroupDoc & { _id: ObjectId };
}

export async function ensureDefaultNodeGroup() {
  let group = await nodeGroupsCol().findOne({ is_default: true });
  if (!group) {
    const version = (await getCurrentSubVersion()).version;
    const [entries, snapshot] = await Promise.all([
      nodePoolEntriesCol().find({ selected: true }).sort({ upstream_order: 1, node_order: 1 }).toArray(),
      getNodePoolCacheSnapshot(version)
    ]);
    const publishedLines = new Set((snapshot?.text || "").split(/\r?\n/u));
    const seedExistingSelection = entries.length > 0
      && entries.every((entry) => publishedLines.has(sanitizeNodePoolText(entry.uri)));
    const now = new Date();
    try {
      await nodeGroupsCol().insertOne({
        name: "默认组",
        is_default: true,
        nodes: seedExistingSelection ? entries.map((entry) => ({ entry_id: entry._id!, uri: entry.uri })) : [],
        pool_version: seedExistingSelection ? version : null,
        revision: 1,
        created_at: now,
        updated_at: now
      });
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === 11000)) throw error;
    }
    group = await nodeGroupsCol().findOne({ is_default: true });
    if (!group) throw new Error("default node group creation failed");
  }
  await Promise.all([
    usersCol().updateMany({ node_group_id: { $exists: false } }, { $set: { node_group_id: group._id } }),
    activationCodesCol().updateMany({ node_group_id: { $exists: false } }, { $set: { node_group_id: group._id } })
  ]);
  return group;
}

export async function clearAllNodeGroupNodes() {
  await nodeGroupsCol().updateMany({}, {
    $set: { nodes: [], pool_version: null, updated_at: new Date() },
    $inc: { revision: 1 }
  });
}

export function nodeGroupText(group: NodeGroupDoc) {
  return sanitizeNodePoolText(group.nodes.map((node) => node.uri).join("\n"));
}
