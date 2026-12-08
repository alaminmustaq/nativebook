"use client";

import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Clock, Eye, Printer, ShieldCheck, XCircle } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ApprovalUseDrawer, type ApprovalUseItem } from "@/components/vouchers/ApprovalUseDrawer";
import { VoucherStatus } from "@/components/vouchers/VoucherStatus";
import { ErrorBox, PageHeader, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { cx, formatDate, formatDateTime, formatNumber } from "@/lib/format";
import { useSession } from "@/lib/session";
import { SOURCE_LABEL } from "@/lib/vouchers";

type FilterTab = "pending" | "all" | "completed";

export default function ApprovalUsePage() {
  const { me, can } = useSession();
  const canDynamicVerification = can("vouchers.dynamic_verification");
  const p = me.preferences;
  const router = useRouter();
  const searchParams = useSearchParams();
  const assignmentParam = searchParams.get("assignment");
  const [tab, setTab] = useState<FilterTab>("pending");
  const [openAssignmentId, setOpenAssignmentId] = useState<number | null>(null);

  const q = useQuery({
    queryKey: ["approval-use-list"],
    queryFn: () =>
      api<{ data: ApprovalUseItem[]; meta: { pending_count: number; total_count: number } }>("/approval-use"),
    enabled: canDynamicVerification,
  });

  const rows = useMemo(() => q.data?.data ?? [], [q.data?.data]);

  useEffect(() => {
    if (!assignmentParam) return;
    const parsed = Number(assignmentParam);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    setOpenAssignmentId(parsed);
    const match = rows.find((r) => r.id === parsed);
    if (match && !match.is_my_turn) {
      setTab(match.assignment_status !== "pending" ? "completed" : "all");
    }
  }, [assignmentParam, rows]);
  const pendingCount = useMemo(() => rows.filter((r) => r.is_my_turn).length, [rows]);
  const completedCount = useMemo(
    () => rows.filter((r) => r.assignment_status !== "pending").length,
    [rows],
  );

  const filtered = useMemo(() => {
    if (tab === "pending") return rows.filter((r) => r.is_my_turn);
    if (tab === "completed") return rows.filter((r) => r.assignment_status !== "pending");
    return rows;
  }, [rows, tab]);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Voucher Approvals"
        description="Vouchers assigned to you for verification, next-person assignment, or final approval."
      />

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setTab("pending")}
          className={cx(
            "rounded-full px-3.5 py-1.5 text-sm font-medium transition",
            tab === "pending"
              ? "bg-brand-700 text-white"
              : "border border-gray-200 bg-white text-gray-700 hover:bg-gray-50",
          )}
        >
          Pending My Action ({pendingCount})
        </button>
        <button
          type="button"
          onClick={() => setTab("all")}
          className={cx(
            "rounded-full px-3.5 py-1.5 text-sm font-medium transition",
            tab === "all"
              ? "bg-brand-700 text-white"
              : "border border-gray-200 bg-white text-gray-700 hover:bg-gray-50",
          )}
        >
          All Assigned ({rows.length})
        </button>
        <button
          type="button"
          onClick={() => setTab("completed")}
          className={cx(
            "rounded-full px-3.5 py-1.5 text-sm font-medium transition",
            tab === "completed"
              ? "bg-brand-700 text-white"
              : "border border-gray-200 bg-white text-gray-700 hover:bg-gray-50",
          )}
        >
          Completed ({completedCount})
        </button>
      </div>

      {!canDynamicVerification ? (
        <div className="card p-6 text-sm text-red-700" role="alert">
          You do not have the Dynamic Verification permission to view Voucher Approvals.
        </div>
      ) : q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorBox error={q.error} />
      ) : filtered.length === 0 ? (
        <div className="card flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
          <span className="rounded-full bg-gray-100 p-3 text-gray-500">
            <ShieldCheck size={24} />
          </span>
          <h3 className="text-sm font-semibold text-gray-900">
            {tab === "pending"
              ? "No vouchers awaiting your approval"
              : "No assigned approval requests found"}
          </h3>
          <p className="max-w-md text-xs text-gray-500">
            {tab === "pending"
              ? "When someone assigns a voucher verify request to you, it will appear here."
              : "Switch tabs or wait for a voucher approval request assigned to your account."}
          </p>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Voucher</th>
                  <th>Date</th>
                  <th>Office / Payee</th>
                  <th className="text-right">Amount</th>
                  <th>Your Step</th>
                  <th>Requested By</th>
                  <th>Approval Status</th>
                  <th className="text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filtered.map((item) => {
                  const vs = item.voucher_summary;
                  return (
                    <tr key={item.id} className={item.is_my_turn ? "bg-amber-50/25" : undefined}>
                      <td>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            className="font-semibold text-brand-700 hover:underline tabular"
                            onClick={() => setOpenAssignmentId(item.id)}
                          >
                            {vs.voucher_no}
                          </button>
                          <VoucherStatus voucher={{ status: vs.status, rejection_reason: vs.rejection_reason }} />
                        </div>
                        <p className="text-xs text-gray-500">
                          {SOURCE_LABEL[vs.source]}
                          {vs.transaction_type ? ` · ${vs.transaction_type.name}` : ""}
                        </p>
                      </td>
                      <td className="whitespace-nowrap tabular">{formatDate(vs.voucher_date, p)}</td>
                      <td>
                        <p className="text-gray-900">{vs.office?.name ?? "-"}</p>
                        <p className="truncate max-w-xs text-xs text-gray-500">
                          {vs.payee?.name || vs.narration || "-"}
                        </p>
                      </td>
                      <td className="text-right font-medium tabular">
                        {formatNumber(vs.net_amount || vs.total_amount, p)}
                      </td>
                      <td>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="badge bg-gray-100 text-gray-800 tabular">
                            Step {item.step_order}/{item.total_steps}
                          </span>
                          {item.is_final_approval && (
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200">
                              <ShieldCheck size={11} /> Final
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        <p className="text-gray-900">{item.requested_by?.name ?? "-"}</p>
                        {item.requested_at && (
                          <p className="text-xs text-gray-500">{formatDateTime(item.requested_at, p)}</p>
                        )}
                      </td>
                      <td>
                        {item.is_my_turn ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                            <Clock size={12} /> Awaiting You
                          </span>
                        ) : item.assignment_status === "approved" ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                            <CheckCircle2 size={12} /> Approved
                          </span>
                        ) : item.assignment_status === "rejected" ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-0.5 text-xs font-medium text-red-700">
                            <XCircle size={12} /> Rejected
                          </span>
                        ) : item.request_status === "cancelled" ? (
                          <span className="badge bg-gray-100 text-gray-600">Superseded</span>
                        ) : item.request_status === "rejected" ? (
                          <span className="badge bg-red-50 text-red-700">Request Rejected</span>
                        ) : (
                          <span className="badge bg-gray-100 text-gray-700">
                            Waiting Step {item.current_step}
                          </span>
                        )}
                      </td>
                      <td className="text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <a
                            href={`/print/voucher/${vs.id}`}
                            target="_blank"
                            rel="noreferrer"
                            className="btn btn-secondary"
                            title="Open Voucher PDF / Print View"
                          >
                            <Printer size={14} /> PDF
                          </a>
                          <button
                            type="button"
                            className={item.is_my_turn ? "btn btn-primary" : "btn btn-secondary"}
                            onClick={() => setOpenAssignmentId(item.id)}
                          >
                            <Eye size={14} /> {item.is_my_turn ? "View & Act" : "View"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <ApprovalUseDrawer
        assignmentId={openAssignmentId}
        onClose={() => {
          setOpenAssignmentId(null);
          if (assignmentParam) {
            router.replace("/approval-use");
          }
        }}
      />
    </div>
  );
}
