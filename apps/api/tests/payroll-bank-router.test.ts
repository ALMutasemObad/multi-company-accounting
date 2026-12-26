import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { AuthService } from "../src/auth/auth-service.js";
import { createPayrollRouter } from "../src/payroll/payroll-router.js";
import { PayrollError } from "../src/payroll/payroll-service.js";

const employeeId = "1b7a8d78-a340-46c0-a059-4bf1acd6a746";
const runId = "f7b3b238-8f7a-42f4-bf29-f6c10a8661e7";
const context = { companyId: 11n, userId: 22n };
const idempotencyKey = "payroll-bank-router-key-1234";

function fixture(bank?: Record<string, unknown>) {
  const authorize = vi.fn<AuthService["authorize"]>().mockResolvedValue(context as never);
  const app = express();
  app.use(express.json());
  app.use(createPayrollRouter({ authorize } as never, {} as never, bank as never));
  return { app, authorize };
}

describe("ADR-111 payroll bank HTTP boundary", () => {
  it("guards writes with CSRF and the agreements permission, and never caches account reads", async () => {
    const setAccount = vi.fn().mockResolvedValue({ id: employeeId, employeeId, ibanLast4: "7519", bankCode: "80", beneficiaryName: "x", version: 0 });
    const listAccounts = vi.fn().mockResolvedValue({ data: [] });
    const { app, authorize } = fixture({ setAccount, listAccounts });
    const saved = await request(app).put(`/payroll/bank-accounts/${employeeId}`).set("Idempotency-Key", idempotencyKey)
      .send({ iban: "SA0380000000608010167519" });
    expect(saved.status).toBe(200);
    expect(saved.headers["cache-control"]).toBe("no-store");
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "payroll.agreements.manage", requireCsrf: true }));
    expect(setAccount).toHaveBeenCalledWith(context, employeeId, { iban: "SA0380000000608010167519", idempotencyKey });
    expect((await request(app).put(`/payroll/bank-accounts/${employeeId}`).set("Idempotency-Key", idempotencyKey).send({ iban: "SA03", extra: 1 })).status).toBe(400);
    const list = await request(app).get("/payroll/bank-accounts");
    expect(list.headers["cache-control"]).toBe("no-store");
  });

  it("sends the file as an attachment and maps missing accounts to 422", async () => {
    const exportFile = vi.fn().mockResolvedValue({ filename: "payroll-bank-transfer-2064-03.csv", content: Buffer.from("x") });
    const readiness = vi.fn().mockRejectedValue(new PayrollError("BANK_ACCOUNTS_MISSING"));
    const { app, authorize } = fixture({ exportFile, readiness });
    const file = await request(app).get(`/payroll/runs/${runId}/bank-file/export/csv`);
    expect(file.status).toBe(200);
    expect(file.headers["content-disposition"]).toBe('attachment; filename="payroll-bank-transfer-2064-03.csv"');
    expect(file.headers["cache-control"]).toBe("no-store");
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "payroll.runs.manage" }));
    expect((await request(app).get(`/payroll/runs/${runId}/bank-file/export/pdf`)).status).toBe(400);
    const missing = await request(app).get(`/payroll/runs/${runId}/bank-file`);
    expect(missing.status).toBe(422);
    expect(missing.body.reason).toBe("BANK_ACCOUNTS_MISSING");
  });

  it("reports the feature as unavailable when payroll runs without it", async () => {
    const { app } = fixture();
    const response = await request(app).get("/payroll/bank-accounts");
    expect(response.status).toBe(422);
    expect(response.body.reason).toBe("BANK_FILE_UNAVAILABLE");
  });
});
