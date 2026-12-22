import { tableToXlsx } from "../../document-output-kernel/tabular-profile.js";
import type { TabularRows } from "../../document-output-kernel/model.js";
import type { InventoryStockCard } from "./stock-card-service.js";

const movementTypeAr: Record<string, string> = {
  OPENING_BALANCE: "رصيد افتتاحي",
  RECEIPT: "استلام",
  ISSUE: "صرف",
  TRANSFER: "تحويل",
  ADJUSTMENT_IN: "تسوية زيادة",
  ADJUSTMENT_OUT: "تسوية نقص",
};

const sourceTypeAr: Record<string, string> = {
  SALES_INVOICE: "فاتورة مبيعات",
  SALES_CREDIT_NOTE: "إشعار دائن مبيعات",
  PURCHASE_INVOICE: "فاتورة مشتريات",
  PURCHASE_DEBIT_NOTE: "إشعار مدين مشتريات",
};

export function inventoryStockCardXlsx(card: InventoryStockCard) {
  const rows: TabularRows = [
    [{ value: "بطاقة صنف", style: 1 }],
    [
      { value: "الصنف", style: 3 },
      { value: `${card.inventoryItem.code} — ${card.inventoryItem.nameAr}` },
      { value: "الوحدة", style: 3 },
      { value: card.inventoryItem.unitOfMeasure.code },
    ],
    [
      { value: "المستودع", style: 3 },
      { value: card.warehouse ? `${card.warehouse.code} — ${card.warehouse.nameAr}` : "كل المستودعات داخل النطاق" },
      { value: "من", style: 3 },
      { value: card.from },
      { value: "إلى", style: 3 },
      { value: card.to },
    ],
    [
      { value: "الرصيد الافتتاحي (كمية)", style: 3 },
      { value: card.opening.quantity, numeric: true },
      { value: "الرصيد الافتتاحي (قيمة)", style: 3 },
      { value: card.opening.valueBase, numeric: true },
    ],
    ["التاريخ", "رمز الحركة", "نوع الحركة", "الحالة", "المستند المصدر", "المستودع", "الاتجاه", "كمية داخلة", "كمية خارجة", "تكلفة الوحدة", "القيمة", "الكمية الجارية", "القيمة الجارية"]
      .map((value) => ({ value, style: 2 })),
    ...card.rows.map((row) => [
      { value: row.date },
      { value: row.movementNumber },
      { value: movementTypeAr[row.movementType] ?? row.movementType },
      { value: row.status === "REVERSED" ? "معكوسة" : "مرحّلة" },
      {
        value: row.sourceType
          ? `${sourceTypeAr[row.sourceType] ?? row.sourceType}${row.sourceDocumentNumber ? ` ${row.sourceDocumentNumber}` : ""}`
          : "",
      },
      { value: `${row.warehouse.code} — ${row.warehouse.nameAr}` },
      { value: row.direction === "IN" ? "داخل" : "خارج" },
      { value: row.quantityIn, numeric: true },
      { value: row.quantityOut, numeric: true },
      { value: row.isCostInitialized ? row.unitCostBase : "", numeric: row.isCostInitialized },
      { value: row.valueBase, numeric: true },
      { value: row.runningQuantity, numeric: true },
      { value: row.runningValueBase, numeric: true },
    ]),
    [
      { value: "الرصيد الختامي (كمية)", style: 3 },
      { value: card.closing.quantity, numeric: true, style: 5 },
      { value: "الرصيد الختامي (قيمة)", style: 3 },
      { value: card.closing.valueBase, numeric: true, style: 5 },
    ],
  ];
  return tableToXlsx(rows, "بطاقة الصنف");
}
