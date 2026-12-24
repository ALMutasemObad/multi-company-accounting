import { expect, test } from "@playwright/test";
import { listMeta, mockWave4Api, type MockRequest } from "./wave4-api-mock.js";

/**
 * ADR-070/071 wave-4 treasury flows through the real UI with a mocked API.
 * Every record carries the E2E-W4- prefix and exists only in this test's
 * in-memory state, so the run leaves nothing behind.
 */
const cashBox = {
  id: "41", ledgerAccountId: "21", code: "E2E-W4-CASH", nameAr: "صندوق اختبار", nameEn: "E2E-W4 Cash box",
  accountType: "CASH", bankName: null, accountNumberMasked: null, ibanMasked: null, isActive: true, version: 0, holdsCheques: false,
};
const bank = {
  id: "42", ledgerAccountId: "22", code: "E2E-W4-BANK", nameAr: "بنك اختبار", nameEn: "E2E-W4 Bank",
  accountType: "BANK", bankName: "E2E-W4 Bank", accountNumberMasked: "****0042", ibanMasked: null, isActive: true, version: 0, holdsCheques: false,
};
const chequesHolding = {
  id: "43", ledgerAccountId: "23", code: "E2E-W4-CHQ", nameAr: "شيكات تحت التحصيل", nameEn: "E2E-W4 Cheques under collection",
  accountType: "CASH", bankName: null, accountNumberMasked: null, ibanMasked: null, isActive: true, version: 0, holdsCheques: true,
};
const sar = { id: "1", code: "SAR", nameAr: "ريال سعودي", decimals: 2, isBase: true, latestExchangeRate: null, latestExchangeRateDate: null };
const period = {
  id: "7", fiscalYearId: "3", periodNumber: 1, name: "E2E-W4 period",
  startDate: "2020-01-01", endDate: "2099-12-31", status: "OPEN", closedAt: null, reopenedAt: null, reopenReason: null, version: 0,
};

test("creates an internal transfer between two cash boxes, posts it, then reverses it (ADR-070)", async ({ page }) => {
  const permissions = [
    "cash_bank_accounts.view",
    "cash_transfers.view",
    "cash_transfers.manage",
    "cash_transfers.post",
    "currencies.view",
    "fiscal_periods.view",
  ];
  let status: "DRAFT" | "POSTED" | "REVERSED" | null = null;
  let version = 0;
  const sent: MockRequest[] = [];

  const transfer = () => ({
    id: "51",
    document: {
      id: "151", documentNumber: "E2E-W4-CT-1", documentDate: "2026-12-19",
      description: "E2E-W4 move cash to the bank", status, fiscalPeriodId: period.id, version,
    },
    fromCashBankAccountId: cashBox.id,
    toCashBankAccountId: bank.id,
    currencyId: sar.id,
    exchangeRate: "1.00000000",
    amount: "250.0000",
    baseAmount: "250.0000",
    referenceNumber: "E2E-W4-REF-1",
    notes: null,
  });

  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING", "TREASURY"],
    handler: async (request, respond) => {
      const { path, method } = request;
      if (path === "/cash-bank-accounts") {
        await respond.json({ data: [cashBox, bank], meta: listMeta(2) });
        return true;
      }
      if (path === "/currencies") {
        await respond.json({ data: [sar] });
        return true;
      }
      if (path === "/fiscal-periods") {
        await respond.json({ data: [period], meta: listMeta(1) });
        return true;
      }
      if (path === "/cash-transfers" && method === "POST") {
        sent.push(request);
        status = "DRAFT";
        await respond.json(transfer(), 201);
        return true;
      }
      if (path === "/cash-transfers") {
        await respond.json({ data: status ? [transfer()] : [], meta: listMeta(status ? 1 : 0) });
        return true;
      }
      if (path === "/cash-transfers/51/post" && method === "POST") {
        sent.push(request);
        status = "POSTED";
        version += 1;
        await respond.json(transfer());
        return true;
      }
      if (path === "/cash-transfers/51/reverse" && method === "POST") {
        sent.push(request);
        status = "REVERSED";
        version += 1;
        await respond.json(transfer());
        return true;
      }
      return false;
    },
  });

  // ADR-131: the question is asked in the in-app dialog; a native browser dialog is a regression.
  const nativeDialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    nativeDialogs.push(dialog.type());
    await dialog.dismiss();
  });

  await page.goto("/#treasury");
  await expect(page.getByRole("heading", { name: "Treasury management" })).toBeVisible();
  await page.getByRole("tab", { name: "Internal transfers" }).click();
  await expect(page.getByText("No internal transfers yet.")).toBeVisible();

  await page.locator(".cash-transfers-panel .toolbar").getByRole("button", { name: "New transfer" }).click();
  const dialog = page.getByRole("dialog", { name: "New transfer" });
  await dialog.getByLabel("From cash or bank account").selectOption(cashBox.id);
  await dialog.getByLabel("To cash or bank account").selectOption(bank.id);
  await dialog.getByLabel("Amount", { exact: true }).fill("250");
  await expect(dialog.getByLabel("Base currency amount")).toHaveValue("250.0000");
  await dialog.getByLabel("Description").fill("E2E-W4 move cash to the bank");
  await dialog.getByLabel("Reference number").fill("E2E-W4-REF-1");
  await dialog.getByRole("button", { name: "Save" }).click();

  const row = page.getByRole("row").filter({ hasText: "E2E-W4-CT-1" });
  await expect(row).toContainText("E2E-W4-CASH");
  await expect(row).toContainText("E2E-W4-BANK");
  await expect(row.locator(".status-chip")).toHaveText("Draft");
  expect(sent[0]?.body).toMatchObject({
    fromCashBankAccountId: cashBox.id,
    toCashBankAccountId: bank.id,
    currencyId: sar.id,
    amount: "250.0000",
    exchangeRate: "1.00000000",
    description: "E2E-W4 move cash to the bank",
  });

  await row.getByRole("button", { name: "Post", exact: true }).click();
  const postQuestion = page.getByRole("dialog", { name: "Post document E2E-W4-CT-1" });
  await expect(postQuestion).toBeVisible();
  await postQuestion.getByRole("button", { name: "Post", exact: true }).click();
  await expect(row.locator(".status-chip")).toHaveText("Posted");
  expect(sent[1]?.body).toMatchObject({ version: 0 });
  expect(sent[1]?.headers["idempotency-key"]).toBeTruthy();

  await row.getByRole("button", { name: "Reverse" }).click();
  const reverseQuestion = page.getByRole("dialog", { name: "Reverse document E2E-W4-CT-1" });
  await expect(reverseQuestion).toBeVisible();
  const reversalDate = await reverseQuestion.getByLabel("Reversal date").inputValue();
  expect(reversalDate).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
  await reverseQuestion.getByLabel("Reason").fill("E2E-W4 reversal reason");
  await reverseQuestion.getByRole("button", { name: "Reverse document", exact: true }).click();
  await expect(row.locator(".status-chip")).toHaveText("Reversed");
  expect(sent[2]?.body).toEqual({ version: 1, reason: "E2E-W4 reversal reason", reversalDate });
  expect(nativeDialogs).toEqual([]);
  expect(sent[2]?.headers["idempotency-key"]).toBeTruthy();
});

test("registers an incoming post-dated cheque, deposits and clears it, and returns a second one (ADR-071)", async ({ page }) => {
  const permissions = [
    "cash_bank_accounts.view",
    "cheques.view",
    "cheques.manage",
    "cheques.post",
    "currencies.view",
    "receipts.view",
  ];
  const dueDate = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const receipt = (id: string, number: string) => ({
    id,
    document: {
      id: `1${id}`, documentType: "RECEIPT", documentNumber: number, documentDate: "2026-12-19",
      description: "E2E-W4 receipt on the cheques account", status: "POSTED", fiscalPeriodId: period.id,
      version: 1, createdAt: "2026-12-19T09:00:00.000Z", postedAt: "2026-12-19T09:05:00.000Z",
    },
    customerId: "9", counterAccountId: null, cashBankAccountId: chequesHolding.id, paymentMethodId: "5",
    currencyId: sar.id, exchangeRate: "1.00000000", amount: "500.0000", baseAmount: "500.0000",
    realizedFxBaseAmount: "0.0000", referenceNumber: null, counterpartyNameSnapshot: "E2E-W4 Customer",
    counterpartyTaxMasked: null, counterpartyAddressSnapshot: null, notes: null, allocations: [],
  });
  const receipts = [receipt("61", "E2E-W4-REC-1"), receipt("62", "E2E-W4-REC-2")];

  type ChequeState = {
    id: string; chequeNumber: string; receiptId: string;
    status: "PENDING" | "DEPOSITED" | "CLEARED" | "RETURNED";
    bankCashBankAccountId: string | null; version: number; returnReason: string | null;
  };
  const cheques: ChequeState[] = [];
  const sent: MockRequest[] = [];
  const chequeView = (cheque: ChequeState) => ({
    id: cheque.id,
    direction: "INCOMING",
    status: cheque.status,
    chequeNumber: cheque.chequeNumber,
    bankName: "E2E-W4 Drawee Bank",
    dueDate,
    currencyId: sar.id,
    exchangeRate: "1.00000000",
    amount: "500.0000",
    receiptId: cheque.receiptId,
    paymentId: null,
    sourceDocumentNumber: receipts.find((item) => item.id === cheque.receiptId)?.document.documentNumber ?? null,
    sourceDocumentStatus: "POSTED",
    counterpartyName: "E2E-W4 Customer",
    holdingCashBankAccountId: chequesHolding.id,
    bankCashBankAccountId: cheque.bankCashBankAccountId,
    clearanceTransferId: cheque.status === "CLEARED" ? "59" : null,
    clearanceDocumentNumber: cheque.status === "CLEARED" ? "E2E-W4-CT-9" : null,
    depositedAt: cheque.status === "PENDING" ? null : "2026-12-19T10:00:00.000Z",
    clearedAt: cheque.status === "CLEARED" ? "2026-12-19T11:00:00.000Z" : null,
    returnedAt: cheque.status === "RETURNED" ? "2026-12-19T12:00:00.000Z" : null,
    returnReason: cheque.returnReason,
    notes: null,
    version: cheque.version,
  });

  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING", "TREASURY"],
    handler: async (request, respond) => {
      const { path, method, body } = request;
      if (path === "/cash-bank-accounts") {
        await respond.json({ data: [chequesHolding, bank], meta: listMeta(2) });
        return true;
      }
      if (path === "/currencies") {
        await respond.json({ data: [sar] });
        return true;
      }
      if (path === "/receipts") {
        await respond.json({ data: receipts, meta: listMeta(receipts.length) });
        return true;
      }
      if (path === "/cheques" && method === "POST") {
        sent.push(request);
        const cheque: ChequeState = {
          id: String(71 + cheques.length),
          chequeNumber: String(body.chequeNumber),
          receiptId: String(body.receiptId),
          status: "PENDING",
          bankCashBankAccountId: null,
          version: 0,
          returnReason: null,
        };
        cheques.push(cheque);
        await respond.json(chequeView(cheque), 201);
        return true;
      }
      if (path === "/cheques") {
        await respond.json({ data: cheques.map(chequeView), meta: listMeta(cheques.length) });
        return true;
      }
      const action = /^\/cheques\/(\d+)\/(deposit|clear|return)$/u.exec(path);
      if (action && method === "POST") {
        sent.push(request);
        const cheque = cheques.find((item) => item.id === action[1])!;
        if (action[2] === "deposit") {
          cheque.status = "DEPOSITED";
          cheque.bankCashBankAccountId = String(body.bankCashBankAccountId);
        } else if (action[2] === "clear") {
          cheque.status = "CLEARED";
          cheque.bankCashBankAccountId = String(body.bankCashBankAccountId);
        } else {
          cheque.status = "RETURNED";
          cheque.returnReason = String(body.reason);
        }
        cheque.version += 1;
        await respond.json(chequeView(cheque));
        return true;
      }
      return false;
    },
  });

  // ADR-131: the question is asked in the in-app dialog; a native browser dialog is a regression.
  const nativeDialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    nativeDialogs.push(dialog.type());
    await dialog.dismiss();
  });

  await page.goto("/#treasury");
  await expect(page.getByRole("heading", { name: "Treasury management" })).toBeVisible();
  await page.getByRole("tab", { name: "Cheques" }).click();
  await expect(page.getByText("No cheques", { exact: true })).toBeVisible();

  async function registerCheque(receiptId: string, chequeNumber: string) {
    await page.locator(".cheques-panel .toolbar").getByRole("button", { name: "Register cheque" }).click();
    const dialog = page.getByRole("dialog", { name: "Register cheque" });
    await dialog.getByLabel("Receipt").selectOption(receiptId);
    await dialog.getByLabel("Cheque number").fill(chequeNumber);
    await dialog.getByLabel("Drawee bank").fill("E2E-W4 Drawee Bank");
    await dialog.getByLabel("Due date").fill(dueDate);
    await dialog.getByRole("button", { name: "Save" }).click();
    const row = page.getByRole("row").filter({ hasText: chequeNumber });
    await expect(row.locator(".status-chip")).toHaveText("Pending");
    return row;
  }

  const first = await registerCheque("61", "E2E-W4-CHQ-1");
  await expect(first).toContainText("E2E-W4 Customer");
  await expect(first).toContainText("E2E-W4-CHQ");
  expect(sent[0]?.body).toMatchObject({ direction: "INCOMING", receiptId: "61", chequeNumber: "E2E-W4-CHQ-1", dueDate });

  await first.getByRole("button", { name: "Deposit" }).click();
  const depositDialog = page.getByRole("dialog", { name: "Deposit cheque E2E-W4-CHQ-1" });
  await depositDialog.getByLabel("Bank account").selectOption(bank.id);
  await depositDialog.getByRole("button", { name: "Deposit" }).click();
  await expect(first.locator(".status-chip")).toHaveText("Deposited");
  expect(sent[1]?.body).toMatchObject({ version: 0, bankCashBankAccountId: bank.id });

  await first.getByRole("button", { name: "Clear" }).click();
  const clearDialog = page.getByRole("dialog", { name: "Clear cheque E2E-W4-CHQ-1" });
  await expect(clearDialog.getByLabel("Bank account")).toHaveValue(bank.id);
  await clearDialog.getByRole("button", { name: "Clear" }).click();
  await expect(first.locator(".status-chip")).toHaveText("Cleared");
  await expect(first).toContainText("E2E-W4-CT-9");
  expect(sent[2]?.body).toMatchObject({ version: 1, bankCashBankAccountId: bank.id });
  expect(sent[2]?.headers["idempotency-key"]).toBeTruthy();

  const second = await registerCheque("62", "E2E-W4-CHQ-2");
  await second.getByRole("button", { name: "Return" }).click();
  const returnQuestion = page.getByRole("dialog", { name: "Mark cheque E2E-W4-CHQ-2 as returned" });
  await expect(returnQuestion).toBeVisible();
  await returnQuestion.getByLabel("Reason").fill("E2E-W4 insufficient funds");
  await returnQuestion.getByRole("button", { name: "Mark as returned", exact: true }).click();
  await expect(second.locator(".status-chip")).toHaveText("Returned");
  expect(sent.at(-1)?.body).toMatchObject({ version: 0, reason: "E2E-W4 insufficient funds" });
  expect(nativeDialogs).toEqual([]);
});
