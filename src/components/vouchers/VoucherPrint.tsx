import { formatDate, formatHeaderTimestamp, formatNumber } from "@/lib/format";
import type { Preferences } from "@/lib/types";
import type { Voucher } from "@/lib/vouchers";

export type PrintableVoucher = Voucher & {
  organization?: { name: string; code: string } | null;
  office?: { code: string; name: string; address?: string | null } | null;
  amount: number;
  amount_in_words: string;
  printed_by?: string;
  printed_at?: string;
};

const TITLE: Record<string, string> = {
  receive: "Receive Voucher",
  payment: "Payment Voucher",
  transfer: "Journal Voucher",
  entry: "Journal Voucher",
  upload: "Journal Voucher",
  reversal: "Reversal Voucher",
};

/** One voucher laid out for A4 printing (spec 10.3). */
export function VoucherPrint({ v, prefs, organizationName, officeLabel }: { v: PrintableVoucher; prefs: Preferences; organizationName?: string; officeLabel?: string | null }) {
  const lines = [...(v.lines ?? [])].sort((a, b) => {
    const aRank = a.debit > 0 && a.credit <= 0 ? 0 : a.debit > 0 ? 1 : 2;
    const bRank = b.debit > 0 && b.credit <= 0 ? 0 : b.debit > 0 ? 1 : 2;
    return aRank - bRank || (a.line_no ?? 0) - (b.line_no ?? 0);
  });
  const debit = lines.reduce((s, l) => s + l.debit, 0);
  const credit = lines.reduce((s, l) => s + l.credit, 0);
  const title = v.source === "transfer" && v.transaction_type?.code === 18 ? "Fund Transfer Voucher" : (v.transaction_type?.name && (v.source === "receive" || v.source === "payment") ? `${v.transaction_type.name} Voucher` : TITLE[v.source]);
  const draft = v.status !== "verified" && v.status !== "reversed";
  const officeText = officeLabel || (v.office ? `${v.office.name}${v.office.address ? `, ${v.office.address}` : ""}` : "");

  return (
    <article className="voucher-print relative mx-auto bg-white p-8 text-[13px] text-gray-900">
      {draft && <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-7xl font-bold uppercase tracking-widest text-gray-200/70 [transform:rotate(-20deg)]">Draft</div>}
      <header className="relative mb-4 border-b border-gray-300 pb-3 text-center text-black">
        {v.printed_at && (
          <div className="absolute right-0 top-0 hidden whitespace-nowrap text-right text-xs text-gray-800 sm:block print:block">
            {formatHeaderTimestamp(v.printed_at)}
          </div>
        )}
        <h1 className="text-xl font-bold tracking-tight text-gray-900 print:text-lg">
          {v.organization?.name ?? organizationName}
        </h1>
        {officeText && <p className="mt-0.5 text-xs text-gray-700">{officeText}</p>}
        <h2 className="mt-2 text-xs font-bold uppercase tracking-wide text-gray-900">
          {title}{draft ? " (Draft)" : ""}
        </h2>
        {v.printed_at && (
          <div className="mt-1 block text-right text-[10px] text-gray-600 sm:hidden print:hidden">
            {formatHeaderTimestamp(v.printed_at)}
          </div>
        )}
      </header>

      <div className="relative mt-3 grid grid-cols-2 gap-x-8 gap-y-1">
        <Row label="Voucher No" value={v.voucher_no} />
        <Row label="Date" value={formatDate(v.voucher_date, prefs)} />
        {v.transaction_definition && <Row label="Transaction" value={v.transaction_definition.name} />}
        {v.payee && <Row label={v.source === "receive" ? "Received from" : "Paid to"} value={v.payee.name} />}
        {v.instrument_no && <Row label={v.instrument_type === "cheque" ? "Cheque No" : "Instrument No"} value={`${v.instrument_no}${v.instrument_date ? `, ${formatDate(v.instrument_date, prefs)}` : ""}`} />}
        {v.work_order_no && <Row label="Work Order No" value={v.work_order_no} />}
        {v.ref_advice_no && <Row label="Ref. Advice No" value={v.ref_advice_no} />}
        {v.reference && <Row label="Reference" value={`${v.reference}${v.reference_date ? `, ${formatDate(v.reference_date, prefs)}` : ""}`} />}
        {v.reversal_of && <Row label="Reverses" value={v.reversal_of.voucher_no} />}
      </div>

      <table className="relative mt-4 w-full border-collapse">
        <thead>
          <tr className="border-y border-gray-800 text-left">
            <th className="w-8 py-1.5 pr-2">SL</th>
            <th className="py-1.5 pr-2">Account Code</th>
            <th className="py-1.5 pr-2">Account Head</th>
            <th className="py-1.5 pr-2">Particulars</th>
            <th className="py-1.5 pr-2 text-right">Debit</th>
            <th className="py-1.5 text-right">Credit</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={l.id} className="border-b border-gray-300 align-top">
              <td className="py-1.5 pr-2">{i + 1}</td>
              <td className="py-1.5 pr-2 tabular whitespace-nowrap">{l.account?.code}</td>
              <td className="py-1.5 pr-2">{l.account?.title}{l.deduction_type && <span className="block text-[11px] text-gray-600">{l.deduction_type}</span>}</td>
              <td className="py-1.5 pr-2">{l.narration}{l.bill_voucher_no && <span className="block text-[11px] text-gray-600">Bill {l.bill_voucher_no}</span>}{l.cheque_no && <span className="block text-[11px] text-gray-600">Cheque {l.cheque_no}</span>}</td>
              <td className="py-1.5 pr-2 text-right tabular">{l.debit ? formatNumber(l.debit, prefs) : ""}</td>
              <td className="py-1.5 text-right tabular">{l.credit ? formatNumber(l.credit, prefs) : ""}</td>
            </tr>
          ))}
        </tbody>
        <tbody className="border-y-2 border-gray-800 font-bold">
          <tr>
            <td colSpan={4} className="py-1.5 pr-2 text-right">Total</td>
            <td className="py-1.5 pr-2 text-right tabular">{formatNumber(debit, prefs)}</td>
            <td className="py-1.5 text-right tabular">{formatNumber(credit, prefs)}</td>
          </tr>
        </tbody>
      </table>

      {(v.source === "receive" || v.source === "payment") && v.total_deduction > 0 && (
        <p className="relative mt-2 text-right">Gross {formatNumber(v.total_amount, prefs)}, less deductions {formatNumber(v.total_deduction, prefs)}, net <strong>{formatNumber(v.net_amount, prefs)}</strong></p>
      )}
      <p className="relative mt-3"><span className="font-semibold">In words:</span> {v.amount_in_words}</p>
      {(v.narration || v.remarks) && <p className="relative mt-1"><span className="font-semibold">Narration:</span> {v.narration || v.remarks}</p>}

      <div className="relative mt-16 mb-6 grid grid-cols-4 gap-6 text-center text-xs">
        {[
          ["Prepared by", v.created_by?.name],
          ["Checked by", v.verified_by?.name],
          ["Approved by", ""],
          [v.source === "payment" ? "Received by" : v.source === "receive" ? "Paid by" : "Authorised by", ""],
        ].map(([label, name]) => (
          <div key={label}>
            <p className="min-h-4 text-gray-700">{name}</p>
            <p className="border-t border-gray-800 pt-1 font-semibold">{label}</p>
          </div>
        ))}
      </div>
      <div className="relative mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 pt-2 text-[10px] text-gray-500 print:pt-2">
        <span>Developed by: Powered By DATADSS LTD, www.datadss.com, info@datadss.com</span>
        {v.printed_by && <span>Printed by {v.printed_by}</span>}
      </div>
    </article>
  );
}

function Row({ label, value }: { label: string; value?: string | null }) {
  return (
    <p>
      <span className="inline-block w-28 font-semibold">{label}</span>: {value}
    </p>
  );
}
