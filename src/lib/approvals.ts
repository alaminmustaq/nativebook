export type ApprovalSummaryCounts = {
  my_pending: number;
  waiting_others: number;
  approved: number;
  rejected: number;
  total: number;
};

export type ApprovalSummaryRequest = {
  id: number;
  voucher_id: number;
  voucher_no: string;
  voucher_date: string | null;
  source: string;
  voucher_status: string;
  amount: number;
  office_name: string | null;
  request_status: "pending" | "in_progress" | "approved" | "rejected" | "cancelled";
  current_step: number;
  total_steps: number;
  current_assignee: string | null;
  my_assignment_id: number | null;
  is_my_turn: boolean;
  is_final_approval: boolean;
  requested_by: { id: number; name: string } | null;
  created_at: string | null;
  completed_at: string | null;
  remarks: string | null;
};

export type ApprovalNotification = {
  id: number;
  action: string;
  message: string;
  remarks: string | null;
  voucher_id: number;
  voucher_no: string;
  source: string;
  voucher_status: string;
  assignment_id: number | null;
  is_my_turn: boolean;
  actor: { id: number; name: string } | null;
  created_at: string | null;
};

export type ApprovalSummaryPayload = {
  counts: ApprovalSummaryCounts;
  recent_requests: ApprovalSummaryRequest[];
  notifications: ApprovalNotification[];
};

const SOURCE_PATH: Record<string, string> = {
  receive: "receive",
  payment: "payment",
  transfer: "transfer",
};

export function approvalTargetHref(
  item: { assignment_id?: number | null; my_assignment_id?: number | null; voucher_id: number; source: string },
  can: (permission: string) => boolean,
): string {
  const assignmentId = item.assignment_id ?? item.my_assignment_id;
  if (assignmentId) {
    return `/approval-use?assignment=${assignmentId}`;
  }
  const modulePath = SOURCE_PATH[item.source];
  if (modulePath && can(`transactions.${item.source}.view`)) {
    return `/transactions/${modulePath}?voucher=${item.voucher_id}`;
  }
  return `/transactions/all?voucher=${item.voucher_id}`;
}
