"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Download, Plus, Search } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { DateInput, ErrorBox, PageHeader, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { downloadCsv } from "@/lib/csv";
import { formatDate, formatNumber } from "@/lib/format";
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
 * and the drawers for create, view, edit, verify, reject and reverse.
 */
export function VoucherWorkspace({ kind, sources, title, description, newLabel }: { kind: Kind; sources: string[]; title: string; description: string; newLabel: string }) {
  const { me, can } = useSession();
  const p = me.preferences;
  const router = useRouter();
  const params = useSearchParams();
  const types = useTypes();
  const accounts = useAccounts();
  const accountById = useMemo(() => new Map((accounts.data ?? []).map((a) => [a.id, a])), [accounts.data]);
  const [filters, setFilters] = useState({ source: "", status: "", from: "", to: "", transaction_type_id: "", search: "", office_id: "all" });
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState<number | "all">(25);
  const [editing, setEditing] = useState<Editing>(null);
  const [viewing, setViewing] = useState<number | null>(null);

  // Open a voucher from a link such as ?voucher=12 (dashboard, reports, ledgers).
  useEffect(() => {
    const id = Number(params.get("voucher"));
    if (id) setViewing(id);
    if (params.get("new") === "1" && can("vouchers.create")) setEditing({ kind, id: null });
  }, [params, kind, can]);

  useEffect(() => {
    const t = setTimeout(() => { setFilters((f) => ({ ...f, search })); setPage(1); }, 350);
    return () => clearTimeout(t);
  }, [search]);

  const query = { ...filters, source: sources.length ? sources.join(",") : filters.source, page, per_page: perPage };
  const list = useQuery({
    queryKey: ["vouchers", query],
    queryFn: () => api<Page<Voucher>>("/vouchers", { query }),
    placeholderData: keepPreviousData,
  });

  const moduleTypes = (types.data ?? []).filter((t) => kind === "entry" || t.module === kind || (kind === "transfer" && t.module === "journal"));
  const set = (patch: Partial<typeof filters>) => { setFilters((f) => ({ ...f, ...patch })); setPage(1); };
  const isMoney = kind === "receive" || kind === "payment";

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

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title={title} description={description}
        actions={<>
          <button className="btn btn-secondary" onClick={exportCsv} disabled={!list.data?.total}><Download size={15} /> CSV</button>
          {can("vouchers.create") && <button className="btn btn-primary" onClick={() => setEditing({ kind, id: null })}><Plus size={16} /> {newLabel}</button>}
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
                  <tr><td colSpan={10} className="py-10 text-center text-gray-500">No vouchers match. {can("vouchers.create") && <button className="text-brand-700 underline" onClick={() => setEditing({ kind, id: null })}>{newLabel}</button>}</td></tr>
                )}
                {list.data.data.map((v) => (
                  <tr key={v.id} className="cursor-pointer hover:bg-gray-50" onClick={() => setViewing(v.id)}>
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
                ))}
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
                    }}
                  >
                    {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
                    <option value="all">All</option>
                  </select>
                </label>
                {list.data.last_page > 1 && (
                  <>
                    <button className="btn btn-secondary py-1" disabled={page <= 1} onClick={() => setPage((x) => x - 1)}>Previous</button>
                    <button className="btn btn-secondary py-1" disabled={page >= list.data.last_page} onClick={() => setPage((x) => x + 1)}>Next</button>
                  </>
                )}
              </span>
            </div>
          )}
        </div>
      )}

      {viewing !== null && !editing && (
        <VoucherDetail id={viewing} onClose={closeDetail} onOpen={(id) => setViewing(id)} onEdit={(v) => setEditing({ kind: formFor(v.source), id: v.id })} />
      )}
      {editing && (editing.kind === "receive" || editing.kind === "payment") && (
        <ReceivePaymentForm module={editing.kind} voucherId={editing.id} onClose={() => setEditing(null)} onSaved={(v) => { setEditing(null); setViewing(v.id); }} />
      )}
      {editing?.kind === "transfer" && <TransferForm voucherId={editing.id} onClose={() => setEditing(null)} onSaved={(v) => { setEditing(null); setViewing(v.id); }} />}
      {editing?.kind === "entry" && <EntryForm voucherId={editing.id} onClose={() => setEditing(null)} onSaved={(v) => { setEditing(null); setViewing(v.id); }} />}
    </div>
  );
}
