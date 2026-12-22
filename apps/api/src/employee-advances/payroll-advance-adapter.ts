import { PayrollAdvanceError, type PayrollAdvancePort } from "../payroll/payroll-advance-port.js";
import { EmployeeAdvanceError, type EmployeeAdvanceService } from "./employee-advance-service.js";

/** ADR-108: lets a payroll run recover advances and undo that with the run. */
export class PayrollAdvanceAdapter implements PayrollAdvancePort {
  constructor(private readonly advances: EmployeeAdvanceService) {}

  open: PayrollAdvancePort["open"] = (tx, companyId, paidOnOrBefore) =>
    this.advances.openForPayroll(tx, companyId, paidOnOrBefore);

  recover: PayrollAdvancePort["recover"] = (tx, context, input) =>
    this.translate(() => this.advances.recoverFromPayroll(tx, context, input));

  undo: PayrollAdvancePort["undo"] = (tx, context, input) =>
    this.translate(() => this.advances.undoPayrollRecovery(tx, context, input));

  private async translate<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      // Posting failures keep the code the payroll screen already explains.
      if (error instanceof EmployeeAdvanceError) throw new PayrollAdvanceError(error.reason.replace(/^POSTING_/u, ""));
      throw error;
    }
  }
}
