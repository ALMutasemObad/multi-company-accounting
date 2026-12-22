---
title: "ADR-089 — Opening a matter behind the ethical wall"
status: "accepted for implementation"
date: "2026-12-22"
decision_owner: "Professional Services & Projects"
related:
  - "ADR-011-professional-ethical-wall.md"
  - "ADR-081-legal-conflict-checks.md"
  - "ADR-082-crm-opportunity-outcomes.md"
---

# فتح القضية مقيدة من لحظة إنشائها

## السياق

الجدار الأخلاقي F1 (ADR-011) يجعل القضية `RESTRICTED` فلا يراها إلا عضو نشط أو صاحب
منحة صريحة. لكن كل مشروع كان ينشأ `COMPANY`، ثم يُغيَّر وضعه بأمر مستقل من لوحة الوصول.
بين الأمرين تظهر القضية الجديدة، باسمها وعميلها، لكل من يملك `professional_projects.view`
في الشركة، ومنها القضية المفتوحة من فرصة CRM رابحة (ADR-082). هذه النافذة هي ما بقي من
"الجدار الأخلاقي عند الفتح" في خارطة الاستكمال.

## القرار

- `POST /professional-projects` يقبل `accessMode` اختياريًا: `COMPANY` أو `RESTRICTED`.
  غيابه يعني `COMPANY` كما كان، فلا يتغير سلوك أي عميل حالي ولا بصمة طلبات عدم التكرار
  السابقة.
- `RESTRICTED` يكتب وضع الوصول في صف المشروع نفسه داخل معاملة الإنشاء، مع عضوية المنشئ
  مديرًا، فلا توجد لحظة تكون فيها القضية مرئية للشركة. `accessVersion` يبقى `0`.
- طلب `RESTRICTED` يحتاج إضافة إلى `professional_projects.manage` صلاحية
  `professional_access.manage`، لأنه قرار جدار. وفتحه من فرصة يحتاج معها `crm.convert`
  كما في ADR-082.
- يُسجل `PROFESSIONAL_PROJECT_CREATED` في التدقيق مع `accessMode: "RESTRICTED"` عند
  التقييد، ولا يُكتب حدث `PROFESSIONAL_PROJECT_ACCESS_MODE_CHANGED` لأن الوضع لم يتغير.
- الواجهة: نموذج فتح المشروع من الفرصة الرابحة ونموذج «مشروع جديد» يعرضان خيار «افتحها
  مقيدة خلف الجدار الأخلاقي» لمن يملك `professional_access.manage` فقط، ويكون مؤشَّرًا
  افتراضيًا للقضية القانونية وغير مؤشَّر لغيرها. المنح لاحقًا من لوحة الوصول كما هي.
- لا ترحيل قاعدة بيانات ولا صلاحية جديدة ولا أثر مالي. يتغير عقد OpenAPI بحقل اختياري.

## خارج النطاق

- جعل فحص تعارض F2 إلزاميًا لفتح القضية: يبقى اختياريًا كما في ADR-081.
- قائمة حجب سلبية (Screening) لمستخدمين بأعينهم في قضية `COMPANY`.
- منح أعضاء إضافيين داخل أمر الإنشاء نفسه.
- Break-glass والوصول المؤقت.
- تغيير سياسة الأقفال أو Retry أو Isolation أو deadlines.
- إضافة نوع رمز مرجعي أو تغيير صيغته أو نطاق تفرده أو قابليته للتعديل.
- تغيير دلالة نقل BIGINT/DECIMAL أو رمز حالة معلن.
- السماح باستثناء جديد للوصول عبر حدود السياقات.
