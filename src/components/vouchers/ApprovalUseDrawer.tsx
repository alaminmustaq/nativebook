"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  FileText,
  GripVertical,
  History,
  MessageSquareText,
  Plus,
  Printer,
  Search,
  Send,
  ShieldCheck,
  UserPlus,
  X,
  XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Drawer, ErrorBox, Spinner, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { cx, formatDate, formatDateTime, formatNumber } from "@/lib/format";
import { useSession } from "@/lib/session";
import { SOURCE_LABEL, type Voucher } from "@/lib/vouchers";
import { VoucherPrint, type PrintableVoucher } from "./VoucherPrint";
import { VoucherStatus } from "./VoucherStatus";

export type ApprovalStepSummary = {
  id: number;
  user_id: number;
  step_order: number;
  is_final_approval: boolean;
  status: string;
  acted_at: string | null;
  remarks: string | null;
  user: { id: number; name: string; username: string } | null;
};

export type ApprovalUseItem = {
  id: number;
  approval_request_id: number;
  voucher_id: number;
  step_order: number;
  is_final_approval: boolean;
  assignment_status: string;
  acted_at: string | null;
  assignment_remarks: string | null;
  request_status: string;
  current_step: number;
  total_steps: number;
  request_remarks: string | null;
  requested_at: string | null;
  requested_by: { id: number; name: string; username: string } | null;
  is_my_turn: boolean;
  has_final_assigned: boolean;
  has_next_step: boolean;
  can_assign_next: boolean;
  can_approve: boolean;
  can_final_approve: boolean;
  can_reject: boolean;
  voucher_summary: {
    id: number;
    voucher_no: string;
    voucher_date: string;
    source: Voucher["source"];
    status: Voucher["status"];
    rejection_reason: string | null;
    net_amount: number;
    total_amount: number;
    narration: string | null;
    office: { id: number; name: string } | null;
    transaction_type: { id: number; code: number; name: string } | null;
    payee: { id: number; name: string; type: string } | null;
    created_by: { id: number; name: string } | null;
  };
  steps: ApprovalStepSummary[];
};

type ApprovalHistoryRow = {
  id: number;
  action: string;
  remarks: string | null;
  created_at: string | null;
  actor: { id: number; name: string; username: string } | null;
  snapshot: {
    user_id: number;
    name: string;
    username: string;
    step_order: number;
    is_final_approval: boolean;
    status?: string;
  }[];
};

type ApprovalUser = {
  id: number;
  name: string;
  username: string;
  email: string | null;
  status: "active" | "inactive";
};

type NextSelection = { userId: number; finalApproval: boolean };

type VoucherDetailPayload = {
  assignment: ApprovalUseItem;
  voucher: Voucher;
  printable: PrintableVoucher;
  histories: ApprovalHistoryRow[];
};

export function ApprovalUseDrawer({
  assignmentId,
  onClose,
}: {
  assignmentId: number | null;
  onClose: () => void;
}) {
  const { me } = useSession();
  const toast = useToast();
  const queryClient = useQueryClient();
  const p = me.preferences;

  const [viewMode, setViewMode] = useState<"details" | "pdf">("details");
  const [remarks, setRemarks] = useState("");
  const [showAssignNext, setShowAssignNext] = useState(false);
  const [userSearch, setUserSearch] = useState("");
  const [nextSelections, setNextSelections] = useState<NextSelection[]>([]);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["approval-use-voucher", assignmentId],
    queryFn: () =>
      api<{ data: VoucherDetailPayload }>(`/approval-use/${assignmentId}/voucher`).then((r) => r.data),
    enabled: assignmentId !== null,
    staleTime: 0,
  });

  const usersQuery = useQuery({
    queryKey: ["approval-use-users"],
    queryFn: () => api<{ data: ApprovalUser[] }>("/approval-use/users").then((r) => r.data),
    enabled: assignmentId !== null && showAssignNext,
  });

  function refreshAll(updated?: VoucherDetailPayload) {
    if (updated && assignmentId !== null) {
      queryClient.setQueryData(["approval-use-voucher", assignmentId], updated);
    }
    queryClient.invalidateQueries({ queryKey: ["approval-use-list"] });
    queryClient.invalidateQueries({ queryKey: ["approval-summary"] });
    queryClient.invalidateQueries({ queryKey: ["vouchers"] });
    queryClient.invalidateQueries({ queryKey: ["kpis"] });
  }

  const approveMutation = useMutation({
    mutationFn: () =>
      api<{ data: VoucherDetailPayload }>(`/approval-use/${assignmentId}/approve`, {
        method: "POST",
        body: { remarks: remarks.trim() || null },
      }),
    onSuccess: (res) => {
      refreshAll(res.data);
      setRemarks("");
      setActionError(null);
      toast.success(
        res.data.assignment.is_final_approval
          ? `Voucher ${res.data.voucher.voucher_no} final approved & verified.`
          : `Step ${res.data.assignment.step_order} approved and forwarded.`,
      );
    },
    onError: (e: unknown) => {
      setActionError(e instanceof Error ? e.message : "Failed to approve.");
    },
  });

  const rejectMutation = useMutation({
    mutationFn: () => {
      const trimmed = remarks.trim();
      if (!trimmed) {
        return Promise.reject(new Error("Please enter a comment/reason before rejecting."));
      }
      return api<{ data: VoucherDetailPayload }>(`/approval-use/${assignmentId}/reject`, {
        method: "POST",
        body: { remarks: trimmed },
      });
    },
    onSuccess: (res) => {
      refreshAll(res.data);
      setRemarks("");
      setActionError(null);
      toast.success(`Voucher ${res.data.voucher.voucher_no} rejected.`);
    },
    onError: (e: unknown) => {
      setActionError(e instanceof Error ? e.message : "Failed to reject.");
    },
  });

  const assignNextMutation = useMutation({
    mutationFn: () =>
      api<{ data: VoucherDetailPayload }>(`/approval-use/${assignmentId}/assign-next`, {
        method: "POST",
        body: {
          assignments: nextSelections.map((s) => ({
            user_id: s.userId,
            final_approval: s.finalApproval,
          })),
          remarks: remarks.trim() || null,
        },
      }),
    onSuccess: (res) => {
      refreshAll(res.data);
      setNextSelections([]);
      setShowAssignNext(false);
      setRemarks("");
      setUserSearch("");
      setActionError(null);
      toast.success(`Assigned next approver for ${res.data.voucher.voucher_no}.`);
    },
    onError: (e: unknown) => {
      setActionError(e instanceof Error ? e.message : "Failed to assign next person.");
    },
  });

  const item = q.data?.assignment;
  const v = q.data?.voucher;
  const histories = q.data?.histories ?? [];

  const excludedUserIds = useMemo(() => {
    const ids = new Set<number>([me.user.id]);
    for (const s of item?.steps ?? []) {
      ids.add(s.user_id);
    }
    if (item?.voucher_summary.created_by?.id) {
      ids.add(item.voucher_summary.created_by.id);
    }
    if (item?.requested_by?.id) {
      ids.add(item.requested_by.id);
    }
    return ids;
  }, [me.user.id, item?.steps, item?.voucher_summary.created_by?.id, item?.requested_by?.id]);

  const userById = useMemo(
    () => new Map((usersQuery.data ?? []).map((u) => [u.id, u])),
    [usersQuery.data],
  );

  const availableUsers = useMemo(() => {
    const query = userSearch.trim().toLowerCase();
    return (usersQuery.data ?? [])
      .filter((u) => !excludedUserIds.has(u.id))
      .filter((u) => !query || u.name.toLowerCase().includes(query) || u.username.toLowerCase().includes(query));
  }, [usersQuery.data, excludedUserIds, userSearch]);

  const busy = approveMutation.isPending || rejectMutation.isPending || assignNextMutation.isPending;

  function toggleNextUser(id: number) {
    setNextSelections((prev) =>
      prev.some((s) => s.userId === id)
        ? prev.filter((s) => s.userId !== id)
        : [...prev, { userId: id, finalApproval: false }],
    );
  }

  function toggleNextFinal(id: number) {
    setNextSelections((prev) => {
      const target = prev.find((s) => s.userId === id);
      const nextValue = !(target?.finalApproval ?? false);
      return prev.map((s) => ({
        ...s,
        finalApproval: s.userId === id ? nextValue : false,
      }));
    });
  }

  function reorderNext(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || from >= nextSelections.length || to >= nextSelections.length) return;
    setNextSelections((prev) => {
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  function handleClose() {
    if (busy) return;
    setViewMode("details");
    setRemarks("");
    setShowAssignNext(false);
    setNextSelections([]);
    setUserSearch("");
    setActionError(null);
    onClose();
  }

  const debit = (v?.lines ?? []).reduce((s, l) => s + l.debit, 0);
  const credit = (v?.lines ?? []).reduce((s, l) => s + l.credit, 0);
  const narration =
    v?.narration ||
    v?.remarks ||
    Array.from(new Set((v?.lines ?? []).map((l) => l.narration?.trim()).filter(Boolean))).join("; ");

  return (
    <Drawer
      open={assignmentId !== null}
      title={v ? `Voucher ${v.voucher_no}` : "Approval Voucher"}
      onClose={handleClose}
      size="lg"
      footer={
        <>
          {v && (
            <a className="btn btn-secondary" href={`/print/voucher/${v.id}`} target="_blank" rel="noreferrer">
              <Printer size={15} /> Print / PDF
            </a>
          )}
          <button type="button" className="btn btn-secondary mr-auto" disabled={busy} onClick={handleClose}>
            Close
          </button>
          {item?.is_my_turn && (
            <>
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy}
                onClick={() => {
                  setActionError(null);
                  rejectMutation.mutate();
                }}
              >
                <XCircle size={15} /> {rejectMutation.isPending ? "Rejecting..." : "Reject"}
              </button>

              {item.can_assign_next && !showAssignNext && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => {
                    setActionError(null);
                    setShowAssignNext(true);
                  }}
                >
                  <UserPlus size={15} /> Assign Next Person
                </button>
              )}

              {item.can_final_approve ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => {
                    setActionError(null);
                    approveMutation.mutate();
                  }}
                >
                  <ShieldCheck size={15} /> {approveMutation.isPending ? "Approving..." : "Final Approve"}
                </button>
              ) : item.can_approve ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => {
                    setActionError(null);
                    approveMutation.mutate();
                  }}
                >
                  <CheckCircle2 size={15} /> {approveMutation.isPending ? "Approving..." : "Approve & Forward"}
                </button>
              ) : null}
            </>
          )}
        </>
      }
    >
      {q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorBox error={q.error} />
      ) : v && item ? (
        <div className="space-y-5">
          {/* View mode switch: Details vs PDF Preview */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 pb-3">
            <div className="inline-flex rounded-lg border border-gray-200 bg-gray-100 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode("details")}
                className={cx(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition",
                  viewMode === "details" ? "bg-white text-gray-900 shadow-2xs" : "text-gray-600 hover:text-gray-900",
                )}
              >
                <FileText size={13} /> Details
              </button>
              <button
                type="button"
                onClick={() => setViewMode("pdf")}
                className={cx(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition",
                  viewMode === "pdf" ? "bg-white text-gray-900 shadow-2xs" : "text-gray-600 hover:text-gray-900",
                )}
              >
                <Printer size={13} /> Voucher PDF View
              </button>
            </div>
            <a
              href={`/print/voucher/${v.id}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline"
            >
              <Printer size={13} /> Open full PDF / Print
            </a>
          </div>

          {viewMode === "pdf" && q.data?.printable ? (
            <div className="overflow-x-auto rounded-lg border border-gray-200 bg-gray-100 p-3 sm:p-4">
              <div className="mx-auto max-w-[210mm] bg-white shadow">
                <VoucherPrint v={q.data.printable} prefs={p} />
              </div>
            </div>
          ) : (
            <>
          {/* Voucher badges */}
          <div className="flex flex-wrap items-center gap-2">
            <VoucherStatus voucher={v} />
            <span className="badge bg-gray-100 text-gray-700">{SOURCE_LABEL[v.source]}</span>
            {v.transaction_type && (
              <span className="badge bg-gray-100 text-gray-700">{v.transaction_type.name}</span>
            )}
            <span className="badge bg-brand-50 text-brand-700">
              Your Step: {item.step_order} of {item.total_steps}
            </span>
            {item.is_final_approval && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200">
                <ShieldCheck size={12} /> Final Approver
              </span>
            )}
          </div>

          {item.is_my_turn && item.is_final_approval && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-sm text-emerald-900">
              You are assigned as the <strong>Final Approver</strong>. You cannot assign another person. Clicking <strong>Final Approve</strong> will finalize this approval and verify the voucher.
            </div>
          )}

          {item.is_my_turn && !item.is_final_approval && item.has_final_assigned && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-sm text-amber-900">
              A <strong>Final Approver</strong> is already assigned later in this sequence, so no additional person can be assigned. Review the voucher and click <strong>Approve & Forward</strong>.
            </div>
          )}

          {/* Voucher header fields */}
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
            <InfoItem label="Voucher date" value={formatDate(v.voucher_date, p)} />
            <InfoItem label="Office" value={item.voucher_summary.office?.name} />
            {v.transaction_definition && <InfoItem label="Transaction" value={v.transaction_definition.name} />}
            {v.header_account && (
              <InfoItem
                label={v.source === "receive" ? "Debit account" : "Credit account"}
                value={`${v.header_account.title} (${v.header_account.code})`}
              />
            )}
            {v.payee && (
              <InfoItem
                label={v.payee.type.charAt(0).toUpperCase() + v.payee.type.slice(1)}
                value={v.payee.name}
              />
            )}
            {v.work_order_no && <InfoItem label="Work order no" value={v.work_order_no} />}
            {v.instrument_no && (
              <InfoItem
                label={v.instrument_type === "cheque" ? "Cheque no" : "Instrument no"}
                value={`${v.instrument_no}${v.instrument_date ? `, ${formatDate(v.instrument_date, p)}` : ""}`}
              />
            )}
            {v.ref_advice_no && <InfoItem label="Ref. advice no" value={v.ref_advice_no} />}
            {v.reference && (
              <InfoItem
                label="Reference"
                value={`${v.reference}${v.reference_date ? `, ${formatDate(v.reference_date, p)}` : ""}`}
              />
            )}
            {v.batch_no && <InfoItem label="Batch no" value={v.batch_no} />}
            {narration && (
              <div className="col-span-2 sm:col-span-3">
                <InfoItem label="Narration" value={narration} />
              </div>
            )}
          </dl>

          {/* Voucher lines */}
          <div className="overflow-x-auto rounded-md border border-gray-200">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Account</th>
                  <th className="text-right">Debit</th>
                  <th className="text-right">Credit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {[...(v.lines ?? [])]
                  .sort((a, b) => {
                    const aRank = a.debit > 0 && a.credit <= 0 ? 0 : a.debit > 0 ? 1 : 2;
                    const bRank = b.debit > 0 && b.credit <= 0 ? 0 : b.debit > 0 ? 1 : 2;
                    return aRank - bRank || (a.line_no ?? 0) - (b.line_no ?? 0);
                  })
                  .map((l) => (
                    <tr key={l.id}>
                      <td>
                        <span className="block">{l.account?.title}</span>
                        <span className="text-xs text-gray-500 tabular">
                          {l.account?.code}
                          {l.deduction_type && ` . ${l.deduction_type}`}
                          {l.cost_center && ` . ${l.cost_center.name}`}
                        </span>
                      </td>
                      <td className="text-right tabular">{l.debit ? formatNumber(l.debit, p) : ""}</td>
                      <td className="text-right tabular">{l.credit ? formatNumber(l.credit, p) : ""}</td>
                    </tr>
                  ))}
              </tbody>
              <tfoot>
                <tr className="bg-gray-50 font-semibold">
                  <td className="text-right">Total</td>
                  <td className="text-right tabular">{formatNumber(debit, p)}</td>
                  <td className="text-right tabular">{formatNumber(credit, p)}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          {(v.source === "receive" || v.source === "payment") && (
            <p className="text-right text-sm text-gray-700">
              Total {formatNumber(v.total_amount, p)} less deductions {formatNumber(v.total_deduction, p)} ={" "}
              <strong className="tabular">net {formatNumber(v.net_amount, p)}</strong>
            </p>
          )}

            </>
          )}

          {/* Comment / Action Box when it's this user's turn */}
          {item.is_my_turn && (
            <div className="space-y-3 rounded-lg border border-gray-200 bg-gray-50/70 p-3.5">
              <div>
                <label htmlFor="approval-use-comment" className="mb-1 block text-xs font-medium text-gray-700">
                  Your Comment / Remarks (required for Reject)
                </label>
                <input
                  id="approval-use-comment"
                  className="input bg-white"
                  maxLength={1000}
                  placeholder="Write an approval or forwarding comment..."
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                />
              </div>

              {/* Assign Next Person Builder (only if !has_final_assigned && !is_final_approval) */}
              {item.can_assign_next && showAssignNext && (
                <div className="space-y-3 rounded-lg border border-brand-200 bg-white p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wide text-brand-800">
                      Assign Next Person in Sequence
                    </span>
                    <button
                      type="button"
                      className="text-xs text-gray-500 hover:text-gray-800 hover:underline"
                      onClick={() => {
                        setShowAssignNext(false);
                        setNextSelections([]);
                      }}
                    >
                      Cancel assign
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                    <div className="space-y-2 sm:col-span-5">
                      <div className="relative">
                        <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
                        <input
                          className="input pl-8 text-sm"
                          placeholder="Search user..."
                          value={userSearch}
                          onChange={(e) => setUserSearch(e.target.value)}
                        />
                      </div>
                      <div className="max-h-48 overflow-y-auto rounded-md border border-gray-200">
                        {usersQuery.isLoading ? (
                          <div className="p-2"><Spinner /></div>
                        ) : availableUsers.length === 0 ? (
                          <p className="p-3 text-center text-xs text-gray-500">No more users available to assign.</p>
                        ) : (
                          <ul className="divide-y divide-gray-100">
                            {availableUsers.map((u) => {
                              const idx = nextSelections.findIndex((s) => s.userId === u.id);
                              const selected = idx !== -1;
                              return (
                                <li key={u.id}>
                                  <button
                                    type="button"
                                    onClick={() => toggleNextUser(u.id)}
                                    className={cx(
                                      "flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-gray-50",
                                      selected && "bg-brand-50/70",
                                    )}
                                  >
                                    <div className="min-w-0">
                                      <p className="truncate font-medium text-gray-900">{u.name}</p>
                                      <p className="truncate text-[11px] text-gray-500">@{u.username}</p>
                                    </div>
                                    {selected ? (
                                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-brand-700 px-1.5 py-0.5 text-[11px] font-semibold text-white">
                                        <Check size={10} /> #{item.step_order + idx + 1}
                                      </span>
                                    ) : (
                                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-gray-200 px-1.5 py-0.5 text-[11px] font-medium text-gray-700">
                                        <Plus size={10} /> Add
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

                    <div className="flex flex-col justify-between space-y-2 sm:col-span-7">
                      <div className="max-h-48 flex-1 overflow-y-auto rounded-md border border-gray-200 bg-gray-50/60 p-2">
                        {nextSelections.length === 0 ? (
                          <p className="py-10 text-center text-xs text-gray-500">
                            Select next approver(s) on the left.
                          </p>
                        ) : (
                          <ol className="space-y-1.5">
                            {nextSelections.map((sel, idx) => {
                              const u = userById.get(sel.userId);
                              if (!u) return null;
                              return (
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
                                    if (dragIndex !== null) reorderNext(dragIndex, idx);
                                    setDragIndex(null);
                                    setDragOverIndex(null);
                                  }}
                                  onDragEnd={() => {
                                    setDragIndex(null);
                                    setDragOverIndex(null);
                                  }}
                                  className={cx(
                                    "flex items-center gap-2 rounded-md border bg-white px-2 py-1.5 text-xs",
                                    sel.finalApproval ? "border-emerald-300 bg-emerald-50/30" : "border-gray-200",
                                    dragOverIndex === idx && dragIndex !== idx && "ring-2 ring-brand-500",
                                  )}
                                >
                                  <GripVertical size={13} className="cursor-grab text-gray-400" />
                                  <span
                                    className={cx(
                                      "flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-white tabular",
                                      sel.finalApproval ? "bg-emerald-600" : "bg-brand-700",
                                    )}
                                  >
                                    {item.step_order + idx + 1}
                                  </span>
                                  <span className="min-w-0 flex-1 truncate font-medium text-gray-900">{u.name}</span>
                                  <button
                                    type="button"
                                    onClick={() => toggleNextFinal(u.id)}
                                    className={cx(
                                      "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
                                      sel.finalApproval
                                        ? "bg-emerald-600 text-white"
                                        : "border border-gray-200 bg-gray-50 text-gray-600 hover:border-emerald-300 hover:text-emerald-700",
                                    )}
                                  >
                                    <ShieldCheck size={11} />
                                    {sel.finalApproval ? "Final" : "Set Final"}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={idx === 0}
                                    onClick={() => reorderNext(idx, idx - 1)}
                                    className="p-0.5 text-gray-500 disabled:opacity-30"
                                  >
                                    <ArrowUp size={12} />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={idx === nextSelections.length - 1}
                                    onClick={() => reorderNext(idx, idx + 1)}
                                    className="p-0.5 text-gray-500 disabled:opacity-30"
                                  >
                                    <ArrowDown size={12} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => toggleNextUser(u.id)}
                                    className="p-0.5 text-gray-400 hover:text-red-600"
                                  >
                                    <X size={12} />
                                  </button>
                                </li>
                              );
                            })}
                          </ol>
                        )}
                      </div>

                      <div className="flex justify-end">
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={nextSelections.length === 0 || busy}
                          onClick={() => {
                            setActionError(null);
                            assignNextMutation.mutate();
                          }}
                        >
                          <Send size={14} />{" "}
                          {assignNextMutation.isPending
                            ? "Forwarding..."
                            : `Approve & Assign Next (${nextSelections.length})`}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {actionError && <p className="text-sm text-red-600" role="alert">{actionError}</p>}
            </div>
          )}

          {/* Current Approval Sequence */}
          <div className="rounded-lg border border-gray-200 p-3.5">
            <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-gray-600">
              Approval Sequence
            </h3>
            <ol className="space-y-2">
              {item.steps.map((step) => {
                const isCurrent =
                  ["pending", "in_progress"].includes(item.request_status) &&
                  step.step_order === item.current_step;
                return (
                  <li
                    key={step.id}
                    className={cx(
                      "flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs",
                      isCurrent ? "border-amber-300 bg-amber-50/50" : "border-gray-200 bg-white",
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={cx(
                          "flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold text-white tabular",
                          step.status === "approved"
                            ? "bg-emerald-600"
                            : step.status === "rejected"
                              ? "bg-red-600"
                              : isCurrent
                                ? "bg-amber-600"
                                : "bg-gray-400",
                        )}
                      >
                        {step.step_order}
                      </span>
                      <span className="font-medium text-gray-900">{step.user?.name ?? `User #${step.user_id}`}</span>
                      {step.is_final_approval && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-inset ring-emerald-200">
                          <ShieldCheck size={11} /> Final Approval
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-gray-500">
                      <span className="capitalize font-medium">{step.status}</span>
                      {step.acted_at && <span>{formatDateTime(step.acted_at, p)}</span>}
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>

          {/* Approval History */}
          <div className="rounded-lg border border-gray-200 p-3.5">
            <h3 className="mb-2.5 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-600">
              <History size={14} /> Approval History ({histories.length})
            </h3>
            {histories.length === 0 ? (
              <p className="text-xs text-gray-500">No approval history recorded yet.</p>
            ) : (
              <ul className="divide-y divide-gray-100">
                {histories.map((h, i) => (
                  <li key={h.id} className="space-y-1 py-2 text-xs first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center gap-2 text-gray-500">
                      <span className="font-semibold text-gray-700 tabular">#{histories.length - i}</span>
                      <span className="rounded bg-gray-100 px-1.5 py-0.5 font-medium capitalize text-gray-700">
                        {h.action.replace("_", " ")}
                      </span>
                      {h.created_at && <span>{formatDateTime(h.created_at, p)}</span>}
                      {h.actor && <span>by <strong className="text-gray-700">{h.actor.name}</strong></span>}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {h.snapshot.map((u, idx) => (
                        <span
                          key={`${h.id}-${u.user_id}-${idx}`}
                          className={cx(
                            "inline-flex items-center gap-1 rounded-full px-2 py-0.5",
                            u.is_final_approval
                              ? "bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-200"
                              : "bg-gray-100 text-gray-800",
                          )}
                        >
                          <span className="font-semibold text-brand-700 tabular">{u.step_order}.</span>
                          <span>{u.name}</span>
                          {u.is_final_approval && <span className="text-[10px] font-semibold uppercase">Final</span>}
                        </span>
                      ))}
                    </div>
                    {h.remarks && (
                      <p className="flex items-start gap-1.5 text-gray-600">
                        <MessageSquareText size={12} className="mt-0.5 shrink-0 text-gray-400" />
                        <span>{h.remarks}</span>
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </Drawer>
  );
}

function InfoItem({ label, value }: { label: string; value?: string | null }) {
  return (
    <div>
      <dt className="text-xs text-gray-500">{label}</dt>
      <dd className="text-gray-900">{value || "-"}</dd>
    </div>
  );
}
