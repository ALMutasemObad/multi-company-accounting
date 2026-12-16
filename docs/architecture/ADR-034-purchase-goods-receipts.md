---
title: "ADR-034 — Goods receipts against purchase orders"
status: "accepted for implementation"
date: "2026-12-16"
decision_owner: "Purchases"
related:
  - "ADR-033-purchase-orders.md"
  - "INVENTORY_CONTEXT_FOUNDATION_AR.md"
  - "CONCURRENCY_DEADLOCK_DEADLINE_POLICY_AR.md"
---

# استلام البضاعة لأوامر الشراء

## السياق

بعد ADR-033 صار يمكن فوترة أمر شراء معتمد، لكن لا شيء يثبت أن البضاعة وصلت فعلًا
قبل أن يُدفع للمورد. في الوضع الحالي تدخل الكمية والقيمة إلى المخزون عند ترحيل فاتورة
المشتريات، ولا يوجد حساب "بضاعة مستلمة لم تُفوتر" (GRNI).

## القرار

- `purchase_receipts` و`purchase_receipt_lines` يملكها سياق Purchases. الرمز
  `GRN-000001` يولده الخادم من `master_data_code_sequences`.
- الاستلام **سجل تشغيلي فقط**: لا يكتب قيدًا ولا حركة مخزون ولا ذمة. المخزون وقيمته
  يدخلان عند ترحيل الفاتورة كما هو اليوم، فلا يُحسب المخزون مرتين.
- `POST /purchase-orders/{id}/receipts` (صلاحية `purchase_orders.receive` و
  `Idempotency-Key`) لأمر `APPROVED` فقط، بتاريخ لا يسبق تاريخ الأمر، ولا يتجاوز
  مجموع المستلم غير الملغى كمية البند (`RECEIPT_EXCEEDS_ORDER`).
- **المطابقة الثلاثية**: بند له صنف مخزني لا يُفوتر بأكثر من المستلم
  (`INVOICE_EXCEEDS_RECEIPT`). بنود الخدمات بلا صنف لا تحتاج استلامًا.
- `POST /purchase-orders/{id}/receipts/{receiptId}/cancel` يلغي الاستلام بسبب و
  `version`، ويرفض (`RECEIPT_ALREADY_INVOICED`) إذا نزل المستلم عن المفوتر الحي.
- ترتيب الأقفال: سجل Idempotency ثم صف أمر الشراء `FOR UPDATE` ثم تسلسل الرمز، نفس
  ترتيب إنشاء الفاتورة من الأمر، فيتسلسل الاستلام والفوترة على الأمر نفسه.

## خارج النطاق

- قيد GRNI وإدخال المخزون عند الاستلام: يحتاج قرارًا محاسبيًا مستقلًا لأنه يغيّر
  منطق ترحيل فاتورة المشتريات.
- مستودع لكل استلام، والاستلام الجزئي لأكثر من مستودع.
