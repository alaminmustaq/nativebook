"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, LockOpen, RotateCcw, Search, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ErrorBox, PageHeader, SaveButton, Spinner, useToast } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { cx, formatDate, formatDateTime } from "@/lib/format";
import { useFiscalYears } from "@/lib/queries";
import { useSession } from "@/lib/session";
import type { FiscalYear } from "@/lib/types";

type ClosingRow = {
  row_id: number;
  row_type: "organization" | "office";
  organization_id: number;
  organization_code: string;
  organization_name: string;
  organization_status: string;
  office_id: number | null;
  office_code: string;
  office_name: string;
  office_status?: string;
  offices_count: number;
  closed_offices_count: number;
  has_fiscal_year: boolean;
  fiscal_year_id: number | null;
  fiscal_year_code: string;
  fiscal_year_label: string;
  fiscal_year_status: string;
  closed: boolean;
  closed_at: string | null;
  closed_by: string | null;
};

type ClosingData = {
  scope: "all_organizations" | "organization";
  fiscal_year: FiscalYear | null;
  fiscal_years?: FiscalYear[];
  rows: ClosingRow[];
};

export default function FiscalYearClosingPage() {
  const { me, can } = useSession();
  const canManage = can("fiscal_years.manage");
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const years = useFiscalYears();

  const [selectedCode, setSelectedCode] = useState<string>("");
  const [searchInput, setSearchInput] = useState<string>("");
  const [activeSearch, setActiveSearch] = useState<string>("");
  const [closedIds, setClosedIds] = useState<Set<number>>(new Set());
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [togglingRowId, setTogglingRowId] = useState<number | null>(null);

  const closing = useQuery({
    queryKey: ["fiscal-year-closing", me.user.is_super_admin ? "all" : me.organization?.id, selectedCode, activeSearch],
    queryFn: () =>
      api<{ data: ClosingData }>("/fiscal-years/closing", {
        query: {
          fiscal_year_code: selectedCode || undefined,
          search: !selectedCode && activeSearch ? activeSearch : undefined,
        },
      }).then((r) => r.data),
    enabled: canManage,
  });

  const activeYear = closing.data?.fiscal_year ?? null;
  const scope = closing.data?.scope ?? (me.user.is_super_admin ? "all_organizations" : "organization");
  const isAllOrgs = scope === "all_organizations";
  const yearOptions = closing.data?.fiscal_years?.length ? closing.data.fiscal_years : (years.data ?? []);
  const rows = useMemo(() => closing.data?.rows ?? [], [closing.data?.rows]);
  const toggleableRows = useMemo(() => rows.filter((r) => r.has_fiscal_year), [rows]);

  useEffect(() => {
    if (!closing.data) return;
    if (activeYear && !selectedCode) {
      setSelectedCode(activeYear.code);
    }
    setClosedIds(new Set(rows.filter((r) => r.closed).map((r) => r.row_id)));
    setDirty(false);
  }, [closing.data, activeYear, rows, selectedCode]);

  const savedSet = useMemo(() => new Set(rows.filter((r) => r.closed).map((r) => r.row_id)), [rows]);
  const allClosed = toggleableRows.length > 0 && toggleableRows.every((r) => closedIds.has(r.row_id));

  function findYear(e: React.FormEvent) {
    e.preventDefault();
    const term = searchInput.trim();
    if (!term) {
      setActiveSearch("");
      return;
    }
    const match =
      yearOptions.find((y) => y.code.toLowerCase() === term.toLowerCase() || y.label.toLowerCase() === term.toLowerCase()) ??
      yearOptions.find((y) => y.code.toLowerCase().includes(term.toLowerCase()) || y.label.toLowerCase().includes(term.toLowerCase()));
    if (match) {
      setSelectedCode(match.code);
      setActiveSearch("");
    } else {
      setSelectedCode("");
      setActiveSearch(term);
    }
  }

  function toggleRowSelection(row: ClosingRow) {
    if (!row.has_fiscal_year) return;
    setClosedIds((prev) => {
      const next = new Set(prev);
      if (next.has(row.row_id)) next.delete(row.row_id);
      else next.add(row.row_id);
      return next;
    });
    setDirty(true);
  }

  function toggleAll() {
    if (toggleableRows.length === 0) return;
    if (allClosed) setClosedIds(new Set());
    else setClosedIds(new Set(toggleableRows.map((r) => r.row_id)));
    setDirty(true);
  }

  function clearChanges() {
    setClosedIds(new Set(savedSet));
    setDirty(false);
    setSearchInput("");
    setActiveSearch("");
  }

  async function invalidateRelated() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["fiscal-year-closing"] }),
      queryClient.invalidateQueries({ queryKey: ["fiscal-years"] }),
      queryClient.invalidateQueries({ queryKey: ["opening-balances"] }),
      queryClient.invalidateQueries({ queryKey: ["vouchers"] }),
      queryClient.invalidateQueries({ queryKey: ["kpis"] }),
    ]);
  }

  async function applySingleRow(row: ClosingRow, nextClosed: boolean) {
    if (!activeYear || !row.has_fiscal_year) return;
    setTogglingRowId(row.row_id);
    try {
      const body =
        row.row_type === "organization"
          ? { fiscal_year_code: activeYear.code, organization_id: row.organization_id, closed: nextClosed }
          : { fiscal_year_id: activeYear.id, office_id: row.office_id, closed: nextClosed };

      const res = await api<{ data: ClosingData }>("/fiscal-years/closing", {
        method: "POST",
        body,
      });
      setClosedIds(new Set(res.data.rows.filter((r) => r.closed).map((r) => r.row_id)));
      setDirty(false);
      await invalidateRelated();
      const targetName = row.row_type === "organization" ? row.organization_name : row.office_name;
      toast.success(`${targetName} ${nextClosed ? "closed" : "reopened"} for ${activeYear.code}.`);
    } catch (e) {
      toast.error(e instanceof ApiError ? (Object.values(e.errors)[0]?.[0] ?? e.message) : e);
    } finally {
      setTogglingRowId(null);
    }
  }

  async function save() {
    if (!activeYear) return;
    setSaving(true);
    try {
      const body = isAllOrgs
        ? { fiscal_year_code: activeYear.code, closed_organization_ids: Array.from(closedIds) }
        : { fiscal_year_id: activeYear.id, closed_office_ids: Array.from(closedIds) };

      const res = await api<{ data: ClosingData }>("/fiscal-years/closing", {
        method: "POST",
        body,
      });
      setClosedIds(new Set(res.data.rows.filter((r) => r.closed).map((r) => r.row_id)));
      setDirty(false);
      await invalidateRelated();
      toast.success(`Fiscal year ${activeYear.code} closing saved.`);
    } catch (e) {
      toast.error(e instanceof ApiError ? (Object.values(e.errors)[0]?.[0] ?? e.message) : e);
    } finally {
      setSaving(false);
    }
  }

  if (!canManage) {
    return (
      <div className="mx-auto max-w-5xl">
        <PageHeader title="Fiscal Year Closing" description="Close or reopen posting for a fiscal year." />
        <div className="card p-8 text-center text-sm text-gray-600">You do not have permission to manage fiscal year closing.</div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Fiscal Year Closing"
        description={
          isAllOrgs
            ? "Super Admin view: showing all organizations. Close or reopen a fiscal year directly with the Close button or save bulk changes."
            : "Showing your organization only. Users cannot post, edit, verify, or update opening balances in a closed fiscal year."
        }
      />

      <form onSubmit={findYear} className="card mb-4 flex flex-wrap items-end gap-3 p-4">
        <div>
          <label htmlFor="fy-select" className="mb-1 block text-xs font-medium text-gray-600">Fiscal Year</label>
          <select
            id="fy-select"
            className="input w-56"
            value={selectedCode}
            onChange={(e) => {
              setSelectedCode(e.target.value);
              setActiveSearch("");
            }}
          >
            {yearOptions.map((y) => (
              <option key={y.code} value={y.code}>
                {y.code} — {y.label}{y.is_current ? " (Current)" : ""}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="fy-find" className="mb-1 block text-xs font-medium text-gray-600">Find by Code</label>
          <div className="flex items-center gap-2">
            <input
              id="fy-find"
              className="input w-44"
              placeholder={activeYear?.code ?? "e.g. 2324"}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
            <button type="submit" className="btn btn-secondary">
              <Search size={15} /> Find
            </button>
          </div>
        </div>

        {activeYear && (
          <div className="ml-auto text-right text-xs text-gray-600">
            <div className="font-semibold text-gray-900">{activeYear.label} ({activeYear.code})</div>
            <div>
              {formatDate(activeYear.start_date, me.preferences)} to {formatDate(activeYear.end_date, me.preferences)}
            </div>
          </div>
        )}
      </form>

      {closing.error ? (
        <ErrorBox error={closing.error} />
      ) : closing.isLoading ? (
        <Spinner />
      ) : !activeYear ? (
        <div className="card p-8 text-center text-sm text-gray-600">No fiscal year found. Create a fiscal year first.</div>
      ) : (
        <div className="card overflow-hidden">
          {!isAllOrgs && activeYear.status !== "open" && (
            <div className="border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
              This fiscal year is marked Closed in Fiscal Years. Click Reopen or uncheck and click Save to reopen it.
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th className="w-28">Code</th>
                  <th>{isAllOrgs ? "Organization" : "Company / Office"}</th>
                  <th className="w-48">Status</th>
                  <th className="w-24 text-center">
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-brand-700"
                        checked={allClosed}
                        disabled={toggleableRows.length === 0}
                        onChange={toggleAll}
                        aria-label="Toggle closed for all"
                      />
                      <span>Closed</span>
                    </label>
                  </th>
                  <th className="w-28 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-gray-500">
                      {isAllOrgs ? "No organizations found." : "No companies/offices found."}
                    </td>
                  </tr>
                )}
                {rows.map((r) => {
                  const isClosed = closedIds.has(r.row_id);
                  const rowBusy = togglingRowId === r.row_id || saving;
                  const title = isAllOrgs ? r.organization_name : r.office_name;
                  const subCode = isAllOrgs ? r.organization_code : r.office_code;

                  return (
                    <tr
                      key={r.row_id}
                      onClick={() => toggleRowSelection(r)}
                      className={cx(
                        r.has_fiscal_year ? "cursor-pointer hover:bg-gray-50" : "bg-gray-50/70 opacity-70",
                        isClosed && "bg-red-50/50",
                      )}
                    >
                      <td className="font-medium tabular text-gray-700">{r.fiscal_year_code}</td>
                      <td>
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-gray-900">{title}</span>
                          {r.organization_status !== "active" && (
                            <span className="badge bg-gray-100 text-gray-600">{r.organization_status}</span>
                          )}
                        </div>
                        <div className="text-xs text-gray-500">
                          {subCode}
                          {isAllOrgs && r.offices_count > 0 && (
                            <span> · {r.offices_count} office{r.offices_count === 1 ? "" : "s"}</span>
                          )}
                        </div>
                      </td>
                      <td>
                        {!r.has_fiscal_year ? (
                          <span className="inline-flex items-center rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-medium text-gray-600">
                            No FY {r.fiscal_year_code}
                          </span>
                        ) : isClosed ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-medium text-red-800">
                            <Lock size={11} /> Closed
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                            Open
                          </span>
                        )}
                        {r.closed && r.closed_at && (
                          <span className="mt-0.5 block text-[11px] text-gray-500">
                            {r.closed_by ? `${r.closed_by} · ` : ""}{formatDateTime(r.closed_at, me.preferences)}
                          </span>
                        )}
                      </td>
                      <td className="text-center" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-red-700"
                          checked={isClosed}
                          disabled={!r.has_fiscal_year || rowBusy}
                          onChange={() => toggleRowSelection(r)}
                          aria-label={`Close ${title} for ${r.fiscal_year_code}`}
                        />
                      </td>
                      <td className="text-right" onClick={(e) => e.stopPropagation()}>
                        {r.has_fiscal_year && (
                          <button
                            type="button"
                            disabled={rowBusy}
                            onClick={() => applySingleRow(r, !r.closed)}
                            className={cx(
                              "btn py-1 px-2.5 text-xs",
                              r.closed ? "btn-secondary" : "bg-red-600 text-white hover:bg-red-700",
                            )}
                          >
                            {r.closed ? (
                              <><LockOpen size={13} /> Reopen</>
                            ) : (
                              <><Lock size={13} /> Close</>
                            )}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 bg-gray-50 px-4 py-3">
            <span className="text-xs text-gray-600">
              {closedIds.size} of {toggleableRows.length} {isAllOrgs ? (toggleableRows.length === 1 ? "organization" : "organizations") : (toggleableRows.length === 1 ? "company" : "companies")} closed for {activeYear.code}
              {dirty ? " (unsaved changes)" : ""}
            </span>
            <div className="flex items-center gap-2">
              <SaveButton busy={saving} disabled={!dirty} onClick={save}>
                Save
              </SaveButton>
              <button type="button" className="btn btn-secondary" onClick={clearChanges} disabled={saving}>
                <RotateCcw size={15} /> Clear
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => router.push("/settings/fiscal-years")}>
                <X size={15} /> Exit
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
