"use client";

import { Suspense } from "react";
import { VoucherWorkspace } from "@/components/vouchers/VoucherWorkspace";

export default function AllTransactionsPage() {
  return (
    <Suspense>
      <VoucherWorkspace
        kind="entry"
        sources={[]}
        title="All Transactions"
        description="View every kind of transaction across all modules (including uploaded and reversed vouchers) in one place."
        newLabel="New transaction"
      />
    </Suspense>
  );
}
