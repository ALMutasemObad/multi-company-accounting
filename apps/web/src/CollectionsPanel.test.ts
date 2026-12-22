import { describe, expect, it } from "vitest";
import { collectionsOverviewExportPath, type FollowUpDraft, followUpRequest } from "./CollectionsPanel";

const draft = (patch: Partial<FollowUpDraft> = {}): FollowUpDraft => ({
  contactedOn: "2058-07-10",
  channel: "CALL",
  outcome: "NO_ANSWER",
  note: "  لم يرد  ",
  promisedPaymentDate: "",
  promisedAmount: "",
  nextFollowUpOn: "",
  ...patch,
});

describe("collection follow-up requests (ADR-078)", () => {
  it("trims the note and leaves out empty optional dates", () => {
    expect(followUpRequest(draft(), "2058-07-31")).toEqual({
      body: { contactedOn: "2058-07-10", channel: "CALL", outcome: "NO_ANSWER", note: "لم يرد" },
    });
  });

  it("sends a promise only with that outcome", () => {
    const promised = followUpRequest(draft({ outcome: "PROMISED_TO_PAY", promisedPaymentDate: "2058-07-20", promisedAmount: "250.5", nextFollowUpOn: "2058-07-21" }), "2058-07-31");
    expect(promised).toEqual({ body: expect.objectContaining({ promisedPaymentDate: "2058-07-20", promisedAmount: "250.5", nextFollowUpOn: "2058-07-21" }) });
    expect(followUpRequest(draft({ promisedPaymentDate: "2058-07-20", promisedAmount: "9" }), "2058-07-31")).toEqual({
      body: expect.not.objectContaining({ promisedAmount: "9" }),
    });
  });

  it("explains the first problem before anything is sent", () => {
    expect(followUpRequest(draft({ note: " a " }), "2058-07-31")).toEqual({ error: "collections.errorNote" });
    expect(followUpRequest(draft({ contactedOn: "2058-08-01" }), "2058-07-31")).toEqual({ error: "collections.errorContactDate" });
    expect(followUpRequest(draft({ outcome: "PROMISED_TO_PAY", promisedPaymentDate: "2058-07-20", promisedAmount: "0.0000" }), "2058-07-31")).toEqual({ error: "collections.errorPromise" });
    expect(followUpRequest(draft({ outcome: "PROMISED_TO_PAY", promisedPaymentDate: "2058-07-20", promisedAmount: "1.23456" }), "2058-07-31")).toEqual({ error: "collections.errorPromise" });
    expect(followUpRequest(draft({ outcome: "PROMISED_TO_PAY", promisedPaymentDate: "2058-07-01", promisedAmount: "10" }), "2058-07-31")).toEqual({ error: "collections.errorDates" });
    expect(followUpRequest(draft({ nextFollowUpOn: "2058-07-09" }), "2058-07-31")).toEqual({ error: "collections.errorDates" });
  });
});

describe("collections overview export", () => {
  it("builds the export path with the screen date", () => {
    expect(collectionsOverviewExportPath("2058-07-31", "xlsx")).toBe("/collections/overview/export/xlsx?asOf=2058-07-31");
  });
});
