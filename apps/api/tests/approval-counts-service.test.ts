import { describe, expect, it, vi } from "vitest";
import { ApprovalService } from "../src/approvals/approval-service.js";
import { subscribedApprovalEligibility } from "./helpers/approval-eligibility.js";

// ADR-134: counts are zero-filled for statuses with no requests.
describe("ApprovalService.counts", () => {
  it("zero-fills missing statuses and totals the rest", async () => {
    const groupBy = vi.fn(async () => [
      { status: "PENDING", _count: { _all: 3 } },
      { status: "APPROVED", _count: { _all: 12 } },
    ]);
    const service = new ApprovalService(
      { approvalRequest: { groupBy } } as never,
      {} as never, subscribedApprovalEligibility(),
    );
    const result = await service.counts(
      { companyId: 7n, userId: 1n } as never,
      { subjectType: "LEAVE_REQUEST" },
    );
    expect(result).toEqual({
      counts: { PENDING: 3, APPROVED: 12, REJECTED: 0, CANCELLED: 0 },
      total: 15,
    });
    expect(groupBy).toHaveBeenCalledWith({
      by: ["status"],
      where: { companyId: 7n, subjectType: "LEAVE_REQUEST" },
      _count: { _all: true },
    });
  });

  it("returns all zeros for an empty scope", async () => {
    const service = new ApprovalService(
      { approvalRequest: { groupBy: vi.fn(async () => []) } } as never,
      {} as never, subscribedApprovalEligibility(),
    );
    await expect(service.counts({ companyId: 7n, userId: 1n } as never, {}))
      .resolves.toEqual({
        counts: { PENDING: 0, APPROVED: 0, REJECTED: 0, CANCELLED: 0 },
        total: 0,
      });
  });
});
