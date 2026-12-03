import { keepPreviousData, useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type Node, type CommentAnchor } from "./client.js";

export function useSessions() {
  return useQuery({ queryKey: ["sessions"], queryFn: () => api.listSessions() });
}
export function useSession(sessionId: string) {
  return useQuery({ queryKey: ["session", sessionId], queryFn: () => api.getSession(sessionId) });
}
export function useNodes(sessionId: string) {
  return useQuery({ queryKey: ["nodes", sessionId], queryFn: () => api.getNodes(sessionId) });
}
/**
 * The selected node with its diff and relations. While the next node loads,
 * the query keeps the node it had: an empty pane in between would flash the
 * shape of the change on every walk step. With no selection there is no node.
 */
export function useNode(sessionId: string, nodeId: string | null) {
  const query = useQuery({
    queryKey: ["node", sessionId, nodeId],
    queryFn: () => api.getNode(sessionId, nodeId!),
    enabled: !!nodeId,
    placeholderData: keepPreviousData,
  });
  return { data: nodeId ? query.data : undefined };
}
export function useComments(sessionId: string) {
  return useQuery({ queryKey: ["comments", sessionId], queryFn: () => api.getComments(sessionId) });
}
export function useShape(sessionId: string) {
  return useQuery({ queryKey: ["shape", sessionId], queryFn: () => api.getShape(sessionId) });
}
/** The session's component map; a 404 (no map yet) is not retried. */
export function useMap(sessionId: string) {
  return useQuery({ queryKey: ["map", sessionId], queryFn: () => api.getMap(sessionId), retry: false });
}
export function useFlows(sessionId: string) {
  return useQuery({ queryKey: ["flows", sessionId], queryFn: () => api.getFlows(sessionId) });
}
export function useUpdateNodeStatus(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      nodeId,
      reviewStatus,
      reviewedInUnit,
    }: {
      nodeId: string;
      reviewStatus: "unreviewed" | "reviewed-clean" | "reviewed-commented" | "reviewed-elsewhere";
      reviewedInUnit?: number;
    }) => api.updateNodeStatus(sessionId, nodeId, reviewStatus, reviewedInUnit),
    // Returns once the node list is fresh, so a caller's own onSuccess (move to
    // the next node) runs after the plan has settled: a unit that this review
    // completed has collapsed before the plan scrolls to the next node.
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["node", sessionId] });
      void qc.invalidateQueries({ queryKey: ["flows", sessionId] });
      return qc.invalidateQueries({ queryKey: ["nodes", sessionId] });
    },
  });
}
export function useBulkUpdateNodeStatus(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ nodeIds, reviewStatus }: { nodeIds: string[]; reviewStatus: Node["reviewStatus"] }) =>
      api.bulkUpdateNodeStatus(sessionId, nodeIds, reviewStatus),
    onSuccess: () => {
      // One request, one invalidation wave — including flows, whose steps
      // carry per-node reviewStatus.
      qc.invalidateQueries({ queryKey: ["nodes", sessionId] });
      qc.invalidateQueries({ queryKey: ["node", sessionId] });
      qc.invalidateQueries({ queryKey: ["flows", sessionId] });
    },
  });
}
export function useUpdateUnit(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ unitId, ...patch }: { unitId: string; label?: string; position?: number }) =>
      api.updateUnit(sessionId, unitId, patch),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["session", sessionId] });
    },
  });
}
export function useCreateComment(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ nodeId, text, anchor }: { nodeId: string | null; text: string; anchor?: CommentAnchor }) =>
      api.createComment(sessionId, nodeId, text, anchor),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["comments", sessionId] });
      qc.invalidateQueries({ queryKey: ["nodes", sessionId] });
      qc.invalidateQueries({ queryKey: ["node", sessionId] });
      // No flows invalidation: the flows payload carries no comment data, and
      // the follow-up reviewed-commented status mutation refreshes flows itself.
    },
  });
}
export function useUpdateComment(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ commentId, text }: { commentId: string; text: string }) =>
      api.updateComment(sessionId, commentId, text),
    // Only the text changed; nodes and flows carry no comment text.
    onSuccess: () => qc.invalidateQueries({ queryKey: ["comments", sessionId] }),
  });
}
export function useDeleteComment(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (commentId: string) => api.deleteComment(sessionId, commentId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["comments", sessionId] });
      // Deleting a node's last comment may flip it back to reviewed-clean on
      // the server, so every view that shows review status must refetch.
      qc.invalidateQueries({ queryKey: ["nodes", sessionId] });
      qc.invalidateQueries({ queryKey: ["node", sessionId] });
      qc.invalidateQueries({ queryKey: ["flows", sessionId] });
      qc.invalidateQueries({ queryKey: ["session", sessionId] });
    },
  });
}
