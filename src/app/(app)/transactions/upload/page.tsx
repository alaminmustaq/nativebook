"use client";

import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Check, Download, Eraser, Send, Upload } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { ConfirmDialog, DateInput, Drawer, ErrorBox, Field, PageHeader, SaveButton, Spinner, useToast } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { downloadCsv } from "@/lib/csv";
import { cx, formatDate, formatNumber } from "@/lib/format";
import { useAccounts } from "@/lib/queries";
import { useSession } from "@/lib/session";
import type { Account } from "@/lib/types";
import { today, type Page } from "@/lib/vouchers";

type UploadMode = "single" | "multiple";

type Row = {
  id: number; sl_no: number; txn_date: string; source: string | null; description: string | null; invoice_no: string | null;
  upload_mode?: UploadMode; debit: number; credit: number;
  account: { id: number; code: string; title: string } | null; contra_account: { id: number; code: string; title: string } | null;
  type: { id: number; code: number; name: string } | null; status: "staged" | "posted"; voucher: { id: number; voucher_no: string; status: string } | null;
};
type PostResult = { vouchers: number; voucher_numbers: string[]; failed: { sl_no: string; row_ids?: number[]; message: string }[] };
type PostChunkResult = PostResult & { failed_row_ids?: number[]; posted_rows?: number; processed_rows?: number; remaining_staged?: number };

const SINGLE_TEMPLATE_HEADERS = [
  "SL",
  "Txn Date",
  "Description",
  "Debit",
  "Credit",
  "GL A/C No",
  "Contra GL A/C No",
];

const MULTIPLE_TEMPLATE_HEADERS = [
  "Voucher No",
  "SL",
  "Txn Date",
  "Description",
  "Debit",
  "Credit",
  "GL A/C No",
];

const IGNORED_PREVIEW_HEADERS = new Set([
  "glacname",
  "contraglacname",
  "glaccountname",
  "contraaccountname",
  "contraacname",
]);
const isIgnoredPreviewHeader = (h: string) =>
  IGNORED_PREVIEW_HEADERS.has(h.toLowerCase().replace(/[^a-z0-9]/g, ""));

function buildSampleTemplates(accounts: Account[]) {
  const posting = accounts.filter((a) => a.is_posting && a.status === "active");
  const pick = (prefixes: string[], excludeId?: number) =>
    posting.find((a) => a.id !== excludeId && prefixes.some((p) => a.code.startsWith(p)))
    ?? posting.find((a) => a.id !== excludeId);

  const bank = pick(["1-1-11", "1-1-10"]);
  const otherBank = pick(["1-1-11", "1-1-10"], bank?.id) ?? bank;
  const receivable = pick(["1-1-20", "1-1-13"], bank?.id) ?? otherBank;
  const expense1 = pick(["5-2-10", "5-2-20", "5-"], bank?.id) ?? receivable;
  const expense2 = pick(["5-2-20", "5-2-10", "5-"], expense1?.id ?? bank?.id) ?? expense1;
  const expense3 = pick(["5-2-20", "5-2-10", "5-"], expense2?.id ?? expense1?.id) ?? expense1;

  const gl = (acc: Account | undefined, fallbackCode: string): string =>
    acc ? (acc.gl_id || acc.code) : fallbackCode;

  const bCode = gl(bank, "2200");
  const b2Code = gl(otherBank, "1020");
  const arCode = gl(receivable, "610");
  const ex1Code = gl(expense1, "6101");
  const ex2Code = gl(expense2, "6300");
  const ex3Code = gl(expense3, "6400");

  const sampleDate = formatDate(today());

  const singleRows: (string | number)[][] = [
    [1, sampleDate, "Bank charge payment", 0, 500, bCode, ex2Code],
    [2, sampleDate, "Receivable collection", 50000, 0, bCode, arCode],
    [3, sampleDate, "Bank to bank transfer", 120000, 0, bCode, b2Code],
  ];

  const multipleRows: (string | number)[][] = [
    ["V-001", 1, sampleDate, "Salary payment", 10000, 0, ex1Code],
    ["V-001", 2, sampleDate, "Bank charges", 500, 0, ex2Code],
    ["V-001", 3, sampleDate, "Office expenses", 2000, 0, ex3Code],
    ["V-001", 4, sampleDate, "Bank payment total", 0, 12500, bCode],
    ["V-002", 1, sampleDate, "Payment 1", 0, 50000, arCode],
    ["V-002", 2, sampleDate, "Payment 2", 0, 25000, arCode],
    ["V-002", 3, sampleDate, "Deposit to bank", 75000, 0, bCode],
  ];

  return { singleRows, multipleRows };
}

export default function UploadPage() {
  const { me, can } = useSession();
  const canView = can("transactions.upload.view");
  const canCreate = can("transactions.upload.create");
  const canDelete = can("transactions.upload.delete");
  const p = me.preferences;
  const toast = useToast();
  const queryClient = useQueryClient();
  const accounts = useAccounts();
  const [filters, setFilters] = useState({ txn_date: "", upload_mode: "", status: "staged" });
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState<number | "all">(50);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [wizard, setWizard] = useState(false);
  const [confirm, setConfirm] = useState<"clear" | "post" | null>(null);
  const [busy, setBusy] = useState(false);
  const [postProgress, setPostProgress] = useState<{ total: number; processed: number; vouchers: number; failed: number } | null>(null);
  const cancelPostRef = useRef(false);
  const [result, setResult] = useState<PostResult | null>(null);

  const templates = useMemo(() => buildSampleTemplates(accounts.data ?? []), [accounts.data]);

  const query = { ...filters, page, per_page: perPage };
  const rows = useQuery({ queryKey: ["import-rows", query], queryFn: () => api<Page<Row>>("/import-rows", { query }), placeholderData: keepPreviousData, enabled: canView });
  const staged = (rows.data?.data ?? []).filter((r) => r.status === "staged");
  const totalStagedAvailable = filters.status === "staged" ? (rows.data?.total ?? staged.length) : staged.length;
  const allChecked = staged.length > 0 && staged.every((r) => selected.has(r.id));
  const set = (patch: Partial<typeof filters>) => { setFilters((f) => ({ ...f, ...patch })); setPage(1); setSelected(new Set()); };
  const filteredTotals = (rows.data?.data ?? []).reduce((s, r) => ({ d: s.d + r.debit, c: s.c + r.credit }), { d: 0, c: 0 });

  const downloadTemplate = (kind: UploadMode) => {
    if (kind === "single") {
      downloadCsv("transaction-upload-single-format", SINGLE_TEMPLATE_HEADERS, templates.singleRows);
    } else {
      downloadCsv("transaction-upload-multiple-format", MULTIPLE_TEMPLATE_HEADERS, templates.multipleRows);
    }
  };

  async function act() {
    setBusy(true);
    const allNumbers: string[] = [];
    const allFailed: PostResult["failed"] = [];
    let totalVouchers = 0;

    try {
      if (confirm === "clear") {
        const r = await api<{ deleted: number }>("/import-rows/clear", {
          method: "POST",
          body: selected.size
            ? { ids: Array.from(selected) }
            : { txn_date: filters.txn_date || undefined, upload_mode: filters.upload_mode || undefined },
        });
        toast.success(`${r.deleted} staged row${r.deleted === 1 ? "" : "s"} cleared.`);
      } else {
        const totalTarget = selected.size
          ? selected.size
          : (filters.status === "staged" ? (rows.data?.total ?? staged.length) : staged.length);
        cancelPostRef.current = false;
        setPostProgress({ total: totalTarget, processed: 0, vouchers: 0, failed: 0 });

        const excludeIds: number[] = [];
        let processedCount = 0;
        const baseBody = selected.size
          ? { ids: Array.from(selected) }
          : { txn_date: filters.txn_date || undefined, upload_mode: filters.upload_mode || undefined, status: "staged" };

        let hasMore = true;
        while (hasMore && !cancelPostRef.current) {
          const chunk = await api<PostChunkResult>("/import-rows/post", {
            method: "POST",
            body: {
              ...baseBody,
              limit_groups: 25,
              exclude_ids: excludeIds.length ? excludeIds : undefined,
            },
          });
          totalVouchers += chunk.vouchers;
          allNumbers.push(...chunk.voucher_numbers);
          allFailed.push(...chunk.failed);
          if (chunk.failed_row_ids?.length) {
            excludeIds.push(...chunk.failed_row_ids);
          }
          const chunkProcessed = chunk.processed_rows ?? ((chunk.posted_rows ?? 0) + (chunk.failed_row_ids?.length ?? 0));
          processedCount += chunkProcessed;
          const remaining = chunk.remaining_staged ?? 0;
          const effectiveTotal = Math.max(totalTarget, processedCount + remaining);
          setPostProgress({
            total: effectiveTotal,
            processed: processedCount,
            vouchers: totalVouchers,
            failed: allFailed.length,
          });
          hasMore = remaining > 0 && chunkProcessed > 0;
        }

        if (totalVouchers === 0 && allFailed.length === 0 && processedCount === 0) {
          toast.error("There are no pending rows to generate vouchers from.");
        } else {
          setResult({ vouchers: totalVouchers, voucher_numbers: allNumbers, failed: allFailed });
          queryClient.invalidateQueries({ queryKey: ["vouchers"] });
          if (totalVouchers > 0 && allFailed.length === 0) {
            toast.success(`${totalVouchers} draft voucher${totalVouchers === 1 ? "" : "s"} created.`);
          }
        }
      }
      setSelected(new Set());
      setConfirm(null);
      setPage(1);
      await queryClient.invalidateQueries({ queryKey: ["import-rows"] });
    } catch (e) {
      if (totalVouchers > 0 || allFailed.length > 0) {
        setResult({ vouchers: totalVouchers, voucher_numbers: allNumbers, failed: allFailed });
        queryClient.invalidateQueries({ queryKey: ["vouchers"] });
        await queryClient.invalidateQueries({ queryKey: ["import-rows"] });
      }
      toast.error(e);
      setConfirm(null);
    } finally {
      setPostProgress(null);
      setBusy(false);
    }
  }

  if (!canView) {
    return (
      <div className="mx-auto max-w-7xl">
        <PageHeader title="Transaction Data Upload" description="Upload transactions in Multiple or Single mode." />
        <div className="card p-8 text-center text-sm text-gray-600">You do not have permission to view this page.</div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="Transaction Data Upload"
        description="Upload transactions in Multiple mode (rows with the same Voucher No and date combined into one balanced Journal Voucher, no Contra GL A/C needed) or Single mode (one Journal Voucher per row; Voucher No is auto-generated)."
        actions={<>
          <button type="button" className="btn btn-secondary" onClick={() => downloadTemplate("single")} title="Download Single Format CSV (1 voucher per row, auto Voucher No)">
            <Download size={15} /> Single Format
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => downloadTemplate("multiple")} title="Download Multiple Format CSV (multiple rows per voucher, no Contra GL A/C)">
            <Download size={15} /> Multiple Format
          </button>
          {canDelete && <button className="btn btn-danger" onClick={() => setConfirm("clear")} disabled={!rows.data?.total || filters.status === "posted"} title="Remove selected or filtered pending rows"><Eraser size={15} /> {selected.size ? `Clear Selected (${selected.size})` : "Clear Pending"}</button>}
          {canCreate && <button className="btn btn-secondary" onClick={() => setConfirm("post")} disabled={filters.status === "posted" || (filters.status === "staged" ? !totalStagedAvailable : !staged.length && !(rows.data?.total ?? 0))} title="Step 2: Create draft Journal Vouchers from pending rows"><Send size={15} /> {selected.size ? `Generate Vouchers (${selected.size} selected)` : totalStagedAvailable > 0 ? `Generate Vouchers (${totalStagedAvailable})` : "Generate Vouchers"}</button>}
          {canCreate && <button className="btn btn-primary" onClick={() => setWizard(true)} title="Step 1: Upload and validate a CSV file"><Upload size={15} /> Upload CSV</button>}
        </>} />

      {result && (
        <div className={cx("mb-4 rounded-md border px-4 py-3 text-sm", result.failed.length ? "border-amber-200 bg-amber-50 text-amber-900" : "border-brand-100 bg-brand-50 text-brand-900")}>
          <p className="font-semibold">{result.vouchers} draft voucher{result.vouchers === 1 ? "" : "s"} created{result.voucher_numbers.length ? `: ${result.voucher_numbers.slice(0, 12).join(", ")}${result.voucher_numbers.length > 12 ? " and more" : ""}` : ""}.</p>
          {result.vouchers > 0 && <p className="mt-0.5">They wait for verification under <Link className="underline" href="/transactions/all">All Transactions</Link>.</p>}
          {result.failed.length > 0 && (
            <div className="mt-2 max-h-48 space-y-1 overflow-y-auto rounded border border-amber-200 bg-white/70 p-2 text-xs">
              {result.failed.map((f, i) => <p key={i}>Rows {f.sl_no}: {f.message}</p>)}
            </div>
          )}
          <button className="mt-1 text-xs underline" onClick={() => setResult(null)}>Dismiss</button>
        </div>
      )}

      <div className="card mb-4 flex flex-wrap items-end gap-3 p-3">
        <Field label="Txn. date" htmlFor="u-date"><DateInput id="u-date" wrapperClassName="w-40" value={filters.txn_date} onChange={(v) => set({ txn_date: v })} /></Field>
        <Field label="Upload mode" htmlFor="u-mode">
          <select id="u-mode" className="input w-40" value={filters.upload_mode} onChange={(e) => set({ upload_mode: e.target.value })}>
            <option value="">All modes</option>
            <option value="multiple">Multiple</option>
            <option value="single">Single</option>
          </select>
        </Field>
        <Field label="Status" htmlFor="u-status">
          <select id="u-status" className="input w-40" value={filters.status} onChange={(e) => set({ status: e.target.value })}>
            <option value="staged">Pending</option><option value="posted">Voucher created</option><option value="">All</option>
          </select>
        </Field>
      </div>

      {rows.error ? <ErrorBox error={rows.error} /> : !rows.data ? <Spinner /> : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th className="w-8"><input type="checkbox" className="h-4 w-4 accent-brand-700" aria-label="Select all" checked={allChecked} disabled={!staged.length}
                    onChange={() => setSelected(allChecked ? new Set() : new Set(staged.map((r) => r.id)))} /></th>
                  <th>SL</th><th>Txn date</th><th>Voucher / Inv No</th><th>Mode</th><th>Description</th><th>GL A/C</th><th>Contra GL A/C</th><th>Type</th>
                  <th className="text-right">Debit</th><th className="text-right">Credit</th><th>Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.data.data.length === 0 && <tr><td colSpan={12} className="py-10 text-center text-gray-500">No rows yet. Click &quot;Upload CSV&quot; to import a file.</td></tr>}
                {rows.data.data.map((r) => (
                  <tr key={r.id} className={cx(selected.has(r.id) && "bg-brand-50")}>
                    <td><input type="checkbox" className="h-4 w-4 accent-brand-700" aria-label={`Select row ${r.sl_no}`} disabled={r.status !== "staged"} checked={selected.has(r.id)}
                      onChange={() => setSelected((s) => { const n = new Set(s); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })} /></td>
                    <td className="tabular">{r.sl_no}</td>
                    <td className="whitespace-nowrap">{formatDate(r.txn_date, p)}</td>
                    <td className="whitespace-nowrap">
                      {r.invoice_no ?? <span className="text-gray-400">Auto</span>}
                      {r.source && <span className="block text-[11px] text-gray-500">{r.source}</span>}
                    </td>
                    <td>
                      <span className={cx("badge", r.upload_mode === "single" ? "bg-sky-50 text-sky-800" : "bg-brand-50 text-brand-800")}>
                        {r.upload_mode === "single" ? "Single" : "Multiple"}
                      </span>
                    </td>
                    <td className="max-w-56 truncate" title={r.description ?? ""}>{r.description}</td>
                    <td title={r.account?.title}><span className="block tabular text-xs">{r.account?.code}</span>{r.account?.title}</td>
                    <td title={r.contra_account?.title}>
                      {r.contra_account
                        ? (<><span className="block tabular text-xs">{r.contra_account.code}</span>{r.contra_account.title}</>)
                        : <span className="text-gray-400">—</span>}
                    </td>
                    <td>{r.type?.code}</td>
                    <td className="text-right tabular">{r.debit ? formatNumber(r.debit, p) : ""}</td>
                    <td className="text-right tabular">{r.credit ? formatNumber(r.credit, p) : ""}</td>
                    <td>{r.status === "posted" && r.voucher ? <Link className="text-brand-700 underline" href={`/transactions/all?voucher=${r.voucher.id}`}>{r.voucher.voucher_no}</Link> : <span className="badge bg-amber-50 text-amber-800">Pending</span>}</td>
                  </tr>
                ))}
              </tbody>
              {rows.data.data.length > 0 && (
                <tfoot><tr className="bg-gray-50 font-semibold"><td colSpan={9} className="text-right">Total on this page</td><td className="text-right tabular">{formatNumber(filteredTotals.d, p)}</td><td className="text-right tabular">{formatNumber(filteredTotals.c, p)}</td><td /></tr></tfoot>
              )}
            </table>
          </div>
          {rows.data.total > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 px-4 py-2.5 text-sm text-gray-600">
              <span>{rows.data.total} rows. Page {rows.data.current_page} of {rows.data.last_page}</span>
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
                {rows.data.last_page > 1 && (
                  <>
                    <button className="btn btn-secondary py-1" disabled={page <= 1} onClick={() => setPage((x) => x - 1)}>Previous</button>
                    <button className="btn btn-secondary py-1" disabled={page >= rows.data.last_page} onClick={() => setPage((x) => x + 1)}>Next</button>
                  </>
                )}
              </span>
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirm !== null}
        busy={busy}
        danger={confirm === "clear"}
        onCancel={() => {
          if (busy && confirm === "post") {
            cancelPostRef.current = true;
          } else if (!busy) {
            setConfirm(null);
          }
        }}
        onConfirm={act}
        title={confirm === "clear" ? (selected.size ? "Clear selected pending rows?" : "Clear pending rows?") : "Generate draft vouchers?"}
        confirmLabel={
          confirm === "clear"
            ? "Clear"
            : postProgress
              ? `Generating ${postProgress.processed}/${postProgress.total || "?"}`
              : "Generate Vouchers"
        }
        message={confirm === "clear"
          ? selected.size
            ? `${selected.size} selected pending row${selected.size === 1 ? "" : "s"} will be removed. Rows already converted to vouchers are kept.`
            : `All pending rows${filters.txn_date || filters.upload_mode ? " matching the filters" : ""} for this office will be removed. Rows already converted to vouchers are kept.`
          : postProgress ? (
            <div className="space-y-2">
              <p>
                Generating vouchers in batches… <span className="font-semibold tabular">{postProgress.processed}</span>
                {postProgress.total > 0 ? ` of ${postProgress.total}` : ""} rows processed
                {" "}({postProgress.vouchers} draft voucher{postProgress.vouchers === 1 ? "" : "s"} created{postProgress.failed > 0 ? `, ${postProgress.failed} failed` : ""}).
              </p>
              <div className="h-2 w-full overflow-hidden rounded-full bg-gray-200">
                <div
                  className="h-full bg-brand-700 transition-all duration-200"
                  style={{ width: `${postProgress.total > 0 ? Math.min(100, Math.round((postProgress.processed / postProgress.total) * 100)) : 25}%` }}
                />
              </div>
              <p className="text-xs text-gray-500">Click Cancel to stop cleanly after the current batch.</p>
            </div>
          ) : selected.size
            ? `${selected.size} selected pending rows will be converted into draft Journal Vouchers according to their upload mode (Single: 1 voucher per row; Multiple: grouped by Voucher No and date).`
            : `${totalStagedAvailable > 0 ? `All ${totalStagedAvailable} pending rows` : "Every pending row"}${filters.txn_date || filters.upload_mode ? " matching the filters" : ""} will be converted into draft Journal Vouchers according to its upload mode.`} />

      {wizard && (
        <UploadWizard
          onClose={() => setWizard(false)}
          onDownloadTemplate={downloadTemplate}
          onLoaded={() => { queryClient.invalidateQueries({ queryKey: ["import-rows"] }); set({ status: "staged" }); }}
        />
      )}
    </div>
  );
}

type UploadResponse = {
  batch_id: number; upload_mode: UploadMode; headers: string[]; preview: string[][]; total_rows: number;
  suggested_mapping: Record<string, number>; targets: { key: string; label: string; required: boolean }[]; date_formats: string[];
};
type PreviewPage = { data: string[][]; total: number; current_page: number; per_page: number; last_page: number };
type Validation = { total: number; valid: number; error_count: number; errors: { row: number; message: string }[] };
type HighlightedErrorRow = { dataIdx: number; fileRow: number; message: string };

const DATE_LABEL: Record<string, string> = { auto: "Detect automatically", "Y-m-d": "2026-07-31", "d/m/Y": "31/07/2026", "m/d/Y": "07/31/2026", "d-m-Y": "31-07-2026", "d-M-Y": "31-Jul-2026", "d-M-y": "31-Jul-26", "d.m.Y": "31.07.2026" };
const STEPS = ["Upload file", "Map & preview", "Validate rows", "Import summary"];

function UploadWizard({
  onClose,
  onDownloadTemplate,
  onLoaded,
}: {
  onClose: () => void;
  onDownloadTemplate: (kind: UploadMode) => void;
  onLoaded: () => void;
}) {
  const toast = useToast();
  const [step, setStep] = useState(0);
  const [uploadMode, setUploadMode] = useState<UploadMode>("multiple");
  const [mode] = useState<"file" | "paste">("file");
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState("");
  const [opts] = useState({ separator: ",", enclosure: '"', first_row_headers: true, charset: "UTF-8" });
  const [upload, setUpload] = useState<UploadResponse | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [dateFormat, setDateFormat] = useState("auto");
  const [previewRows, setPreviewRows] = useState<string[][]>([]);
  const [previewStart, setPreviewStart] = useState(0);
  const [previewPage, setPreviewPage] = useState(1);
  const [previewPerPage, setPreviewPerPage] = useState<number | "all">(10);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [validation, setValidation] = useState<Validation | null>(null);
  const [highlightedRow, setHighlightedRow] = useState<HighlightedErrorRow | null>(null);
  const highlightedRowRef = useRef<HTMLTableRowElement | null>(null);
  const [loadResult, setLoadResult] = useState<{ inserted: number; failed: number; total: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fail = (e: unknown) => setError(e instanceof ApiError ? (Object.values(e.errors)[0]?.[0] ?? e.message) : "Something went wrong.");

  const visibleHeaderColumns = useMemo(
    () => (upload?.headers ?? [])
      .map((h, i) => ({ header: h, index: i }))
      .filter(({ header }) => !isIgnoredPreviewHeader(header)),
    [upload?.headers],
  );

  const visibleTargets = useMemo(
    () => (upload?.targets ?? []).filter((t) => {
      if (t.key === "txn_type" || t.key === "source") return false;
      if (uploadMode === "single" && t.key === "invoice_no") return false;
      if (uploadMode === "multiple" && t.key === "contra_account_code") return false;
      return true;
    }),
    [upload?.targets, uploadMode],
  );

  const isTargetRequired = (key: string, defaultRequired: boolean) => {
    if (key === "description") return false;
    if (key === "contra_account_code") return uploadMode === "single";
    if (key === "invoice_no") return uploadMode === "multiple";
    return defaultRequired;
  };

  const toDataIndex = (fileRow: number) => Math.max(0, opts.first_row_headers ? fileRow - 2 : fileRow - 1);

  const errorByDataIdx = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const err of validation?.errors ?? []) {
      const idx = Math.max(0, opts.first_row_headers ? err.row - 2 : err.row - 1);
      const list = map.get(idx);
      if (list) list.push(err.message);
      else map.set(idx, [err.message]);
    }
    return map;
  }, [validation?.errors, opts.first_row_headers]);

  const sortedErrorDataIndices = useMemo(
    () => Array.from(errorByDataIdx.keys()).sort((a, b) => a - b),
    [errorByDataIdx],
  );

  useEffect(() => {
    if (step === 1 && highlightedRow) {
      highlightedRowRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [step, highlightedRow, previewRows]);

  async function fetchPreviewPage(batchId: number, targetPage: number, perPage: number | "all", append = false) {
    setPreviewBusy(true);
    try {
      const res = await api<PreviewPage>(`/imports/${batchId}/preview`, { query: { page: targetPage, per_page: perPage } });
      if (append) {
        setPreviewRows((prev) => [...prev, ...res.data]);
      } else {
        setPreviewStart((res.current_page - 1) * res.per_page);
        setPreviewRows(res.data);
      }
      setPreviewPage(res.current_page);
    } catch (e) {
      fail(e);
    } finally {
      setPreviewBusy(false);
    }
  }

  async function jumpToErrorDataIdx(dataIdx: number, message?: string) {
    if (!upload) return;
    const fileRow = opts.first_row_headers ? dataIdx + 2 : dataIdx + 1;
    const targetPage = previewPerPage === "all" ? 1 : Math.floor(dataIdx / previewPerPage) + 1;
    const resolvedMessage = message ?? errorByDataIdx.get(dataIdx)?.join(" • ") ?? "";
    setError(null);
    setHighlightedRow({ dataIdx, fileRow, message: resolvedMessage });
    setStep(1);
    const loadedEndNow = previewStart + previewRows.length;
    if (dataIdx < previewStart || dataIdx >= loadedEndNow) {
      await fetchPreviewPage(upload.batch_id, targetPage, previewPerPage);
    }
  }

  async function inspectErrorRow(err: { row: number; message: string }) {
    const dataIdx = toDataIndex(err.row);
    const allForRow = errorByDataIdx.get(dataIdx)?.join(" • ") ?? err.message;
    await jumpToErrorDataIdx(dataIdx, allForRow);
  }

  function stepErrorRow(direction: -1 | 1) {
    if (!sortedErrorDataIndices.length) return;
    const currentPos = highlightedRow ? sortedErrorDataIndices.indexOf(highlightedRow.dataIdx) : -1;
    const nextPos = currentPos === -1
      ? (direction === 1 ? 0 : sortedErrorDataIndices.length - 1)
      : (currentPos + direction + sortedErrorDataIndices.length) % sortedErrorDataIndices.length;
    void jumpToErrorDataIdx(sortedErrorDataIndices[nextPos]);
  }

  async function next() {
    setBusy(true);
    setError(null);
    try {
      if (step === 0) {
        const fd = new FormData();
        if (mode === "file" && file) fd.append("file", file);
        if (mode === "paste") fd.append("text", text);
        // A bare tab would be trimmed away by the server, so send the word.
        fd.append("separator", opts.separator === "\t" ? "tab" : opts.separator);
        fd.append("enclosure", opts.enclosure);
        fd.append("first_row_headers", opts.first_row_headers ? "1" : "0");
        fd.append("charset", opts.charset);
        fd.append("upload_mode", uploadMode);
        const r = await api<UploadResponse>("/imports", { method: "POST", body: fd });
        setUpload(r);
        setPreviewRows(r.preview);
        setPreviewStart(0);
        setPreviewPage(1);
        setPreviewPerPage(10);
        setHighlightedRow(null);
        setValidation(null);
        setMapping(Object.fromEntries(r.targets.map((t) => [t.key, r.suggested_mapping[t.key] !== undefined ? String(r.suggested_mapping[t.key]) : ""])));
        setStep(1);
      } else if (step === 1 && upload) {
        const missing = visibleTargets.filter((t) => isTargetRequired(t.key, t.required) && mapping[t.key] === "");
        if (missing.length) {
          setError(`Map these columns: ${missing.map((m) => m.label).join(", ")}.`);
          return;
        }
        if (mapping.debit === "" && mapping.credit === "") {
          setError("Map a Debit or a Credit column.");
          return;
        }
        setHighlightedRow(null);
        const effectiveMapping = Object.fromEntries(
          Object.entries(mapping).map(([k, v]) => [
            k,
            k === "txn_type" || k === "source" || (uploadMode === "single" && k === "invoice_no") || v === ""
              ? null
              : Number(v),
          ]),
        );
        const body = {
          mapping: effectiveMapping,
          date_format: dateFormat,
          upload_mode: uploadMode,
        };
        setValidation(await api<Validation>(`/imports/${upload.batch_id}/mapping`, { method: "PUT", body }));
        setStep(2);
      } else if (step === 2 && upload) {
        const r = await api<{ inserted: number; failed: number; total: number }>(`/imports/${upload.batch_id}/load`, { method: "POST" });
        setLoadResult(r);
        onLoaded();
        toast.success(`${r.inserted} rows imported and ready to generate vouchers.`);
        setStep(3);
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  const canNext = step === 0 ? (mode === "file" ? !!file : !!text.trim()) : step === 2 ? (validation?.valid ?? 0) > 0 : true;
  const previewLastPage = upload ? (previewPerPage === "all" ? 1 : Math.max(1, Math.ceil(upload.total_rows / previewPerPage))) : 1;
  const loadedEnd = previewStart + previewRows.length;
  const hasMorePreview = upload ? loadedEnd < upload.total_rows : false;
  const showErrorMarks = errorByDataIdx.size > 0;

  return (
    <Drawer open title="Upload CSV transaction data" onClose={onClose} size={step === 1 ? "full" : "xl"}
      footer={step < 3 ? (
        <>
          {step > 0 && step < 3 && <button className="btn btn-secondary mr-auto" onClick={() => { setError(null); setStep(step - 1); }} disabled={busy}>Back</button>}
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <SaveButton busy={busy} onClick={next} disabled={!canNext}>{step === 0 ? "Next: map & preview" : step === 1 ? "Next: validate rows" : `Import ${validation?.valid ?? 0} valid rows`}</SaveButton>
        </>
      ) : <button className="btn btn-primary" onClick={onClose}>Done</button>}>
      <ol className="mb-5 flex flex-wrap gap-2 text-sm">
        {STEPS.map((s, i) => (
          <li key={s} className={cx("flex items-center gap-1.5 rounded-full px-3 py-1", i === step ? "bg-brand-700 text-white" : i < step ? "bg-brand-50 text-brand-800" : "bg-gray-100 text-gray-500")}>
            {i < step ? <Check size={14} /> : <span className="tabular">{i + 1}</span>} {s}
          </li>
        ))}
      </ol>
      {error && <p className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p>}

      {step === 0 && (
        <div className="space-y-4">
          <div>
            <p className="mb-1.5 text-sm font-medium text-gray-700">Upload mode</p>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className={cx("flex cursor-pointer items-start gap-2.5 rounded-md border p-3 text-sm", uploadMode === "multiple" ? "border-brand-600 bg-brand-50/50" : "border-gray-200 hover:bg-gray-50")}>
                <input type="radio" className="mt-0.5 accent-brand-700" checked={uploadMode === "multiple"} onChange={() => setUploadMode("multiple")} />
                <span>
                  <span className="block font-semibold text-gray-900">Multiple (One voucher, multiple entries)</span>
                  <span className="mt-0.5 block text-xs text-gray-600">Rows sharing the same Voucher No and Txn Date combine into one balanced Journal Voucher (no Contra GL A/C needed).</span>
                </span>
              </label>
              <label className={cx("flex cursor-pointer items-start gap-2.5 rounded-md border p-3 text-sm", uploadMode === "single" ? "border-brand-600 bg-brand-50/50" : "border-gray-200 hover:bg-gray-50")}>
                <input type="radio" className="mt-0.5 accent-brand-700" checked={uploadMode === "single"} onChange={() => setUploadMode("single")} />
                <span>
                  <span className="block font-semibold text-gray-900">Single (One voucher per entry)</span>
                  <span className="mt-0.5 block text-xs text-gray-600">Each row creates one Journal Voucher against its required Contra GL A/C No (Voucher No is auto-generated).</span>
                </span>
              </label>
            </div>
          </div>

          <div className="flex gap-4 text-sm">
            {/*<label className="flex items-center gap-2"><input type="radio" className="accent-brand-700" checked={mode === "file"} onChange={() => setMode("file")} /> Upload a file (CSV or tab-separated text)</label>
            <label className="flex items-center gap-2"><input type="radio" className="accent-brand-700" checked={mode === "paste"} onChange={() => setMode("paste")} /> Copy and paste</label>*/}
          </div>
          {mode === "file" ? (
            <Field label="File" required htmlFor="u-file" hint="Excel workbooks: use File, Save As, CSV first. Up to 10 MB.">
              <input id="u-file" type="file" accept=".csv,.txt,.tsv,text/csv,text/plain" className="input" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </Field>
          ) : (
            <Field label="Data" required htmlFor="u-text" hint="Paste rows copied from a spreadsheet. Copied cells are separated by tabs.">
              <textarea id="u-text" className="input font-mono text-xs" rows={10} value={text} onChange={(e) => setText(e.target.value)} />
            </Field>
          )}
          {/* Commented out for now: CSV separator / enclosure / encoding options use UTF-8 Comma defaults
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field label="Separator" htmlFor="u-sep">
              <select id="u-sep" className="input" value={opts.separator} onChange={(e) => setOpts({ ...opts, separator: e.target.value })}>
                <option value=",">Comma (,)</option><option value="\t">Tab</option><option value=";">Semicolon (;)</option><option value="|">Pipe (|)</option>
              </select>
            </Field>
            <Field label="Optionally enclosed by" htmlFor="u-enc"><input id="u-enc" className="input" maxLength={1} value={opts.enclosure} onChange={(e) => setOpts({ ...opts, enclosure: e.target.value })} /></Field>
            <Field label="File encoding" htmlFor="u-cs">
              <select id="u-cs" className="input" value={opts.charset} onChange={(e) => setOpts({ ...opts, charset: e.target.value })}>
                {["UTF-8", "Windows-1252", "ISO-8859-1", "UTF-16LE", "UTF-16BE"].map((c) => <option key={c}>{c}</option>)}
              </select>
            </Field>
            <label className="flex items-center gap-2 pt-6 text-sm"><input type="checkbox" className="h-4 w-4 accent-brand-700" checked={opts.first_row_headers} onChange={(e) => setOpts({ ...opts, first_row_headers: e.target.checked })} /> First row has column names</label>
          </div>
          */}
          <div className="rounded-md bg-gray-50 px-4 py-3 text-xs text-gray-600">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold text-gray-800">Expected Excel / CSV columns</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="inline-flex items-center gap-1 rounded border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100" onClick={() => onDownloadTemplate("single")}>
                  <Download size={12} /> Single Format
                </button>
                <button type="button" className="inline-flex items-center gap-1 rounded border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100" onClick={() => onDownloadTemplate("multiple")}>
                  <Download size={12} /> Multiple Format
                </button>
              </div>
            </div>
            <p className="mt-1"><span className="font-medium text-gray-700">Multiple:</span> Voucher No, SL, Txn Date, Description (optional), Debit, Credit, GL A/C No (Contra GL A/C No must not be present; Debit and Credit must balance per Voucher No).</p>
            <p className="mt-0.5"><span className="font-medium text-gray-700">Single:</span> SL, Txn Date, Description (optional), Debit, Credit, GL A/C No, Contra GL A/C No (required) — system auto-generates Voucher No.</p>
            <p className="mt-1">Account numbers can be the full code (such as 1-1-10-101-0000) or the GL ID. All uploaded transactions are automatically saved as Journal Voucher (20).</p>
          </div>
        </div>
      )}

      {step === 1 && upload && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-gray-700">
              {upload.total_rows} data rows found. Showing rows {upload.total_rows ? previewStart + 1 : 0}–{loadedEnd} of {upload.total_rows}.
            </p>
            <span className={cx("badge", uploadMode === "single" ? "bg-sky-50 text-sky-800" : "bg-brand-50 text-brand-800")}>
              Mode: {uploadMode === "single" ? "Single" : "Multiple"} · Journal Voucher
            </span>
          </div>
          {(showErrorMarks || highlightedRow) && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-300 bg-red-50 px-4 py-2.5 text-sm text-red-900">
              <div className="space-y-0.5">
                {showErrorMarks && (
                  <p className="flex items-center gap-1.5 font-semibold">
                    <AlertCircle size={15} className="shrink-0 text-red-600" />
                    {errorByDataIdx.size} error row{errorByDataIdx.size === 1 ? "" : "s"} marked in red below.
                  </p>
                )}
                {highlightedRow && (
                  <p className="text-xs text-red-800">
                    <span className="font-semibold">Focused row #{highlightedRow.dataIdx + 1} (File row {highlightedRow.fileRow}):</span>{" "}
                    {highlightedRow.message}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {sortedErrorDataIndices.length > 0 && (
                  <>
                    <button
                      type="button"
                      className="rounded border border-red-300 bg-white px-2.5 py-1 text-xs font-medium text-red-800 hover:bg-red-100"
                      disabled={previewBusy}
                      onClick={() => stepErrorRow(-1)}
                    >
                      Prev error
                    </button>
                    <button
                      type="button"
                      className="rounded border border-red-300 bg-white px-2.5 py-1 text-xs font-medium text-red-800 hover:bg-red-100"
                      disabled={previewBusy}
                      onClick={() => stepErrorRow(1)}
                    >
                      Next error
                    </button>
                  </>
                )}
                {highlightedRow && (
                  <button type="button" className="text-xs font-medium underline hover:text-red-700" onClick={() => setHighlightedRow(null)}>
                    Clear focus
                  </button>
                )}
              </div>
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {visibleTargets.map((t) => {
              const selectedElsewhere = new Set(
                visibleTargets
                  .filter((o) => o.key !== t.key)
                  .map((o) => mapping[o.key])
                  .filter((v): v is string => !!v),
              );
              const options = visibleHeaderColumns.filter(({ index }) => !selectedElsewhere.has(String(index)));
              return (
                <Field
                  key={t.key}
                  label={t.label}
                  required={isTargetRequired(t.key, t.required)}
                  htmlFor={`m-${t.key}`}
                >
                  <select id={`m-${t.key}`} className="input" value={mapping[t.key] ?? ""} onChange={(e) => setMapping({ ...mapping, [t.key]: e.target.value })}>
                    <option value="">Do not load</option>
                    {options.map(({ header, index }) => <option key={index} value={index}>{header || `Column ${index + 1}`}</option>)}
                  </select>
                </Field>
              );
            })}
            <Field label="Date format" htmlFor="m-date">
              <select id="m-date" className="input" value={dateFormat} onChange={(e) => setDateFormat(e.target.value)}>
                {upload.date_formats.map((f) => <option key={f} value={f}>{DATE_LABEL[f] ?? f}</option>)}
              </select>
            </Field>
          </div>
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                Preview ({previewRows.length} rows displayed)
              </p>
              <label className="flex items-center gap-1.5 text-xs text-gray-600">
                Rows per page
                <select
                  className="input h-7 w-20 py-0 text-xs"
                  value={previewPerPage}
                  disabled={previewBusy}
                  onChange={(e) => {
                    const nextSize = e.target.value === "all" ? "all" : Number(e.target.value);
                    setPreviewPerPage(nextSize);
                    fetchPreviewPage(upload.batch_id, 1, nextSize);
                  }}
                >
                  {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
                  <option value="all">All</option>
                </select>
              </label>
            </div>
            <div className="w-full overflow-x-auto rounded-md border border-gray-200">
              <table className="table-base w-full">
                <thead>
                  <tr>
                    <th className="w-16">#</th>
                    {showErrorMarks && <th className="min-w-56">Error</th>}
                    {visibleHeaderColumns.map(({ header, index }) => <th key={index} className="whitespace-nowrap">{header || `Column ${index + 1}`}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {previewRows.map((r, i) => {
                    const dataIdx = previewStart + i;
                    const isHighlighted = highlightedRow?.dataIdx === dataIdx;
                    const rowErrors = errorByDataIdx.get(dataIdx);
                    const hasRowError = !!rowErrors?.length;
                    return (
                      <tr
                        key={dataIdx}
                        ref={isHighlighted ? highlightedRowRef : undefined}
                        title={rowErrors?.join(" • ")}
                        className={cx(
                          isHighlighted
                            ? "bg-red-100 ring-2 ring-inset ring-red-600"
                            : hasRowError
                              ? "bg-red-50"
                              : undefined,
                        )}
                      >
                        <td
                          className={cx(
                            "whitespace-nowrap tabular text-xs",
                            isHighlighted
                              ? "border-l-4 border-l-red-700 font-bold text-red-900"
                              : hasRowError
                                ? "border-l-4 border-l-red-500 font-semibold text-red-700"
                                : "text-gray-500",
                          )}
                        >
                          <span className="inline-flex items-center gap-1">
                            {hasRowError && <AlertCircle size={13} className="shrink-0 text-red-600" />}
                            {dataIdx + 1}
                          </span>
                        </td>
                        {showErrorMarks && (
                          <td className="min-w-56 max-w-80 text-xs">
                            {hasRowError ? (
                              <span className="text-red-800">
                                <span className="mr-1.5 inline-flex items-center rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-white">
                                  Error
                                </span>
                                {rowErrors.join(" • ")}
                              </span>
                            ) : (
                              <span className="badge bg-brand-50 text-brand-800">OK</span>
                            )}
                          </td>
                        )}
                        {visibleHeaderColumns.map(({ index }) => <td key={index} className="whitespace-nowrap">{r[index]}</td>)}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {previewPerPage !== "all" && upload.total_rows > previewPerPage && (
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-gray-600">
                <span>
                  Page {previewPage} of {previewLastPage} · Showing {previewStart + 1}–{loadedEnd} of {upload.total_rows}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn btn-secondary py-1 text-xs"
                    disabled={previewBusy || previewPage <= 1}
                    onClick={() => fetchPreviewPage(upload.batch_id, previewPage - 1, previewPerPage)}
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary py-1 text-xs"
                    disabled={previewBusy || previewPage >= previewLastPage}
                    onClick={() => fetchPreviewPage(upload.batch_id, previewPage + 1, previewPerPage)}
                  >
                    Next
                  </button>
                  {hasMorePreview && (
                    <button
                      type="button"
                      className="btn btn-secondary py-1 text-xs"
                      disabled={previewBusy}
                      onClick={() => {
                        const nextPage = Math.floor(loadedEnd / previewPerPage) + 1;
                        fetchPreviewPage(upload.batch_id, nextPage, previewPerPage, true);
                      }}
                    >
                      {previewBusy ? "Loading…" : `Load ${Math.min(previewPerPage, upload.total_rows - loadedEnd)} more`}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {step === 2 && validation && (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <Stat label="Rows in the file" value={validation.total} />
            <Stat label="Valid rows" value={validation.valid} tone="good" />
            <Stat label="Rows with errors" value={validation.error_count} tone={validation.error_count ? "bad" : undefined} />
          </div>
          {validation.error_count > 0 ? (
            <>
              <p className="text-sm text-gray-700">Rows with errors are not loaded. Click any error row to go back to the preview list with all error rows marked.</p>
              <div className="max-h-96 overflow-y-auto rounded-md border border-gray-200">
                <table className="table-base">
                  <thead><tr><th className="w-24">Row</th><th>Problem</th><th className="w-24 text-right">Preview</th></tr></thead>
                  <tbody className="divide-y divide-gray-100">
                    {validation.errors.map((e, i) => (
                      <tr
                        key={i}
                        onClick={() => inspectErrorRow(e)}
                        className="cursor-pointer transition-colors hover:bg-red-50/70"
                        title="Click to go back and highlight all error rows in preview"
                      >
                        <td className="tabular font-medium">#{toDataIndex(e.row) + 1} <span className="text-xs font-normal text-gray-400">(line {e.row})</span></td>
                        <td className="text-red-700">{e.message}</td>
                        <td className="text-right text-xs font-medium text-brand-700 underline">View row</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : <p className="rounded-md bg-brand-50 px-3 py-2 text-sm text-brand-900">Every row passed the checks ({uploadMode === "single" ? "Single mode" : "Multiple mode"} · Journal Voucher).</p>}
        </div>
      )}

      {step === 3 && loadResult && (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <Stat label="Rows processed" value={loadResult.total} />
            <Stat label="Rows inserted" value={loadResult.inserted} tone="good" />
            <Stat label="Rows failed" value={loadResult.failed} tone={loadResult.failed ? "bad" : undefined} />
          </div>
          <p className="text-sm text-gray-700">Rows are now in the Pending list. Review them and click &quot;Generate Vouchers&quot; to create draft Journal Vouchers.</p>
        </div>
      )}
    </Drawer>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "good" | "bad" }) {
  return (
    <div className={cx("rounded-md border px-4 py-3", tone === "good" ? "border-brand-100 bg-brand-50" : tone === "bad" ? "border-red-200 bg-red-50" : "border-gray-200 bg-white")}>
      <p className="text-xs text-gray-600">{label}</p>
      <p className="text-xl font-semibold tabular text-gray-900">{value}</p>
    </div>
  );
}
