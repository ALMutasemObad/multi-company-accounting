---
title: "ADR-030 — Financial fulfillment of payroll runs and employee expense claims"
status: "accepted for implementation"
date: "2026-12-14"
decision_owner: "Core Accounting, with Payroll, Employee Expenses and Payments as consumers"
related:
  - "ADR-020-employee-expense-claims.md"
  - "ADR-023-central-accounting-mappings.md"
  - "ADR-029-private-payroll-operations.md"
---

# الأثر المالي لمسير الرواتب ومطالبات مصروفات الموظفين

## السياق

يتوقف مسير الرواتب اليوم عند `APPROVED`، وتتوقف مطالبة المصروف عند
`READY_FOR_PAYMENT`. أجّل ADR-020 وADR-029 الأثر المالي حتى تُعتمد حسابات المصروف
والالتزام وأداة السداد. اكتمل مركز تعيين الحسابات (ADR-023) فأصبح ممكنًا حل
الحسابات دون بحث عن قالب أو رقم.

## القرار

### 1. مرحلتان: استحقاق ثم سداد

كل مستند معتمد يمر بمرحلتين مستقلتين:

1. **الاستحقاق**: قيد يكتبه PostingEngine وحده بمستند محاسبي جديد:
   - مسير الرواتب `PAYROLL_ACCRUAL`: مدين `PAYROLL_EXPENSE` بإجمالي الاستحقاق،
     ودائن `PAYROLL_PAYABLE` بصافي المستحق. الإصدار الحالي بلا خصومات، فالإجمالي
     يساوي الصافي، والخطة تبقى متوازنة عند إضافة الخصومات لاحقًا بحسابات التزام أخرى.
     (أضاف ADR-090 الاستقطاعات: الصافي يبقى في السطر 2، والاستقطاعات لجهات أخرى
     على `PAYROLL_DEDUCTIONS_PAYABLE`.)
   - مطالبة المصروف `EMPLOYEE_EXPENSE_ACCRUAL`: سطر مدين لكل بند على
     `EMPLOYEE_EXPENSE_DEFAULT` بمركز تكلفة البند، ودائن واحد على
     `EMPLOYEE_REIMBURSEMENT_PAYABLE` بإجمالي المطالبة.
2. **السداد**: سند صرف عادي يملكه Payments، بالحساب المقابل المباشر
   (`counterAccountId`) هو حساب الالتزام نفسه. يُنشئه المالك كمسودة عبر منفذ
   `SourcePaymentDraftPort` (يملكه Payments في `apps/api/src/payments`) ثم يُرحَّل من شاشة سندات الصرف بصلاحياتها المعتادة. لا يكتب Payroll أو
   Employee Expenses في جدول `payments`.

يُحسب «مدفوع» من حالة سند الصرف المرتبط وقت القراءة. لا يُنسخ الدفع إلى السياق
المالك، ولا Outbox لأن لا مستهلك لاحق للـcommit.

### 2. الحالات

```text
Payroll:  APPROVED -> POSTED -> (reverse) -> APPROVED
Expense:  READY_FOR_PAYMENT -> POSTED -> (reverse) -> READY_FOR_PAYMENT
```

العكس مرفوض بـ`PAYMENT_EXISTS` ما دام سند الصرف المرتبط قائمًا (مسودة أو مرحّل)؛ يُسمح به بعد إلغاء السند أو عكسه، ويُفك عندها ربط السند والقيد. العكس يستخدم قيد العكس في
PostingEngine ولا يعيد حل التعيين الحالي.

### 3. التاريخ والفترة

- تاريخ قيد الرواتب هو آخر يوم في فترة المسير، ويجب أن تكون فترته المالية مفتوحة.
- تاريخ قيد المطالبة يختاره المرحّل، ويجب أن يكون بعد آخر تاريخ بند وداخل فترة مفتوحة.

### 4. الخصوصية

يظهر في دفتر الأستاذ **مجموع** الرواتب للشهر فقط، دون اسم موظف أو سطر لكل موظف.
تبقى تفاصيل كل موظف داخل اللقطة المشفرة كما في ADR-029. الترحيل والعكس وإنشاء سند
الصرف للرواتب للمالك وحده، ويعاد فحص الملكية داخل المعاملة.

### 5. المفاتيح المفعّلة

تُفعَّل أربعة مفاتيح في `activeAccountingDefaultMappingKeys` مع مستهلكيها:

| المفتاح | الفئة | حساب القالب |
|---|---|---|
| `PAYROLL_EXPENSE` | `EXPENSE` | `salary-expense` |
| `PAYROLL_PAYABLE` | `LIABILITY` | `salaries-payable` |
| `EMPLOYEE_EXPENSE_DEFAULT` | `EXPENSE` | `misc-expense` |
| `EMPLOYEE_REIMBURSEMENT_PAYABLE` | `LIABILITY` | `accrued-expenses` |

يبذرها ترحيل للشركات القائمة من حساب القالب إن وُجد وكان مؤهلًا، وإلا يبقى المفتاح
`UNMAPPED` ويرفض الترحيل برسالة تطلب ضبطه من إعدادات الحسابات الافتراضية. يضاف
`GET/PUT /accounting/default-mappings` ولوحة إعدادات لتغيير الحساب، وكل تغيير يرفع
نسخة التعيين.

### 6. المنافذ

- `SourceAccrualPort` يملكه Core Accounting (`core-accounting/source-accruals`): يحجز رقم المستند، ويحل المفاتيح داخل المعاملة عبر `resolveAccountingDefaultForCommand`، ويرحّل بـPostingEngine.
- `SourcePaymentDraftPort` يملكه Payments ويغلّف `PaymentService.createDraftInTransaction`.
- يستورد Payroll وEmployee Expenses الأنواع وأصناف الأخطاء فقط، ويحقن `server.ts` التنفيذ. بقيت قواعد `architecture-boundaries.json` كما هي.
- الصلاحيات: ترحيل الرواتب وعكسها وتجهيز صرفها للمالك مع `payroll.runs.manage`؛ ومطالبات المصروفات بالصلاحية الجديدة `employee_expenses.fulfill`؛ وتغيير الحسابات الافتراضية بـ`accounting_defaults.manage`.

### 7. التزامن والأقفال

الترتيب: Idempotency، ثم نطاق السياق المالك (`PayrollCompanyScope` أو المطالبة)،
ثم المستند المحاسبي والفترة داخل PostingEngine، ثم الحساب ثم صف التعيين. تفرد
المصدر مضمون بمعرف المستند المحاسبي الفريد على الدورة أو المطالبة.

## ما لا يشمله القرار

الخصومات والضرائب والتأمينات، ملف التحويل البنكي، قسيمة الراتب PDF، السلف والعهد (نُفذت في ADR-093)،
ورسوم الصرف بعملة أجنبية. كلها شرائح لاحقة.
