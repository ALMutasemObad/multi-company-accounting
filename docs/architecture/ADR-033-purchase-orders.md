---
title: "ADR-033 — Purchase orders that draft purchase invoices"
status: "accepted for implementation"
date: "2026-12-14"
decision_owner: "Purchases"
related:
  - "INVENTORY_CONTEXT_FOUNDATION_AR.md"
  - "CONCURRENCY_DEADLOCK_DEADLINE_POLICY_AR.md"
---

# أوامر الشراء

## السياق

كانت دورة المشتريات تبدأ من فاتورة المورد مباشرة، فلا يوجد مستند التزام يُعتمد قبل
التوريد ولا تتبع لما فُوتر من الكميات المطلوبة. وثيقة أساس المخزون تبقي الفاتورة
المرحلة مستند الكمية والقيمة في الوضع الانتقالي.

## القرار

- `purchase_orders` و`purchase_order_lines` يملكها سياق Purchases. الرمز `PO-000001`
  يولده الخادم ذريًا من `master_data_code_sequences` ولا يعدّل.
- الحالات: `DRAFT` (قابل للتعديل بـoptimistic `version`) ثم `APPROVED` ثم `CLOSED`،
  أو `CANCELLED` من المسودة أو من معتمد لم تُنشأ منه فاتورة حية.
- أمر الشراء لا يكتب قيدًا ولا حركة مخزون ولا ذمة. البند يحفظ حساب المدين ومركز
  التكلفة والضريبة المقترحة كي تُبنى منها الفاتورة؛ الضريبة تحسب في الفاتورة.
- `POST /purchase-orders/{id}/invoices` (صلاحية `purchase_invoices.create` مع
  `purchase_orders.view`) ينشئ مسودة فاتورة عبر منفذ Purchases نفسه
  (`createImportedDraft` بمصدر `PURCHASE_ORDER`) بالكميات المختارة، ويوزع خصم البند
  نسبيًا مع تقريب `ROUND_HALF_UP`، ويسجل ما استهلكته في
  `purchase_order_invoices` و`purchase_order_invoice_lines`. الترحيل يبقى مسار الفاتورة
  المعتاد بكل قيوده ومخزونه.
- الكمية المفوترة = مجموع روابط الفواتير غير الملغاة وغير المعكوسة. لا يجوز أن تتجاوز
  كمية البند (`INVOICE_EXCEEDS_ORDER`). إلغاء مسودة الفاتورة يعيد كميتها تلقائيًا.
- `purchase_orders.view` و`purchase_orders.manage` ضمن وحدة `PURCHASES`.

## ترتيب الأقفال

إنشاء الفاتورة من الأمر: سجل Idempotency، ثم صف أمر الشراء `FOR UPDATE`، ثم تسلسل
مستند الفاتورة وإنشاؤها. أمران متزامنان على الأمر نفسه يتسلسلان، فلا يتجاوز مجموعهما
الكمية. مسارات الفاتورة الأخرى لا تقفل أمر الشراء.

## العواقب والحدود

- تعديل كميات مسودة الفاتورة بعد إنشائها لا يغير ما سجله الأمر؛ الأمر يتتبع ما حوّله.
- إذن الاستلام المستقل وقيد "بضاعة مستلمة لم تُفوتر" يحتاجان قرارًا لاحقًا؛ تبقى
  الفاتورة مستند الاستلام كما في الوضع الانتقالي.
