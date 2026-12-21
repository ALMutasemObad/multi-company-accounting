---
title: "ADR-092 — Purchase requests approved before a purchase order"
status: "accepted for implementation"
date: "2026-12-18"
decision_owner: "Purchases"
related:
  - "ADR-005-shared-approval-engine.md"
  - "ADR-033-purchase-orders.md"
  - "ADR-034-purchase-goods-receipts.md"
  - "CONCURRENCY_DEADLOCK_DEADLINE_POLICY_AR.md"
---

# طلب الشراء قبل أمر الشراء

## السياق

بعد ADR-033 وADR-034 تبدأ دورة الشراء من أمر الشراء مباشرة: من يملك صلاحية
`purchase_orders.manage` يكتب الأمر ويعتمده بنفسه. لا يوجد مستند يسجل أن قسمًا احتاج
شيئًا، ولا فصل بين من يطلب ومن يوافق على الإنفاق قبل التفاوض مع المورد. هذه الثغرة
الأخيرة في الموجة الثالثة من خارطة استكمال النظام.

## القرار

- `purchase_requests` و`purchase_request_lines` يملكها سياق Purchases. الرمز
  `PRQ-000001` يولده الخادم من `master_data_code_sequences`، ولكل طلب `public_id`
  (UUID) يُستخدم معرّفًا للموضوع في محرك الموافقات كما في مسير الرواتب.
- الطلب **سجل تشغيلي فقط**: لا قيد ولا حركة مخزون ولا ذمة مورد. الأسعار فيه تقديرية
  والمورد مقترح فقط.
- الحالات: `DRAFT` → `AWAITING_APPROVAL` → `APPROVED` → `ORDERED`، و`CANCELLED`
  من `DRAFT` أو `APPROVED`. الرفض يعيد الطلب إلى `DRAFT` مع سبب الرفض ليُصحح ويُعاد.
  لا إلغاء أثناء انتظار القرار؛ المعتمد يرفضه بدلًا من ذلك.
- الاعتماد عبر **محرك الموافقات المشترك** (ADR-005) بنوع موضوع جديد
  `PURCHASE_REQUEST`: `POST /approval-requests` بصلاحية `purchase_requests.manage`،
  وفصل المهام إلزامي (`MAKER_CHECKER_VIOLATION` إن حاول مقدم الطلب اعتماده). لقطة
  SHA-256 للرأس والبنود تثبت ما رآه المعتمد، وأي اختلاف عند القرار يرفضه
  (`SUBJECT_CHANGED`).
- التعديل للمسودة فقط مع `version`. البند المخزني يحتاج مستودعًا.
- التحويل: `POST /purchase-requests/{id}/purchase-order` (صلاحيتا
  `purchase_orders.manage` و`purchase_requests.view` و`Idempotency-Key`) لطلب `APPROVED`
  فقط. يحدد المستخدم المورد والعملة والتاريخ، وسعرًا وخصمًا وحساب مدين لكل بند مرة واحدة
  (`ORDER_LINES_MISMATCH` إن نقص بند أو تكرر). ينشئ أمر شراء **مسودة** واحدًا بكميات
  الطلب وأصنافه ومستودعه، وتاريخه المتوقع افتراضيًا "مطلوب قبل"، ويصبح الطلب `ORDERED`
  مرتبطًا بالأمر (علاقة 1-1). اعتماد الأمر نفسه يبقى كما في ADR-033.
- `purchase_requests.view` و`purchase_requests.manage` ضمن وحدة `PURCHASES`.

## ترتيب الأقفال

- القرار: صف `approval_requests` ثم صف `purchase_requests` `FOR UPDATE` (يملكه
  المحرك ثم المنفذ).
- التحويل: سجل Idempotency، ثم صف الطلب `FOR UPDATE`، ثم تسلسل رمز أمر الشراء، ثم
  إنشاء الأمر. لا مسار يقفل أمر الشراء ثم الطلب، فلا دورة.

## خارج النطاق

- إلزام وجود طلب معتمد قبل أي أمر شراء: إعداد للشركة لاحقًا؛ الأمر المباشر يبقى متاحًا.
- تقسيم طلب واحد على عدة أوامر أو موردين، ودمج عدة طلبات في أمر واحد.
- طلبات عروض الأسعار من الموردين ومقارنتها.
- حدود اعتماد حسب المبلغ أو أكثر من مستوى اعتماد.

## العواقب والحدود

- `ORDERED` حالة نهائية للطلب: إن أُلغي أمر الشراء لاحقًا يُنشأ طلب جديد.
- يجب على من يدمج هذا التغيير بعد تغيير آخر يعدّل ENUM `approval_requests.subject_type`
  أن يجمع القيم كلها في `MODIFY` واحد.
