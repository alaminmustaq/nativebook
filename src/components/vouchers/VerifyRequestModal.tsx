"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  GripVertical,
  History,
  MessageSquareText,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ConfirmDialog, ErrorBox, Spinner, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { cx, formatDateTime } from "@/lib/format";
import { useSession } from "@/lib/session";

export type ApprovalUser = {
  id: number;
  name: string;
  username: string;
  email: string | null;
  status: "active" | "inactive";
};

export type AssignedVerifyUser = ApprovalUser & { finalApproval: boolean };

type AssignedSelection = {
  userId: number;
  finalApproval: boolean;
};

type ApprovalSnapshotUser = {
  user_id: number;
  name: string;
  username: string;
  step_order: number;
  is_final_approval: boolean;
  status?: string;
};

type ApprovalHistoryRow = {
  id: number;
  approval_request_id: number | null;
  action: string;
  remarks: string | null;
  created_at: string | null;
  actor: { id: number; name: string; username: string } | null;
  snapshot: ApprovalSnapshotUser[];
};

type ApprovalRequestRow = {
  id: number;
  status: string;
  current_step: number;
  total_steps: number;
  can_delete_pending?: boolean;
  remarks?: string | null;
  created_at: string | null;
  requested_by: { id: number; name: string; username: string } | null;
  assignments: {
    id: number;
    user_id: number;
    step_order: number;
    is_final_approval: boolean;
    status: string;
    can_delete?: boolean;
    acted_at: string | null;
    user: { id: number; name: string; username: string } | null;
  }[];
};

type ApprovalPayload = {
  current_request: ApprovalRequestRow | null;
  histories: ApprovalHistoryRow[];
};

export function VerifyRequestModal({
  open,
  voucherId,
  voucherNo,
  scope,
  onClose,
  onConfirm,
}: {
  open: boolean;
  voucherId?: number;
  voucherNo?: string;
  scope?: "all";
  onClose: () => void;
  onConfirm: (assignedUsers: AssignedVerifyUser[]) => void;
}) {
  const { me } = useSession();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [remarks, setRemarks] = useState("");
  const [selections, setSelections] = useState<AssignedSelection[]>([]);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<{ id: number; name: string } | null>(null);

  const users = useQuery({
    queryKey: ["approval-users"],
    queryFn: () => api<{ data: ApprovalUser[] }>("/vouchers/approval-users").then((r) => r.data),
    enabled: open,
  });

  const approvals = useQuery({
    queryKey: ["voucher-approvals", voucherId ?? 0, scope ?? "module"],
    queryFn: () =>
      api<{ data: ApprovalPayload }>(`/vouchers/${voucherId}/approval-requests`, {
        query: scope ? { scope } : undefined,
      }).then((r) => r.data),
    enabled: open && Boolean(voucherId),
  });

  const assignMutation = useMutation({
    mutationFn: ({ list, note }: { list: AssignedVerifyUser[]; note: string }) =>
      api<{ data: ApprovalPayload }>(`/vouchers/${voucherId}/approval-requests`, {
        method: "POST",
        query: scope ? { scope } : undefined,
        body: {
          assignments: list.map((u) => ({
            user_id: u.id,
            final_approval: u.finalApproval,
          })),
          remarks: note.trim() || null,
        },
      }),
    onSuccess: (res, { list }) => {
      queryClient.setQueryData(
        ["voucher-approvals", voucherId ?? 0, scope ?? "module"],
        res.data,
      );
      setSelections([]);
      setRemarks("");
      setSearch("");
      queryClient.invalidateQueries({ queryKey: ["approval-use"] });
      queryClient.invalidateQueries({ queryKey: ["approval-summary"] });
      onConfirm(list);
    },
  });

  const removeMutation = useMutation({
    mutationFn: (assignmentId: number) =>
      api<{ data: ApprovalPayload }>(
        `/vouchers/${voucherId}/approval-requests/assignments/${assignmentId}`,
        {
          method: "DELETE",
          query: scope ? { scope } : undefined,
        },
      ),
    onSuccess: (res) => {
      setConfirmRemove(null);
      queryClient.setQueryData(
        ["voucher-approvals", voucherId ?? 0, scope ?? "module"],
        res.data,
      );
      queryClient.invalidateQueries({ queryKey: ["approval-use"] });
      queryClient.invalidateQueries({ queryKey: ["approval-summary"] });
      toast.success("Pending assigned user removed.");
    },
    onError: () => {
      setConfirmRemove(null);
    },
  });

  const handleClose = useCallback(() => {
    if (assignMutation.isPending || removeMutation.isPending) return;
    setConfirmRemove(null);
    setSelections([]);
    setRemarks("");
    setSearch("");
    assignMutation.reset();
    removeMutation.reset();
    onClose();
  }, [assignMutation, removeMutation, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (confirmRemove) {
        if (!removeMutation.isPending) setConfirmRemove(null);
        return;
      }
      handleClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, confirmRemove, removeMutation.isPending, handleClose]);

  const pendingUserIds = useMemo(
    () =>
      new Set(
        (approvals.data?.current_request?.assignments ?? [])
          .filter((a) => a.status === "pending")
          .map((a) => a.user_id),
      ),
    [approvals.data?.current_request?.assignments],
  );

  const userById = useMemo(
    () => new Map((users.data ?? []).map((u) => [u.id, u])),
    [users.data],
  );

  const selectionIndexById = useMemo(
    () => new Map(selections.map((s, i) => [s.userId, i])),
    [selections],
  );

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (users.data ?? [])
      .filter((u) => u.id !== me.user.id)
      .filter((u) => !q || u.name.toLowerCase().includes(q) || u.username.toLowerCase().includes(q));
  }, [users.data, search, me.user.id]);

  const assignedUsers = useMemo(
    () =>
      selections
        .map((s) => {
          const user = userById.get(s.userId);
          return user ? { ...user, finalApproval: s.finalApproval } : null;
        })
        .filter((u): u is AssignedVerifyUser => u !== null),
    [selections, userById],
  );

  if (!open) return null;

  const history = approvals.data?.histories ?? [];
  const currentRequest = approvals.data?.current_request ?? null;

  function updateSelections(updater: (prev: AssignedSelection[]) => AssignedSelection[]) {
    setSelections((prev) => updater(prev));
  }

  function toggleUser(id: number) {
    if (pendingUserIds.has(id)) return;
    assignMutation.reset();
    updateSelections((prev) =>
      prev.some((s) => s.userId === id)
        ? prev.filter((s) => s.userId !== id)
        : [...prev, { userId: id, finalApproval: false }],
    );
  }

  function toggleFinalApproval(id: number) {
    updateSelections((prev) => {
      const target = prev.find((s) => s.userId === id);
      const nextValue = !(target?.finalApproval ?? false);
      return prev.map((s) => ({
        ...s,
        finalApproval: s.userId === id ? nextValue : false,
      }));
    });
  }

  function reorder(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || from >= selections.length || to >= selections.length) return;
    updateSelections((prev) => {
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  function handleConfirm() {
    if (!voucherId || assignedUsers.length === 0 || assignMutation.isPending) return;
    assignMutation.mutate({ list: assignedUsers, note: remarks });
  }

  function handleReuse(item: ApprovalHistoryRow) {
    assignMutation.reset();
    setSelections(
      [...item.snapshot]
        .sort((a, b) => a.step_order - b.step_order)
        .filter((u) => userById.has(u.user_id) && u.user_id !== me.user.id && !pendingUserIds.has(u.user_id))
        .map((u) => ({
          userId: u.user_id,
          finalApproval: Boolean(u.is_final_approval),
        })),
    );
    setRemarks(item.remarks ?? "");
  }

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Verify Request">
      <div className="absolute inset-0 bg-gray-900/45 backdrop-blur-[1px]" onClick={handleClose} />
      <div className="relative flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-gray-200 px-5 py-3.5">
          <div>
            <h2 className="text-base font-semibold text-gray-900">
              Verify Request{voucherNo ? ` — ${voucherNo}` : ""}
            </h2>
            <p className="text-xs text-gray-500">
              Pick one or more users, drag or move to set sequence, and mark Final approval per user.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost p-1.5"
            disabled={assignMutation.isPending}
            onClick={handleClose}
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-gray-200 overflow-hidden sm:grid-cols-12 sm:divide-x sm:divide-y-0">
          {/* Left: Available Users */}
          <div className="flex min-h-0 flex-col p-4 sm:col-span-5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-gray-600">
                Users ({filteredUsers.length})
              </span>
              {assignedUsers.length > 0 && (
                <span className="text-xs font-medium text-brand-700">
                  {assignedUsers.length} selected
                </span>
              )}
            </div>

            <div className="relative mb-3">
              <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                className="input pl-8"
                placeholder="Search by name or username..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search user"
              />
            </div>

            <div className="min-h-0 max-h-64 flex-1 overflow-y-auto rounded-lg border border-gray-200">
              {users.isLoading ? (
                <div className="px-3"><Spinner /></div>
              ) : users.error ? (
                <div className="p-3"><ErrorBox error={users.error} /></div>
              ) : filteredUsers.length === 0 ? (
                <div className="p-4 text-center text-sm text-gray-500">No users found.</div>
              ) : (
                <ul className="divide-y divide-gray-100">
                  {filteredUsers.map((u) => {
                    const seqIndex = selectionIndexById.get(u.id);
                    const selected = seqIndex !== undefined;
                    const isPending = pendingUserIds.has(u.id);
                    return (
                      <li key={u.id}>
                        <button
                          type="button"
                          disabled={isPending}
                          onClick={() => toggleUser(u.id)}
                          title={
                            isPending
                              ? "Already assigned and pending action. Can assign again after status changes."
                              : undefined
                          }
                          className={cx(
                            "flex w-full items-center justify-between gap-2.5 px-3 py-2 text-left text-sm transition",
                            isPending
                              ? "cursor-not-allowed bg-amber-50/40 opacity-70"
                              : "hover:bg-gray-50",
                            selected && !isPending && "bg-brand-50/70",
                          )}
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium text-gray-900">{u.name}</p>
                            <p className="truncate text-xs text-gray-500">@{u.username}</p>
                          </div>
                          {isPending ? (
                            <span className="inline-flex shrink-0 items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                              Pending
                            </span>
                          ) : selected ? (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-700 px-2 py-0.5 text-xs font-semibold text-white tabular">
                              <Check size={12} /> #{seqIndex + 1}
                            </span>
                          ) : (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-gray-200 bg-white px-2 py-0.5 text-xs font-medium text-gray-700">
                              <Plus size={12} /> Add
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>

          {/* Right: Sequential Assignment Pipeline */}
          <div className="flex min-h-0 flex-col p-4 sm:col-span-7">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-gray-600">
                Approval Sequence ({assignedUsers.length})
              </span>
              {assignedUsers.length > 0 && (
                <button
                  type="button"
                  className="text-xs text-gray-500 hover:text-gray-800 hover:underline"
                  onClick={() => setSelections([])}
                >
                  Clear all
                </button>
              )}
            </div>

            {currentRequest && (
              <div className="mb-2.5 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs text-amber-900">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="font-semibold">
                    Currently Assigned (Step {currentRequest.current_step} of {currentRequest.total_steps})
                  </span>
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium capitalize text-amber-800">
                    {currentRequest.status.replace("_", " ")}
                  </span>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {[...currentRequest.assignments]
                    .sort((a, b) => a.step_order - b.step_order)
                    .map((a) => (
                      <span
                        key={a.id}
                        className={cx(
                          "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
                          a.status === "approved"
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-white text-amber-900 ring-1 ring-inset ring-amber-300",
                        )}
                      >
                        <span className="tabular">{a.step_order}.</span>
                        <span>{a.user?.name ?? `User #${a.user_id}`}</span>
                        <span className="text-[10px] uppercase opacity-75">({a.status})</span>
                        {a.can_delete && (
                          <button
                            type="button"
                            disabled={removeMutation.isPending}
                            onClick={() => setConfirmRemove({ id: a.id, name: a.user?.name ?? `User #${a.user_id}` })}
                            className="ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full text-red-500 transition hover:bg-red-100 hover:text-red-700 disabled:opacity-40"
                            title="Delete pending assigned user"
                            aria-label={`Delete ${a.user?.name ?? "user"}`}
                          >
                            <Trash2 size={11} />
                          </button>
                        )}
                      </span>
                    ))}
                </div>
                {removeMutation.error && (
                  <div className="mt-2">
                    <ErrorBox error={removeMutation.error} />
                  </div>
                )}
              </div>
            )}

            <div className="min-h-0 max-h-56 flex-1 overflow-y-auto rounded-lg border border-gray-200 bg-gray-50/60 p-2.5">
              {approvals.isLoading && selections.length === 0 ? (
                <div className="flex h-full min-h-36 items-center justify-center"><Spinner /></div>
              ) : assignedUsers.length === 0 ? (
                <div className="flex h-full min-h-36 flex-col items-center justify-center gap-1 px-4 text-center">
                  <p className="text-sm font-medium text-gray-700">No approvers selected yet</p>
                  <p className="text-xs text-gray-500">
                    Click users on the left to assign a single person or build a sequential approval chain.
                  </p>
                </div>
              ) : (
                <ol className="space-y-2">
                  {assignedUsers.map((u, idx) => (
                    <li
                      key={u.id}
                      draggable
                      onDragStart={() => setDragIndex(idx)}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (dragOverIndex !== idx) setDragOverIndex(idx);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (dragIndex !== null) reorder(dragIndex, idx);
                        setDragIndex(null);
                        setDragOverIndex(null);
                      }}
                      onDragEnd={() => {
                        setDragIndex(null);
                        setDragOverIndex(null);
                      }}
                      className={cx(
                        "flex items-center gap-2.5 rounded-lg border bg-white px-2.5 py-2 text-sm shadow-2xs transition",
                        u.finalApproval ? "border-emerald-300 bg-emerald-50/30" : "border-gray-200",
                        dragOverIndex === idx && dragIndex !== idx && "ring-2 ring-brand-500",
                        dragIndex === idx && "opacity-55",
                      )}
                    >
                      <span className="cursor-grab text-gray-400 hover:text-gray-600 active:cursor-grabbing" title="Drag to reorder">
                        <GripVertical size={15} />
                      </span>

                      <span
                        className={cx(
                          "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white tabular",
                          u.finalApproval ? "bg-emerald-600" : "bg-brand-700",
                        )}
                      >
                        {idx + 1}
                      </span>

                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-gray-900">{u.name}</p>
                        <p className="truncate text-xs text-gray-500">
                          @{u.username}
                          {assignedUsers.length > 1 ? ` · Step ${idx + 1}` : ""}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => toggleFinalApproval(u.id)}
                        aria-pressed={u.finalApproval}
                        className={cx(
                          "inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition",
                          u.finalApproval
                            ? "bg-emerald-600 text-white shadow-2xs hover:bg-emerald-700"
                            : "border border-gray-200 bg-gray-50 text-gray-600 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700",
                        )}
                        title="Toggle Final Approval for this user"
                      >
                        <ShieldCheck size={13} />
                        {u.finalApproval ? "Final Approval" : "Set Final"}
                      </button>

                      <div className="flex items-center gap-0.5 border-l border-gray-100 pl-1.5">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => reorder(idx, idx - 1)}
                          className="rounded p-1 text-gray-500 hover:bg-gray-100 disabled:opacity-30"
                          title="Move up"
                          aria-label={`Move ${u.name} up`}
                        >
                          <ArrowUp size={14} />
                        </button>
                        <button
                          type="button"
                          disabled={idx === assignedUsers.length - 1}
                          onClick={() => reorder(idx, idx + 1)}
                          className="rounded p-1 text-gray-500 hover:bg-gray-100 disabled:opacity-30"
                          title="Move down"
                          aria-label={`Move ${u.name} down`}
                        >
                          <ArrowDown size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleUser(u.id)}
                          className="rounded p-1 text-gray-400 hover:bg-red-50 hover:text-red-600"
                          title="Remove"
                          aria-label={`Remove ${u.name}`}
                        >
                          <X size={14} />
                        </button>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </div>

            <div className="mt-3">
              <label htmlFor="verify-request-comment" className="mb-1 block text-xs font-medium text-gray-600">
                Comment (optional)
              </label>
              <input
                id="verify-request-comment"
                className="input"
                maxLength={1000}
                placeholder="Add a comment or instruction for this approval request..."
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
              />
            </div>

            {assignMutation.error && (
              <div className="mt-2">
                <ErrorBox error={assignMutation.error} />
              </div>
            )}
          </div>
        </div>

        {/* Previous History */}
        <div className="border-t border-gray-200 bg-gray-50/70 px-5 py-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-600">
              <History size={14} className="text-gray-500" />
              Previous History ({history.length})
            </span>
            {currentRequest && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800 ring-1 ring-inset ring-amber-200">
                Active Request: Step {currentRequest.current_step} of {currentRequest.total_steps} ({currentRequest.status})
              </span>
            )}
          </div>

          <div className="max-h-40 overflow-y-auto rounded-lg border border-gray-200 bg-white">
            {approvals.isLoading ? (
              <div className="px-3 py-2"><Spinner /></div>
            ) : approvals.error ? (
              <div className="p-3"><ErrorBox error={approvals.error} /></div>
            ) : history.length === 0 ? (
              <p className="px-3 py-3 text-center text-xs text-gray-500">
                No previous verify request history for this voucher.
              </p>
            ) : (
              <ul className="divide-y divide-gray-100">
                {history.map((item, hIdx) => (
                  <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-gray-500">
                        <span className="font-semibold text-gray-700 tabular">#{history.length - hIdx}</span>
                        <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[11px] font-medium capitalize text-gray-700">
                          {item.action}
                        </span>
                        {item.created_at && <span>{formatDateTime(item.created_at, me.preferences)}</span>}
                        {item.actor && (
                          <span>by <strong className="font-medium text-gray-700">{item.actor.name}</strong></span>
                        )}
                      </div>
                      {item.snapshot.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {item.snapshot.map((u, uIdx) => (
                          <span
                            key={`${item.id}-${u.user_id}-${uIdx}`}
                            className={cx(
                              "inline-flex items-center gap-1 rounded-full px-2 py-0.5",
                              u.is_final_approval
                                ? "bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-200"
                                : "bg-gray-100 text-gray-800",
                            )}
                          >
                            <span className="font-semibold text-brand-700 tabular">{u.step_order}.</span>
                            <span>{u.name}</span>
                            {u.is_final_approval && (
                              <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold uppercase text-emerald-700">
                                <ShieldCheck size={10} /> Final
                              </span>
                            )}
                          </span>
                          ))}
                        </div>
                      )}
                      {item.remarks && (
                        <p className="flex items-start gap-1.5 text-xs text-gray-600">
                          <MessageSquareText size={12} className="mt-0.5 shrink-0 text-gray-400" />
                          <span>{item.remarks}</span>
                        </p>
                      )}
                    </div>
                    {(() => {
                      const reusableCount = item.snapshot.filter(
                        (u) => userById.has(u.user_id) && u.user_id !== me.user.id && !pendingUserIds.has(u.user_id),
                      ).length;
                      const reuseDisabled = reusableCount === 0;
                      return (
                        <button
                          type="button"
                          disabled={reuseDisabled}
                          onClick={() => handleReuse(item)}
                          className={cx(
                            "inline-flex shrink-0 items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium",
                            reuseDisabled
                              ? "cursor-not-allowed border-gray-100 bg-gray-50 text-gray-400"
                              : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50",
                          )}
                          title={
                            reuseDisabled
                              ? "Cannot reuse while the assigned user is still pending action"
                              : "Load this sequence into Approval Sequence"
                          }
                        >
                          <RotateCcw size={12} /> Reuse
                        </button>
                      );
                    })()}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-gray-200 bg-gray-50 px-5 py-3">
          <span className="text-xs text-gray-500">
            {assignedUsers.length === 0
              ? "Select at least 1 user to assign."
              : assignedUsers.length === 1
                ? `1 approver selected${assignedUsers[0].finalApproval ? " (Final Approval)" : ""}`
                : `${assignedUsers.length} approvers in sequence`}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={assignMutation.isPending}
              onClick={handleClose}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!voucherId || assignedUsers.length === 0 || assignMutation.isPending}
              onClick={handleConfirm}
            >
              <CheckCircle2 size={15} /> {assignMutation.isPending ? "Assigning..." : `Assign (${assignedUsers.length})`}
            </button>
          </div>
        </div>
      </div>
      </div>

      <ConfirmDialog
        open={Boolean(confirmRemove)}
        danger
        busy={removeMutation.isPending}
        title="Delete pending assigned user?"
        message={
          confirmRemove
            ? `Are you sure you want to remove ${confirmRemove.name} from the pending approval list?`
            : ""
        }
        confirmLabel="Delete"
        onCancel={() => {
          if (!removeMutation.isPending) setConfirmRemove(null);
        }}
        onConfirm={() => {
          if (confirmRemove) removeMutation.mutate(confirmRemove.id);
        }}
      />
    </>
  );
}
