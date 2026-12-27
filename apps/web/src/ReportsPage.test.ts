import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { localizedCopyFor } from "./i18n";
import { reportCenterCopy } from "./i18n/locales/report-center";
import { runReportExport } from "./ReportsPage";

describe("report export failure (task 112)", () => {
  it("shows the translated export message instead of a raw network error", async () => {
    const setError = vi.fn();
    const message = localizedCopyFor(reportCenterCopy, "ar", "ar").exportError;
    await runReportExport(() => Promise.reject(new TypeError("Failed to fetch")), message, setError);
    expect(setError).toHaveBeenCalledWith("");
    expect(setError).toHaveBeenLastCalledWith(message);
    expect(message).not.toContain("Failed to fetch");
  });

  it("keeps the already translated ApiError message", async () => {
    const setError = vi.fn();
    await runReportExport(
      () => Promise.reject(new ApiError("لا تملك الصلاحية المطلوبة لتنفيذ هذا الإجراء.", 403, "FORBIDDEN")),
      "export failed",
      setError,
    );
    expect(setError).toHaveBeenLastCalledWith("لا تملك الصلاحية المطلوبة لتنفيذ هذا الإجراء.");
  });

  it("does not set an error when the export succeeds", async () => {
    const setError = vi.fn();
    await runReportExport(() => Promise.resolve(), "export failed", setError);
    expect(setError).toHaveBeenCalledTimes(1);
    expect(setError).toHaveBeenCalledWith("");
  });

  it("has the export failure message in all four locales", () => {
    for (const locale of ["ar", "en", "ur", "hi"] as const) {
      expect(reportCenterCopy[locale].exportError.trim().length).toBeGreaterThan(0);
    }
  });
});
