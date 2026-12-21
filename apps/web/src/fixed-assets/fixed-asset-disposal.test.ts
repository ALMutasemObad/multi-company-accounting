import { describe, expect, it } from "vitest";
import { fixedAssetDisposalCopy } from "../i18n/locales/fixed-asset-disposal";
import { fixedAssetsCopy } from "../i18n/locales/fixed-assets";
import { disposalActions, disposalPayload, fixedAssetDisposalAccess } from "./FixedAssetDisposalSection";

const document = (status: "DRAFT" | "POSTED" | "CANCELLED" | "REVERSED") => ({ id: "1", documentNumber: "N-1", documentDate: "2027-03-15", status, version: 1 });

// ADR-047: the disposal screen.
describe("fixed-asset disposal screen", () => {
  it("needs its own permission to dispose", () => {
    expect(fixedAssetDisposalAccess(new Set(["fixed_assets.view"]))).toEqual({ canView: true, canDispose: false });
    expect(fixedAssetDisposalAccess(new Set(["fixed_assets.dispose"]))).toEqual({ canView: false, canDispose: false });
    expect(fixedAssetDisposalAccess(new Set(["fixed_assets.view", "fixed_assets.dispose"]))).toEqual({ canView: true, canDispose: true });
  });

  it("offers approval, posting, cancelling and reversing only when each applies", () => {
    expect(disposalActions({ approvalStatus: "NOT_REQUESTED", document: document("DRAFT") })).toEqual({ requestApproval: true, post: false, cancel: true, reverse: false });
    expect(disposalActions({ approvalStatus: "PENDING", document: document("DRAFT") })).toEqual({ requestApproval: false, post: false, cancel: false, reverse: false });
    expect(disposalActions({ approvalStatus: "APPROVED", document: document("DRAFT") })).toEqual({ requestApproval: false, post: true, cancel: true, reverse: false });
    expect(disposalActions({ approvalStatus: "REJECTED", document: document("DRAFT") })).toEqual({ requestApproval: true, post: false, cancel: true, reverse: false });
    expect(disposalActions({ approvalStatus: "APPROVED", document: document("POSTED") })).toEqual({ requestApproval: false, post: false, cancel: false, reverse: true });
  });

  it("sends proceeds only for a sale, in the API's money form", () => {
    const base = { fixedAssetId: "9", disposalDate: "2027-03-15", proceeds: "1000", proceedsAccountId: "4", gainLossAccountId: "7", notes: " " };
    expect(disposalPayload({ ...base, disposalKind: "SALE" })).toEqual({
      fixedAssetId: "9", disposalKind: "SALE", disposalDate: "2027-03-15", gainLossAccountId: "7", proceeds: "1000.0000", proceedsAccountId: "4", notes: null,
    });
    expect(disposalPayload({ ...base, disposalKind: "WRITE_OFF" })).toEqual({
      fixedAssetId: "9", disposalKind: "WRITE_OFF", disposalDate: "2027-03-15", gainLossAccountId: "7", notes: null,
    });
  });

  it("has the same copy keys in all four locales and a label for a disposed card", () => {
    const keys = Object.keys(fixedAssetDisposalCopy.ar).sort();
    for (const locale of ["en", "ur", "hi"] as const) {
      expect(Object.keys(fixedAssetDisposalCopy[locale]).sort()).toEqual(keys);
      expect(fixedAssetsCopy[locale].DISPOSED).toBeTruthy();
    }
  });
});
