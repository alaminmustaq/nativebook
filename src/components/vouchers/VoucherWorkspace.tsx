"use client";

import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCheck, Download, Plus, Search } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ConfirmDialog, DateInput, ErrorBox, PageHeader, Spinner, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { downloadCsv } from "@/lib/csv";
import { cx, formatDate, formatNumber } from "@/lib/format";
import { useAccounts } from "@/lib/queries";
import { useSession } from "@/lib/session";
import { SOURCE_LABEL, useTypes, type Page, type Voucher } from "@/lib/vouchers";
import { EntryForm } from "./EntryForm";
import { ReceivePaymentForm } from "./ReceivePaymentForm";
import { TransferForm } from "./TransferForm";
import { VoucherDetail } from "./VoucherDetail";
import { VoucherStatus } from "./VoucherStatus";

type Kind = "receive" | "payment" | "transfer" | "entry";
type Editing = { kind: Kind; id: number | null } | null;

const formFor = (source: Voucher["source"]): Kind => (source === "receive" || source === "payment" || source === "transfer" ? source : "entry");

/**
 * The list screen for one voucher module: filters, status, paging, CSV export,
 * bulk approval, and the drawers for create, view, edit, verify, reject and reverse.
 */
export function VoucherWorkspace({ kind, sources, title, description, newLabel }: { kind: Kind; sources: string[]; title: string; description: string; newLabel: string }) {
  const { me, can } = useSession();
  const p = me.preferences;
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const toast = useToast();
  const types = useTypes();
  const accounts = useAccounts();
  const accountById = useMemo(() => new Map((accounts.data ?? []).map((a) => [a.id, a])), [accounts.data]);
  const [filters, setFilters] = useState({ source: "", status: "", from: "", to: "", transaction_type_id: "", search: "", office_id: "all" });
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState<number | "all">(25);
  const [editing, setEditing] = useState<Editing>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [approving, setApproving] = useState(false);

  const moduleKey = kind === "entry" ? "all" : kind;
  const scope = moduleKey === "all" ? ("all" as const) : undefined;
  const canView = can(`transactions.${moduleKey}.view`);
  const canCreate = can(`transactions.${moduleKey}.create`);
  const canVerifyOthers = can("vouchers.verify");
  const canVerifySelf = can("vouchers.verify_self");
  const canVerify = canVerifyOthers || canVerifySelf;

  // Open a voucher from a link such as ?voucher=12 (dashboard, reports, ledgers).
  useEffect(() => {
    if (!canView) return;
    const id = Number(params.get("voucher"));
    if (id) setViewing(id);
    if (params.get("new") === "1" && canCreate) setEditing({ kind, id: null });
  }, [params, kind, canView, canCreate]);

  useEffect(() => {
    const t = setTimeout(() => {
      setFilters((f) => ({ ...f, search }));
      setPage(1);
      setSelected(new Set());
    }, 350);
    return () => clearTimeout(t);
  }, [search]);

  const query = { ...filters, source: sources.length ? sources.join(",") : filters.source, scope, page, per_page: perPage };
  const list = useQuery({
    queryKey: ["vouchers", query],
    queryFn: () => api<Page<Voucher>>("/vouchers", { query }),
    placeholderData: keepPreviousData,
    enabled: canView,
  });

  const moduleTypes = (types.data ?? []).filter((t) => kind === "entry" || t.module === kind || (kind === "transfer" && t.module === "journal"));
  const set = (patch: Partial<typeof filters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
    setSelected(new Set());
  };
  const isMoney = kind === "receive" || kind === "payment";

  const isMaker = (v: Voucher) => v.created_by?.id === me.user.id || v.updated_by?.id === me.user.id;
  const isVerifiable = (v: Voucher) =>
    v.status === "draft" && !v.rejection_reason && (isMaker(v) ? canVerifySelf : canVerifyOthers);

  const verifiableOnPage = useMemo(
    () => (list.data?.data ?? []).filter((v) => isVerifiable(v)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [list.data?.data, me.user.id, canVerifyOthers, canVerifySelf],
  );
  const allChecked = verifiableOnPage.length > 0 && verifiableOnPage.every((v) => selected.has(v.id));
  const nonDraftFilter = filters.status === "verified" || filters.status === "reversed" || filters.status === "rejected";
  const verifiableTotal = list.data?.verifiable_count ?? verifiableOnPage.length;
  const approveDisabled = selected.size === 0 && (!list.data?.total || nonDraftFilter || verifiableTotal === 0);

  function toggleRow(id: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function runApprove() {
    setApproving(true);
    try {
      const body = selected.size
        ? { ids: Array.from(selected) }
        : {
            all: true,
            source: query.source || undefined,
            status: filters.status || undefined,
            from: filters.from || undefined,
            to: filters.to || undefined,
            transaction_type_id: filters.transaction_type_id || undefined,
            search: filters.search || undefined,
            office_id: filters.office_id || undefined,
          };
      const res = await api<{ verified: number; skipped: number; failed: { voucher_no: string; message: string }[]; voucher_numbers: string[] }>("/vouchers/verify-bulk", {
        method: "POST",
        body,
      });
      await queryClient.invalidateQueries({ queryKey: ["vouchers"] });
      await queryClient.invalidateQueries({ queryKey: ["voucher"] });
      await queryClient.invalidateQueries({ queryKey: ["kpis"] });
      setSelected(new Set());
      setConfirmApprove(false);
      if (res.failed.length > 0) {
        toast.error(`${res.verified} approved, ${res.failed.length} failed (${res.failed[0].voucher_no}: ${res.failed[0].message}).`);
      } else {
        toast.success(`${res.verified} voucher${res.verified === 1 ? "" : "s"} approved.${res.skipped ? ` ${res.skipped} skipped.` : ""}`);
      }
    } catch (e) {
      toast.error(e);
      setConfirmApprove(false);
    } finally {
      setApproving(false);
    }
  }

  const renderAccountCell = (acc?: { id: number; code: string; title: string } | null) => {
    if (!acc) return null;
    const full = accountById.get(acc.id);
    const parent = full?.parent_id ? accountById.get(full.parent_id) : undefined;
    return (
      <div className="min-w-0">
        <span className="block truncate" title={acc.title}>{acc.title}</span>
        <span className="flex items-start justify-between gap-2 text-[11px] text-gray-500">
          <span className="shrink-0 tabular">{acc.code}</span>
          {parent && (
            <span className="min-w-0 text-right leading-tight">
              <span className="block truncate">Control: {parent.title}</span>
              <span className="block tabular">{parent.code}</span>
            </span>
          )}
        </span>
      </div>
    );
  };

  function closeDetail() {
    setViewing(null);
    if (params.get("voucher")) router.replace(window.location.pathname);
  }

  async function exportCsv() {
    const all = await api<Page<Voucher>>("/vouchers", { query: { ...query, page: 1, per_page: "all" } });
    downloadCsv(`${title.toLowerCase().replace(/\s+/g, "-")}`,
      ["Voucher No", "Date", "Source", "Type", "Transaction", "Payee", "Debit account", "Credit account", "Amount", "Deduction", "Net", "Status", "Prepared by", "Verified by", "Narration"],
      all.data.map((v) => [v.voucher_no, v.voucher_date, SOURCE_LABEL[v.source] ?? v.source, v.transaction_type?.name, v.transaction_definition?.name, v.payee?.name,
      v.debit_account?.title, v.credit_account?.title, v.total_amount, v.total_deduction, v.net_amount,
      v.status === "draft" && v.rejection_reason ? "rejected" : v.status, v.created_by?.name, v.verified_by?.name, v.narration ?? v.remarks]));
  }

  if (!canView) {
    return (
      <div className="mx-auto max-w-7xl">
        <PageHeader title={title} description={description} />
        <div className="card p-8 text-center text-sm text-gray-600">You do not have permission to view this page.</div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title={title} description={description}
        actions={<>
          {canVerify && (
            <button
              className="btn btn-secondary"
              onClick={() => setConfirmApprove(true)}
              disabled={approveDisabled}
              title={approveDisabled ? "All matching vouchers are already verified (no eligible drafts)" : selected.size ? "Approve (verify) selected draft vouchers" : "Approve (verify) all eligible draft vouchers matching the filters"}
            >
              <CheckCheck size={15} />{" "}
              {selected.size
                ? `Approve Vouchers (${selected.size} selected)`
                : filters.status === "draft" && verifiableTotal > 0
                  ? `Approve Vouchers (${verifiableTotal})`
                  : "Approve Vouchers"}
            </button>
          )}
          <button className="btn btn-secondary" onClick={exportCsv} disabled={!list.data?.total}><Download size={15} /> CSV</button>
          {canCreate && <button className="btn btn-primary" onClick={() => setEditing({ kind, id: null })}><Plus size={16} /> {newLabel}</button>}
        </>} />

      <div className="card mb-4 flex flex-nowrap items-center gap-2.5 p-3 overflow-x-auto whitespace-nowrap">
        <div className="relative min-w-[180px] max-w-[260px] flex-1 shrink-0">
          <Search size={15} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
          <input className="input pl-8" placeholder="Search voucher no, narration..." value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
        </div>
        {sources.length === 0 && (
          <select className="input w-40 shrink-0" value={filters.source} onChange={(e) => set({ source: e.target.value })} aria-label="Source">
            <option value="">All sources</option>
            {Object.entries(SOURCE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        )}
        <select className="input w-36 shrink-0" value={filters.status} onChange={(e) => set({ status: e.target.value })} aria-label="Status">
          <option value="">All statuses</option>
          <option value="draft">Draft</option>
          <option value="rejected">Rejected</option>
          <option value="verified">Verified</option>
          <option value="reversed">Reversed</option>
        </select>
        <select className="input w-44 shrink-0" value={filters.transaction_type_id} onChange={(e) => set({ transaction_type_id: e.target.value })} aria-label="Transaction type">
          <option value="">All types</option>
          {moduleTypes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <DateInput wrapperClassName="w-36 shrink-0" value={filters.from} onChange={(v) => set({ from: v })} aria-label="Date from" title="Date from" />
        <DateInput wrapperClassName="w-36 shrink-0" value={filters.to} onChange={(v) => set({ to: v })} aria-label="Date to" title="Date to" />
        {me.offices.length > 1 && (
          <select className="input w-52 shrink-0" value={filters.office_id} onChange={(e) => set({ office_id: e.target.value })} aria-label="Office">
            <option value="all">All offices</option>
            <option value="">Current office</option>
            {me.offices.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        )}
      </div>

      {list.error ? <ErrorBox error={list.error} /> : !list.data ? <Spinner /> : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  {canVerify && (
                    <th className="w-8">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-brand-700"
                        aria-label="Select all verifiable vouchers"
                        checked={allChecked}
                        disabled={verifiableOnPage.length === 0}
                        title={verifiableOnPage.length === 0 ? "No eligible draft vouchers on this page" : "Select all eligible drafts on this page"}
                        onChange={() =>
                          setSelected((prev) => {
                            const next = new Set(prev);
                            if (allChecked) {
                              verifiableOnPage.forEach((v) => next.delete(v.id));
                            } else {
                              verifiableOnPage.forEach((v) => next.add(v.id));
                            }
                            return next;
                          })
                        }
                      />
                    </th>
                  )}
                  <th>Voucher No</th><th>Date</th>
                  {kind === "entry" && <th>Source</th>}
                  <th>Type</th>
                  {!isMoney && <><th>Debit account</th><th>Credit account</th></>}
                  <th className="text-right">{isMoney ? "Net amount" : "Amount"}</th>
                  <th>Status</th><th>Prepared by</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {list.data.data.length === 0 && (
                  <tr><td colSpan={11} className="py-10 text-center text-gray-500">No vouchers match. {canCreate && <button className="text-brand-700 underline" onClick={() => setEditing({ kind, id: null })}>{newLabel}</button>}</td></tr>
                )}
                {list.data.data.map((v) => {
                  const verifiable = isVerifiable(v);
                  const disabledReason =
                    v.status !== "draft"
                      ? `Voucher ${v.voucher_no} is ${v.status}. Only draft vouchers can be verified.`
                      : v.rejection_reason
                        ? `Voucher ${v.voucher_no} was rejected. Its maker must edit and save it again first.`
                        : isMaker(v)
                          ? `You cannot verify ${v.voucher_no} because you created or last edited it.`
                          : `You do not have permission to verify vouchers created by others.`;
                  return (
                    <tr key={v.id} className={cx("cursor-pointer hover:bg-gray-50", selected.has(v.id) && "bg-brand-50")} onClick={() => setViewing(v.id)}>
                      {canVerify && (
                        <td
                          className={verifiable ? "cursor-pointer" : "cursor-not-allowed"}
                          title={verifiable ? "Select for approval" : disabledReason}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!verifiable) {
                              toast.error(disabledReason);
                              return;
                            }
                            if ((e.target as HTMLElement).tagName !== "INPUT") {
                              toggleRow(v.id);
                            }
                          }}
                        >
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-brand-700"
                            aria-label={`Select voucher ${v.voucher_no}`}
                            disabled={!verifiable}
                            checked={selected.has(v.id)}
                            onChange={() => toggleRow(v.id)}
                          />
                        </td>
                      )}
                      <td className="font-medium text-brand-800 tabular">{v.voucher_no}</td>
                      <td className="whitespace-nowrap">{formatDate(v.voucher_date, p)}</td>
                      {kind === "entry" && <td>{SOURCE_LABEL[v.source] ?? v.source}</td>}
                      <td>{v.transaction_type?.name}</td>
                      {!isMoney && (
                        <>
                          <td className="max-w-64">{renderAccountCell(v.debit_account)}</td>
                          <td className="max-w-64">{renderAccountCell(v.credit_account)}</td>
                        </>
                      )}
                      <td className="text-right tabular">{formatNumber(isMoney ? v.net_amount : v.total_amount, p)}</td>
                      <td><VoucherStatus voucher={v} /></td>
                      <td className="text-gray-600">{v.created_by?.name}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {list.data.total > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 px-4 py-2.5 text-sm text-gray-600">
              <span>{list.data.total} vouchers. Page {list.data.current_page} of {list.data.last_page}</span>
              <span className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 text-xs text-gray-600">
                  Rows per page
                  <select
                    className="input h-7 w-20 py-0 text-xs"
                    value={perPage}
                    onChange={(e) => {
                      setPerPage(e.target.value === "all" ? "all" : Number(e.target.value));
                      setPage(1);
                      setSelected(new Set());
                    }}
                  >
                    {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
                    <option value="all">All</option>
                  </select>
                </label>
                {list.data.last_page > 1 && (
                  <>
                    <button className="btn btn-secondary py-1" disabled={page <= 1} onClick={() => { setPage((x) => x - 1); setSelected(new Set()); }}>Previous</button>
                    <button className="btn btn-secondary py-1" disabled={page >= list.data.last_page} onClick={() => { setPage((x) => x + 1); setSelected(new Set()); }}>Next</button>
                  </>
                )}
              </span>
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmApprove}
        busy={approving}
        title={selected.size ? `Approve ${selected.size} selected voucher${selected.size === 1 ? "" : "s"}?` : "Approve all matching draft vouchers?"}
        confirmLabel={selected.size ? `Approve (${selected.size} selected)` : "Approve Vouchers"}
        onCancel={() => !approving && setConfirmApprove(false)}
        onConfirm={runApprove}
        message={
          selected.size
            ? `${selected.size} selected draft voucher${selected.size === 1 ? "" : "s"} will be verified. Verified vouchers count immediately in balances and reports and can no longer be edited as drafts.`
            : `All eligible draft vouchers${filters.search || filters.transaction_type_id || filters.from || filters.to || filters.source ? " matching the filters" : ""} will be verified.`
        }
      />

      {viewing !== null && !editing && (
        <VoucherDetail id={viewing} scope={scope} onClose={closeDetail} onOpen={(id) => setViewing(id)} onEdit={(v) => setEditing({ kind: formFor(v.source), id: v.id })} />
      )}
      {editing && (editing.kind === "receive" || editing.kind === "payment") && (
        <ReceivePaymentForm module={editing.kind} voucherId={editing.id} scope={scope} onClose={() => setEditing(null)} onSaved={(v) => { setEditing(null); setViewing(v.id); }} />
      )}
      {editing?.kind === "transfer" && <TransferForm voucherId={editing.id} scope={scope} onClose={() => setEditing(null)} onSaved={(v) => { setEditing(null); setViewing(v.id); }} />}
      {editing?.kind === "entry" && <EntryForm voucherId={editing.id} scope={scope} onClose={() => setEditing(null)} onSaved={(v) => { setEditing(null); setViewing(v.id); }} />}
    </div>
  );
}
