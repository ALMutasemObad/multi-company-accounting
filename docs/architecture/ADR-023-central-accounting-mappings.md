---
title: "ADR-023 — Central Accounting Default Mappings"
status: "accepted; ADM-1, ADM-4 (first slice: customers and suppliers), ADM-5A (inventory), ADM-5B (realized FX) and ADM-5C (annual close) implemented"
version: "1.6"
date: "2026-09-21"
decision_owner: "Core Accounting"
related:
  - "ARCHITECTURE_GUARDRAILS_AR.md"
  - "BOUNDED_CONTEXT_MAP_AR.md"
  - "ADR-003-domain-boundaries-and-eventing.md"
  - "ADR-018-business-profile-and-progressive-compliance.md"
  - "CONCURRENCY_DEADLOCK_DEADLINE_POLICY_AR.md"
  - "FINANCIAL_CLOSE_WORKFLOW_AR.md"
  - "CENTRAL_ACCOUNTING_MAPPINGS_SLICE_AR.md"
---

# ADR-023: مركز تعيين الحسابات التشغيلية الافتراضية

> **حالة التنفيذ (2026-12-14):** نُفذ جدول `CompanyAccountingDefaultMapping` ومنافذ
> Read/Command/Setup في `apps/api/src/core-accounting/default-mappings/`، ونُقل الإقفال
> السنوي (ADM-5C) إلى الصف المادي `RETAINED_EARNINGS` وأزيل بحث `3300` من Runtime ومن
> سجل الدين المعماري. **قرار تبسيط:** بوابة 13/13 ووضع dual-read التشخيصي لا تُشترط
> قبل نقل مستهلك واحد؛ يُبذر ويُرحّل كل مفتاح في التغيير نفسه الذي ينقل مستهلكه مع
> واجهة استبداله (`activeAccountingDefaultMappingKeys`). يبقى قيد «صف أو خطأ، بلا رجوع
> إلى قالب أو رقم» كما هو. المتبقي: GET/PUT والواجهة، ثم ADM-4 وADM-5A/B.
>
> **تحديث (2026-12-27):** GET/PUT وشاشة «الحسابات الافتراضية» موجودة، ونُقل المخزون
> (ADM-5A، ADR-041). ونُقل الآن ربح وخسارة فروق العملة المحققة (ADM-5B): سندا القبض
> والصرف يقرآن `REALIZED_FX_GAIN` و`REALIZED_FX_LOSS` من الصفوف المادية بلا أقفال،
> ثم يثبتان صف الحساب الذي يرحّل إليه القيد فعلًا بعد أن يقفل PostingEngine الحسابات
> (`RealizedFxAccountService.assertStillCurrent`). الترحيل `20261227210000` يملأ الصفين
> للشركات القائمة من حسابي القالب نفسيهما اللذين كان البحث القديم يستعملهما، فلا يتغير
> حساب أي قيد عند النشر. لا رجوع إلى قالب أو رمز. المتبقي من هذا القرار: بقية ADM-4
> (انظر «حالة ADM-4» في آخر الملف).

## السياق

تحتاج الوحدات التشغيلية إلى حسابات دفتر الأستاذ لأغراض مختلفة. التنفيذ الحالي لا
يملك مصدرًا واحدًا لهذه الافتراضات، بل يجمع بين ثلاثة أنماط مختلفة:

1. مراجع محفوظة تمثل حقيقة خاصة بكيان أو مستند، مثل حساب ذمم العميل أو المورد،
   وحساب إيراد ملف بيع الصنف، وحسابات بنود الفواتير.
2. إعدادات يملكها سياق آخر، مثل حساب دفتر الصندوق/البنك وحسابي معدل الضريبة.
3. استدلال وقت التشغيل داخل Inventory وFX وFinancial Close من
   `sourceTemplateKey` أو من رقم الحساب `3300`.

النمط الثالث يربط صحة الأوامر المالية بالقالب الأولي، ويكرر قواعد الأهلية، ولا يسمح
للمنشأة بتغيير حساب تشغيلي واحد من مكان واضح. أما جمع الأنماط الثلاثة كلها في جدول
واحد فسيكسر ملكية السياقات واللقطات التاريخية. لذلك يلزم فصل **افتراض الشركة** عن
**الحقيقة الخاصة بالكيان أو المستند**.

## جرد التنفيذ الحالي الذي يحكم القرار

| الاستعمال الحالي | مصدر الحساب | الدلالة التي يجب الحفاظ عليها |
|---|---|---|
| `Customer.receivableAccountId` | يرسله إنشاء/تعديل العميل، ويستخدمه Sales وTreasury لاحقًا | حقيقة خاصة بالطرف؛ لا تتغير عند تغيير الافتراض |
| `Supplier.payableAccountId` | يرسله إنشاء/تعديل المورد | حقيقة خاصة بالطرف؛ لا تتغير عند تغيير الافتراض |
| `SalesItemSellingProfile.revenueAccountId` | يضبط لكل صنف | حقيقة ملف بيع الصنف؛ الافتراض يملأ الجديد فقط |
| `SalesInvoiceLine.revenueAccountId` | يحفظ مع بند الفاتورة | لقطة مستند لا يعاد تفسيرها |
| `PurchaseInvoiceLine.debitAccountId` | يحفظ مع بند الفاتورة | لقطة مستند، وقد يكون أصلًا أو مصروفًا باختيار صريح |
| Inventory: أصل المخزون وCOGS | بحث وقت التشغيل عن `inventory` و`purchases` تحت `SMALL_BUSINESS_GENERAL` | افتراض شركة حقيقي يجب نقله إلى المركز |
| Inventory: الزيادة/النقص/الافتتاحي | بحث عن `misc-income` أو `misc-expense` أو `retained-earnings`، ثم حفظ `offsetAccountId` على الحركة | يحل المركز الحساب قبل الترحيل، وتبقى الحركة لقطة تاريخية |
| FX المحقق | `RealizedFxAccountService` يبحث عن `realized-fx-gain/loss` تحت القالب القديم | افتراض شركة حقيقي يجب نقله إلى المركز |
| الإقفال السنوي | `FinancialCloseService` يبحث مباشرة عن الحساب ذي الرمز `3300` | دين تقني يجب إزالته عبر Port مركزي |
| `TaxRate.outputTaxAccountId/inputTaxAccountId` | يملكه Tax لكل معدل | إعداد خاص بمعدل الضريبة؛ لا ينقل إلى المركز |
| `CashBankAccount.ledgerAccountId` | يملكه Treasury لكل أداة | حقيقة خاصة بالصندوق/البنك؛ لا ينقل إلى المركز |
| `Receipt/Payment.counterAccountId` | اختيار خاص بالحركة | حقيقة مستند؛ لا ينقل إلى المركز |
| `CashFlowAccountMapping.accountId` | تصنيف محفوظ تملكه Reporting | يبقى لدى Reporting؛ يفحصه Account lifecycle عبر Port المالك |
| القيد اليدوي ومراكز التكلفة | اختيار صريح في المستند | خارج مفهوم default mapping |
| دورة حياة `Account` | `Account` بلا `version`، والتعطيل يفحص الأبناء النشطين فقط، بينما الحذف يعد علاقات متعددة مباشرة من Prisma ولا يشمل كل التاريخ | فجوة اتساق وحدود؛ تعالج بـCAS وحارس استعمال مركب عبر Ports المالكين |

المراجع التنفيذية لهذا الجرد هي `apps/api/prisma/schema.prisma`،
`apps/api/src/accounts/default-chart-template.ts`،
`apps/api/src/core-accounting/realized-fx-account-service.ts`،
`apps/api/src/inventory/inventory-movement-service.ts`،
`apps/api/src/fiscal/financial-close-service.ts`، وخدمات العملاء والموردين والفواتير.
ويثبت `apps/api/src/reports/cash-flow-service.ts` أن Reporting هو كاتب تصنيف Cash
Flow الحالي.

## القرار

### 1. المالك والحد

يملك **Core Accounting** سجل `CompanyAccountingDefaultMapping` وقاموس مفاتيحه وقواعد
أهلية الحساب وحل الحسابات للمستهلكين. السبب أن المرجع النهائي هو `Account` وأن صحة
الحساب للتسجيل في Ledger قاعدة محاسبية، لا حقيقة تخص Sales أو Inventory.

لا يملك المركز العميل أو المورد أو الصنف أو معدل الضريبة أو أداة الخزينة أو بند
الفاتورة. لا يكتب أي مستهلك في جدول التعيينات أو `Account` مباشرة؛ يستدعي منفذًا
صغيرًا يقدمه Core Accounting.

### 2. قاموس المفاتيح الأولي المغلق

تكون المفاتيح Enum في Prisma وTypeScript وOpenAPI، وليست نصوصًا حرة:

| المفتاح | الفئة المؤهلة | الاستعمال الأول |
|---|---|---|
| `CUSTOMER_RECEIVABLE_DEFAULT` | `ASSET`، حساب ترحيل نشط، Control | ملء حساب عميل جديد عند عدم إرسال override |
| `SUPPLIER_PAYABLE_DEFAULT` | `LIABILITY`، حساب ترحيل نشط، Control | ملء حساب مورد جديد عند عدم إرسال override |
| `SALES_REVENUE_DEFAULT` | `REVENUE`، حساب ترحيل نشط | ملء الإيراد العام الجديد |
| `SERVICE_REVENUE_DEFAULT` | `REVENUE`، حساب ترحيل نشط | ملء خدمة/فوترة مهنية جديدة دون تغيير عقد قائم |
| `PURCHASE_EXPENSE_DEFAULT` | `EXPENSE`، حساب ترحيل نشط | ملء بند مصروف مشتريات جديد؛ لا يستبدل اختيار أصل صريحًا |
| `INVENTORY_ASSET` | `ASSET`، حساب ترحيل نشط، Control | أصل المخزون في الحركات والفواتير المستقبلية |
| `INVENTORY_COGS` | `EXPENSE`، حساب ترحيل نشط | تكلفة البضاعة المباعة |
| `INVENTORY_GAIN` | `REVENUE`، حساب ترحيل نشط | زيادة/تسوية مخزون دائنة |
| `INVENTORY_LOSS` | `EXPENSE`، حساب ترحيل نشط | نقص/هالك/تسوية مخزون مدينة |
| `INVENTORY_OPENING_EQUITY` | `EQUITY`، حساب ترحيل نشط | الطرف المقابل لرصيد افتتاحي للمخزون |
| `REALIZED_FX_GAIN` | `REVENUE`، حساب ترحيل نشط | ربح فرق عملة محقق |
| `REALIZED_FX_LOSS` | `EXPENSE`، حساب ترحيل نشط | خسارة فرق عملة محققة |
| `RETAINED_EARNINGS` | `EQUITY`، حساب ترحيل نشط | قيد الإقفال السنوي |

الأهلية المشتركة لكل المفاتيح: الحساب من الشركة نفسها، نشط، `allowsPosting=true`،
ولا يملك أطفالًا. لا يكفي تطابق الفئة وحده. يفحص قاموس واحد هذه القاعدة عند الكتابة
وعند الحل وعند محاولة تغيير الحساب المرجعي.

لا تضاف مفاتيح Payroll أو Fixed Assets أو Employee Expenses قبل وجود مسار مالي
مقبول يحدد invariant والمستهلك. وجود حساب باسم مناسب في القالب لا يصنع عقد تشغيل.

### 3. معنى default وعدم إعادة كتابة التاريخ

المركز يحدد افتراضًا للمستقبل، وليس علاقة ديناميكية بكل كيان:

- إنشاء عميل أو مورد بلا `accountId` صريح يحل الافتراض ثم **يحفظ** الحساب على الطرف.
- إذا سمح العقد بـoverride صريح، يتحقق Sales/Purchases من أهليته ويحفظه؛ لا يغير
  override تعيين الشركة.
- إنشاء ملف بيع صنف أو خدمة جديدة يمكن أن يعرض/يستخدم الافتراض، ثم يحفظ الحساب على
  الملف. تعديل التعيين لاحقًا لا يغير الملفات الموجودة.
- تحفظ بنود الفواتير والحركات والقيود الحساب الذي استخدم فعليًا. لا يعاد تفسير
  مستند POSTED ولا لقطة تاريخية.
- حسابات Inventory النظامية وFX والإقفال تحل في معاملة الأمر للحركة الجديدة. العكس
  يستخدم الأثر الأصلي ولا يعيد حل التعيين الحالي.

لا توجد cascade أو bulk rewrite عند تغيير mapping. أي إعادة تصنيف لكيانات قائمة
تحتاج أمرًا منفصلًا، preview، نطاقًا صريحًا، صلاحية، version، تدقيقًا وخطة أثر؛ وهي
خارج الشرائح الأولى.

### 4. النموذج المستهدف

ينشأ جدول مملوك لـCore Accounting بالحد الأدنى التالي:

```text
CompanyAccountingDefaultMapping
  companyId       BIGINT UNSIGNED
  key             AccountingDefaultMappingKey
  accountId       BIGINT UNSIGNED
  version         INT UNSIGNED
  source          TEMPLATE_SEED | LEGACY_BACKFILL | MANUAL
  createdById     BIGINT UNSIGNED NULL
  updatedById     BIGINT UNSIGNED NULL
  createdAt       DATETIME
  updatedAt       DATETIME
  PRIMARY KEY (companyId, key)
  FK (accountId, companyId) -> Account(id, companyId) RESTRICT
```

يجوز أن تكون هوية الفاعل `NULL` فقط لصف أنشأه Migration أو تجهيز نظامي موثق؛ كل
تغيير تفاعلي يحمل المستخدم ويكتب Audit. لا يستخدم المفتاح كرمز يختاره المستخدم،
ولا يحتاج `MasterDataCodeSequence`.

`source` أصل إنشاء الصف لا أولوية حل. بعد التعديل اليدوي يصبح `MANUAL`. لا يغير
تطبيق القالب أو إعادة تشغيل Seed صفًا موجودًا، وبخاصة الصف اليدوي.

ويضاف إلى Aggregate `Account` الحقل `version INT UNSIGNED NOT NULL DEFAULT 0`.
تحمل كل أوامر تحديث الحساب وتعطيله وحذفه `expectedVersion`، وتقفل صف الحساب ثم تنفذ
CAS على `(id,companyId,version)`؛ يزيد التحديث والتعطيل النسخة مرة واحدة. هذا ليس
جزءًا من جدول التعيينات، بل إغلاق لفجوة موجودة لأن `Account` Aggregate قابل للتغيير
ويحكم أهلية الترحيل. يجب أن يحدث OpenAPI وWeb وكل المستهلكين في إصدار منسق؛ لا يبقى
مسار كتابة legacy يتجاوز `expectedVersion` بعد التفعيل.
إذا غيّر reparent مستويات descendants يقفلها حسب id ويزيد نسخة كل صف تغير، وإذا
ربط تطبيق القالب tags بحساب قائم يمر بالعقد نفسه؛ لا توجد كتابة خلفية تتجاوز النسخة.

### 5. التوافق مع القوالب و`sourceTemplateKey`

تحتفظ القوالب الثلاثة الجديدة في مسار Company Profile بالأكواد:

- `PROFESSIONAL_SERVICES`.
- `RETAIL_INVENTORY`.
- `MANUFACTURING`.

لكن الحسابات الأساسية المشتركة تبقى موسومة حاليًا بـ
`sourceTemplateCode=SMALL_BUSINESS_GENERAL`، بينما تحمل الإضافات فقط كود القالب
المختار. لذلك يمنع افتراض أن `sourceTemplateCode` لكل حساب يساوي قالب الشركة.

ترتيب seed/backfill الحتمي هو:

1. صف mapping موجود وصالح؛ لا يلمس.
2. مرشح overlay دقيق للقالب المختار، إن كان للمفتاح مرشح خاص.
3. مرشح الأساس الدقيق `(SMALL_BUSINESS_GENERAL, sourceTemplateKey)`.
4. أثناء backfill فقط: حساب صالح وحيد يحمل `sourceTemplateKey` نفسه عبر أي كود؛
   التعدد Conflict ولا يختار أول صف.
5. للحساب المحتجز فقط، يدعم تقرير الترحيل اكتشاف `3300` كدين legacy إذا لم يوجد
   مفتاح قالب وكان المرشح وحيدًا ومؤهلًا. يسجل provenance ولا يبقى بحث الرقم في
   Runtime.
6. إذا لم يوجد مرشح وحيد صالح يترك المفتاح `UNMAPPED` للمراجعة؛ لا تخمين بالاسم.

خريطة المرشحين الأولية:

| المفتاح | `sourceTemplateKey` الأساسي | overlay المفضل |
|---|---|---|
| `CUSTOMER_RECEIVABLE_DEFAULT` | `receivables` | لا يوجد |
| `SUPPLIER_PAYABLE_DEFAULT` | `payables` | لا يوجد |
| `SALES_REVENUE_DEFAULT` | `sales-revenue` | لا يوجد؛ لا تخلط بيعًا عامًا بخدمة مهنية |
| `SERVICE_REVENUE_DEFAULT` | `service-revenue` | `PROFESSIONAL_SERVICES:professional-services-revenue` |
| `PURCHASE_EXPENSE_DEFAULT` | `purchases` | لا يوجد |
| `INVENTORY_ASSET` | `inventory` | لا يختار raw/WIP/finished تخمينيًا |
| `INVENTORY_COGS` | `purchases` | لا يوجد في الشريحة الأولى |
| `INVENTORY_GAIN` | `misc-income` | لا يوجد |
| `INVENTORY_LOSS` | `misc-expense` | `RETAIL_INVENTORY:inventory-shrinkage` للشركة المختارة حديثًا |
| `INVENTORY_OPENING_EQUITY` | `retained-earnings` | لا يوجد |
| `REALIZED_FX_GAIN` | `realized-fx-gain` | لا يوجد |
| `REALIZED_FX_LOSS` | `realized-fx-loss` | لا يوجد |
| `RETAINED_EARNINGS` | `retained-earnings` | لا يوجد |

يسمح لعدة مفاتيح بأن تشير إلى الحساب نفسه. لا يعني وجود حسابات تصنيع تفصيلية أن
النظام الحالي يعرف تصنيف كل صنف إلى خام/WIP/تام؛ اعتماد ذلك يحتاج نموذجًا وقرارًا
من Inventory، لا تخمينًا في المركز.

تنسيق التنفيذ مع Company Profile مؤقت لأن Schema وOpenAPI وملف القالب ملفات مشتركة.
بعد تطبيق القالب يمرر Onboarding قيمة `chartTemplateCode` إلى Accounting Setup Port
كي ينشئ Core Accounting التعيينات الناقصة في المعاملة نفسها. لا يستورد Core
Accounting نموذج `CompanyProfile` ولا يقرأ readiness/امتثال المنشأة وقت التشغيل.
غياب `CompanyProfile` في شركة قديمة لا يمنع استخدام التعيينات.

### 6. الحل وPorts

يكشف Core Accounting عقود Application صريحة، لا Prisma models:

```text
AccountingDefaultMappingCommandPort.resolveForCommand(tx, companyId, keys)
AccountingDefaultMappingSetupPort.seedMissing(tx, companyId, templateCode, actor)
AccountingDefaultMappingReadPort.inspectConfiguration(companyId)
LegacyMappingDiagnosticPort.compare(companyId, keys) // rollout only
```

تعيد قراءة الأمر الحاكمة مرجعًا محدودًا:
`key/accountId/accountClass/mappingVersion/source`. لا يسمح للمستهلك بطلب مفتاح نصي
خارج Enum، ولا تعيد DTO الحساب أو Prisma record كاملًا.

اتجاهات الاعتماد:

- Sales وPurchases وInventory وProfessional Billing تستهلك Command Port المقفل.
- `RealizedFxAccountService` وFinancial Close يصبحان Adapter/مستهلكين داخل Core
  Accounting نفسه، من دون بحث قالب أو رقم حساب.
- Registration/Onboarding يستهلك Setup Port بصفته Process Manager.
- Reporting يقرأ readiness عبر Query API أو Read Port فقط.
- دورة حياة Account في Core Accounting تستهلك
  `ReportingAccountUsageQueryPort` لفحص `CashFlowAccountMapping`؛ لا يقرأ Core جدول
  Reporting مباشرة.

لا يكتب أي Port في Customer/Supplier/Inventory/Tax/Treasury/Reporting. يقرر كل مالك
متى ينسخ default إلى كيانه داخل معاملته.

`resolveForCommand` ليس Query عاديًا: يثبت الحساب والنسخة والأهلية تحت الأقفال قبل
أن يحفظ الأمر حقيقة جديدة أو يبني Posting Plan. يستخدمه إنشاء Customer وSupplier
و`SalesItemSellingProfile` عند غياب override، كما تستخدمه Inventory وFX والإقفال.
يقرأ `(accountId,mappingVersion)` تمهيديًا، ثم يقفل Accounts تصاعديًا قبل mappings
معجمية، ويعيد القراءة. إذا تغير المرجع أو النسخة أو الأهلية يعيد
`ACCOUNTING_DEFAULT_MAPPING_CHANGED` ولا يحفظ الكيان على قرار قديم. أما override
الصريح فيقفل Account نفسه ويتحقق منه ولا يقرأ mapping.

### 7. سياسة الحل والمقارنة التشخيصية

الأولوية وقت التشغيل:

1. الحساب الصريح الخاص بالأمر أو الكيان، إذا كان العقد يسمح به، ثم التحقق والحفظ.
2. صف mapping مادي صالح يحمل `accountId` و`mappingVersion`.
3. خطأ `ACCOUNTING_DEFAULT_MAPPING_REQUIRED` بحالة readiness ورابط الإعدادات؛ لا
   رجوع إلى قالب أو رقم أو اسم أو حساب من فئة مماثلة.

إذا وجد صف mapping لكنه أصبح غير صالح، يفشل المسار مغلقًا؛ لا يتجاوزه إلى القالب.
هذا يكشف خطأ الإدارة بدل ترحيل عملية على حساب لم يختره المستخدم.

لا يعيد `resolveForCommand` نتيجة بلا صف ونسخة، في أي mode.
تبقى قراءة القالب القديم في `LegacyMappingDiagnosticPort` منفصلة عن resolver، وتعمل
فقط في backfill preview و`DIAGNOSTIC_SHADOW`: تقارن المرشح القديم بصف materialized
وتسجل حالة منقحة، ولا تغذي readiness ولا Command ولا Consumer ولا close pack.

لا تنتقل شركة/دفعة rollout إلى `READ_ONLY_AUTHORITATIVE` أو إلى أي مستهلك مركزي حتى
تجتاز completeness gate: صف صالح مادي و`mappingVersion` لكل المفاتيح الثلاثة عشر،
صفر missing/invalid/ambiguous، ونجاح فحص العزل والأهلية. بعدها فقط يشغل dual-read
للتشخيص مع بقاء التطبيق القديم هو السلطة، ثم ينقل المستهلك إلى resolver الصفوف
وحدها. لا يوجد mode يجمع «صف إن وجد وإلا قالب».

يزال Legacy diagnostic lookup بعد اكتمال المقارنة والتحويل، ولا تعتمد إزالته على
تاريخ تقويمي وحده.

### 8. Readiness حسب القدرة

قبل اجتياز البوابة يعيد Read Port لكل مفتاح `CONFIGURED/UNMAPPED/INVALID` ويعرض
`configurationCompleteness=INCOMPLETE`؛ هذه **preview تشخيصية** وليست readiness
حاكمة. تصبح readiness `READ_ONLY_AUTHORITATIVE` فقط عندما تكون المفاتيح الثلاثة عشر
كلها `CONFIGURED` بصف ونسخة صالحين. بعد البوابة يجمع أثر أي خلل لاحق حسب القدرة:

| القدرة | المفاتيح الحاكمة | أثر الغياب |
|---|---|---|
| إنشاء عميل بلا override | `CUSTOMER_RECEIVABLE_DEFAULT` | يمنع default فقط؛ يبقى override الصريح ممكنًا إذا سمح العقد |
| إنشاء مورد بلا override | `SUPPLIER_PAYABLE_DEFAULT` | السلوك نفسه |
| ملف بيع/خدمة بلا override | `SALES_REVENUE_DEFAULT` أو `SERVICE_REVENUE_DEFAULT` | يطلب اختيارًا صريحًا أو الإعداد |
| بند مشتريات غير مخزني بلا override | `PURCHASE_EXPENSE_DEFAULT` | يطلب اختيارًا صريحًا أو الإعداد |
| ترحيل مخزون | `INVENTORY_ASSET` و`INVENTORY_COGS` وما يلزم لنوع الحركة | يمنع الأمر المالي قبل أي أثر |
| تسوية متعددة العملة ذات فرق محقق | `REALIZED_FX_GAIN/LOSS` | يمنع التسوية ذات الفرق فقط |
| إقفال آخر فترة في السنة فقط | `RETAINED_EARNINGS` | يمنع بناء/اعتماد الإقفال السنوي إذا غاب أو بطل؛ لا تعتمد عليه الفترات غير السنوية |

لا تعتبر الحسابات القديمة على العملاء والموردين غير صالحة لمجرد اختلافها عن default.
Readiness المركز لا يعيد التحقق الجماعي من كل تاريخ المستندات.

تبقى بوابة 13/13 شرط rollout لكل شركة قبل `READ_ONLY_AUTHORITATIVE` أو نقل أي
consumer، ومن ضمن الصفوف الثلاثة عشر صف `RETAINED_EARNINGS`. لكنها ليست اعتمادًا
تشغيليًا لكل إقفال بعد التحويل: يحكم
[عقد الإقفال المالي](FINANCIAL_CLOSE_WORKFLOW_AR.md) كون الفترة آخر فترة في السنة،
ويضيف هذا القرار عقد اختيار الحساب ولا يغير دورة الإقفال نفسها.

تحفظ checklist/close pack لقطة discriminated تدخل في الـcanonical hash وفي approval
subject snapshot. الشكلان الوحيدان هما:

```json
{"kind":"ANNUAL","retainedEarnings":{"key":"RETAINED_EARNINGS","accountId":"42","mappingVersion":3}}
```

```json
{"kind":"NON_ANNUAL"}
```

العقد مغلق (`additionalProperties:false`): فرع `ANNUAL` يوجب
`retainedEarnings.key/accountId/mappingVersion` ولا يقبل `null`، وفرع
`NON_ANNUAL` يمنع حقل `retainedEarnings` وأي مرجع بديل له. عند approve وعند close
النهائي للإقفال السنوي فقط، وبعد أقفال `FiscalPeriod/FinancialCloseRun` الحاكمة،
يقفل الأمر Account الملتقط ثم mapping ويعيد حل المفتاح والتحقق من
`accountId/mappingVersion` والأهلية. أي اختلاف يعيد `CHECKLIST_CHANGED` ويحتاج تحديث
الحزمة وموافقة جديدة؛ لا يستخدم mapping الأحدث أو أي lookup قديم بصمت. يتلقى منشئ
مستند الإقفال السنوي `accountId` الملتقط الذي تم التحقق منه، ولا يبحث عن `3300` ولا
ينفذ resolve جديدًا بعد المقارنة.

لا يستدعي فرع `NON_ANNUAL` resolver لهذا المفتاح ولا يقفل صفه ولا يتحقق منه. لذلك
لا يحجب غياب/بطلان/تغيير `RETAINED_EARNINGS` بناء أو اعتماد أو إغلاق الفترة الشهرية،
ولا يبطل hash أو موافقة قائمة لها. شرط 13/13 المذكور أعلاه يبقى بوابة rollout عامة
فقط، لا precondition لكل أمر إقفال غير سنوي.

### 9. دورة حياة الحساب المرجعي

لا يوجد DELETE/DEACTIVATE للتعيين. يمكن استبدال `accountId` فقط مع CAS وسبب اختياري
منقح. لكن استبدال mapping وحده لا يجعل الحساب القديم قابلًا للتعطيل أو الحذف.

يركب Core Accounting خدمة `AccountUsageGuard` من نتائج Ports صغيرة ينفذها مالكو
الحقائق. تتلقى كلها `tx/companyId/accountId` وتعيد فئات استعمال وأعدادًا محدودة، لا
Prisma records:

- Core Accounting يفحص الأبناء و`CompanyAccountingDefaultMapping` و`JournalLine`
  وأي حقيقة دفتر يملكها.
- `SalesAccountUsageQueryPort` يفحص Customer و`SalesItemSellingProfile` ولقطات
  `SalesInvoiceLine` الحالية والتاريخية.
- `PurchasesAccountUsageQueryPort` يفحص Supplier ولقطات `PurchaseInvoiceLine`.
- `TaxAccountUsageQueryPort` يفحص حسابي `TaxRate`.
- `TreasuryAccountUsageQueryPort` يفحص `CashBankAccount` وReceipt/Payment counter
  snapshots.
- `InventoryAccountUsageQueryPort` يفحص `InventoryMovement.offsetAccountId` وتاريخه.
- `ReportingAccountUsageQueryPort` يفحص `CashFlowAccountMapping` الذي يملكه Reporting.

كل Port إلزامي في Composition Root. غيابه أو رميه خطأ يفشل Account lifecycle مغلقًا
ويرجع المعاملة؛ لا يفسر الفشل كعدم استعمال، ولا يلتف Core عليه بقراءة جدول المالك.

يستدعي أمر Account الحارس داخل معاملته وبعد قفل Account وقبل:

- التعطيل أو الحذف.
- تغيير `accountTypeId` إلى فئة غير مؤهلة.
- جعل `allowsPosting=false`.
- إزالة `isControlAccount` عن حساب مربوط بمفتاح يتطلب Control.
- أي تغيير يجعله غير صالح للمفتاح.

التعطيل والحذف ممنوعان عند **أي** استعمال جار أو تاريخي، لا عند mapping وحده، لأن
العكس يجب أن يستطيع استعمال الحساب الأصلي. يعيد الرفض `ACCOUNT_IN_USE` بفئات آمنة
وأعداد محدودة، ويضيف مفاتيح mapping إن وجدت، من دون معرفات أطراف أو مستندات. يعاد
إسناد المراجع الجارية القابلة للتعديل فقط عبر أوامر سياقاتها المالكة؛ أما اللقطات
والقيود immutable فتبقي الحساب نشطًا ولا يوجد cascade أو تعطيل تلقائي. يمكن تصميم
حالة أرشفة/إخفاء مستقلة مستقبلًا، لكنها لا تعيد تعريف `isActive`.

لبيانات legacy التي تحتوي حسابًا معطلًا مستخدمًا تاريخيًا، يسمح Posting Engine
بمسار ضيق للعكس فقط: يقبل الحساب المعطل إذا طابق تمامًا حساب المصدر/القيد الأصلي
immutable وكانت العملية reversal موثقة. لا يسمح به لعملية جديدة أو override أو
mapping. يسجل فحص Migration هذه الحالات ولا يعيد تنشيطها بصمت. الحذف يبقى ممنوعًا
دائمًا متى وجد أي مرجع أو تاريخ.

### 10. التزامن والمعاملة

تغيير تعيين تفاعلي أمر idempotent ويحمل `expectedVersion`. يكون ترتيب القفل الموحد:

```text
Idempotency record
-> Account rows المطلوبة بترتيب id تصاعديًا
-> CompanyAccountingDefaultMapping rows بترتيب key
-> conditional update/insert
-> Audit
-> Outbox فقط عند وجود مستهلك مقبول
```

تستخدم أوامر تعطيل/حذف/تحوير Account الترتيب نفسه: تقفل الحساب أولًا ثم صفوف
التعيين التي تشير إليه، ثم تستدعي Usage Ports بترتيب ثابت، قبل CAS على
`Account.expectedVersion`. عند إنشاء mapping مفقود يقفل الحساب الهدف قبل الإدراج،
فيتسلسل مع التعطيل. عند استبدال mapping تقرأ النسخة، ثم تقفل الحسابين القديم والجديد
تصاعديًا، ثم صف المفتاح، وتعاد قراءة النسخة والأهلية قبل التغيير.

تستخدم أوامر إنشاء Customer/Supplier/Selling Profile بروتوكول
`resolveForCommand`: بعد أقفال Aggregate المصدر إن وجدت، تقرأ mapping تمهيديًا،
وتقفل Account ثم mapping، وتعيد فحص الأهلية والنسخة، ثم تحفظ المرجع على الكيان.
وبذلك ينتج سباق create-vs-replace أو create-vs-deactivate إما أمرًا كاملًا على نسخة
صالحة أو Conflict بلا إنشاء جزئي. يطبق الإقفال السنوي الترتيب نفسه على اللقطة المثبتة
بعد أقفال الفترة/التشغيل وقبل Ledger.

إذا تغير الصف بين القراءة والقفل يعاد `VERSION_CONFLICT` ولا يعاد خطأ الأعمال
تلقائيًا. يعاد فقط خطأ قاعدة transient عبر `TransactionExecutor` ضمن deadline واحد.
لا Network I/O ولا sleep داخل المعاملة.

يكتب تغيير mapping وAudit وسجل Idempotency في المعاملة نفسها. يعيد replay بالمفتاح
والجسم نفسيهما النتيجة نفسها بلا Audit ثانٍ، والجسم المختلف
`IDEMPOTENCY_MISMATCH`.

### 11. الأحداث والـOutbox

لا تنشئ الشريحة الأولى حدثًا؛ كل المستهلكين يحتاجون الحساب قبل commit ويقرؤونه عبر
Port متزامن، ولا يوجد cache أو مستهلك لاحق مقبول. `AuditLog` ليس Outbox.

إذا ظهر مستهلك حقيقي لاحقًا، يعتمد العقد `AccountingDefaultMappingChanged` بصيغة
past tense و`schemaVersion`، ويحمل `eventId/companyId/key/version/occurredAt` فقط دون
اسم حساب أو Prisma record. يكتب Outbox في معاملة mapping نفسها، ويكون المستهلك
idempotent. لا يضاف الحدث لمجرد احتمال إرسال تنبيه.

### 12. HTTP وRBAC وواجهة الإعدادات

العقد المستهدف:

- `GET /api/v1/accounting/default-mappings` بصلاحية
  `accounting_default_mappings.view`.
- `PUT /api/v1/accounting/default-mappings/{mappingKey}` بصلاحية
  `accounting_default_mappings.manage` وCSRF و`Idempotency-Key`.

يحمل PUT `accountId` و`expectedVersion` و`reason` اختياريًا. تكون النسخة `null`
للإنشاء فقط ورقمًا للاستبدال. إذا حضر السبب يطبقه الحارس المولد مع `x-trim` وحدود
10..500 محرف؛ الفراغ بعد trim غير صالح. تدخل القيمة المنقحة أو `null` عند غيابها في
بصمة Idempotency وتكتب في Audit فقط؛ لا يعيدها DTO القائمة. كل JSON تحت `/api/v1` يحمل
`Cache-Control: no-store`. تبقى BIGINT نصًا، ويولد حارس الجسم من OpenAPI.

تندرج الصلاحيتان تحت موديول `CORE_ACCOUNTING`. لا يفترض العقد implication غير
موجود: GET يحتاج `accounting_default_mappings.view`، وPUT يحتاج
`accounting_default_mappings.manage`، ومنتقي الحساب في الواجهة يحتاج `accounts.view`
أيضًا. تضيف Migration/seed تعريفات الصلاحيات وتمنح Role مدير النظام كل صف مطلوب
صراحة؛ الأدوار المخصصة لا تتوسع تلقائيًا. لا تمنح `settings.manage` أو
`accounts.update` أيًا منها.

تضاف البادئة `accounting_default_mappings.` إلى خريطة الاستحقاق في API
`company-capability-service` وإلى نظيرتها في Web `module-entitlements` على
`CORE_ACCOUNTING`، مع fixtures واختبارات parity في الجانبين. لا يكفي وجود permission
إذا لم تكن قدرة الشركة مستحقة.

توجد الصفحة تحت «الإعدادات > الحسابات الافتراضية»، لا داخل العملاء أو الموردين أو
شاشة البيع اليومية. يعرض كل صف الغرض والحساب والحالة والوحدات المستهلكة وأثر
التغيير «على العمليات الجديدة فقط». لا يعرض زر حذف.

الرابط المحلي المعتمد:

```text
#settings?section=accounting-default-mappings&focus=RETAINED_EARNINGS
```

يوسع parser قائمته البيضاء بـ`section` و`focus` من Enum فقط؛ لا يقبل URL أو
`companyId` أو Account ID. يفحص التنقل الاستحقاق والصلاحية قبل تركيب الصفحة، ولا
يكشف الرابط وجود حساب في شركة أخرى. مستخدم بلا صلاحية يعود لمسار مسموح ولا يرسل
طلب mapping.

تصبح سياسة Settings واعية بالأقسام بدل `allOf` موحد للصفحة: ظهور مدخل الإعدادات
يستخدم `anyOf` لصلاحيات الأقسام الفعلية، ثم يحرس كل قسم وطلب بصلاحيته. يستطيع صاحب
`mapping.view` وحدها فتح الرابط المباشر ورؤية هذا القسم، لكنه لا يركب ولا يطلب
Company/Currencies/Compliance. يكون القسم الافتراضي أول قسم مصرح، لا Company
بالضرورة. لا يظهر زر الاستبدال إلا مع `manage`، ولا يظهر account picker إلا مع
`accounts.view`؛ وفقد صلاحية الرابط يعيد لأول قسم مسموح أو Home بلا request محظور.

### 13. النشر والرجوع

ينفذ الانتقال توسعيًا:

1. إضافة الجدول والقاموس والصلاحيات و`Account.version`، وتشغيل backfill/إكمال يدوي
   حتى ينجح شرط 13/13 لكل شركة في الدفعة. GET قبل ذلك preview لا readiness حاكمة.
2. تفعيل `READ_ONLY_AUTHORITATIVE` للـreadiness بعد البوابة، ثم وضع
   `DIAGNOSTIC_SHADOW`: يقارن الصف بالبحث القديم من دون أن يعيد المرشح لأي أمر.
3. نقل المستهلكين واحدًا واحدًا إلى `resolveForCommand` الذي يقبل صفًا ونسخة فقط؛
   الشركة غير المجتازة تبقى كاملة على التطبيق القديم ولا تدخل مسارًا مختلطًا.
4. بعد نجاح المقارنة والتحويل، إزالة lookup
   `SMALL_BUSINESS_GENERAL/sourceTemplateKey/3300` من Runtime، وإبقاء دلالة القالب في
   Migration/template فقط.

للرجوع أرضية monotonic لكل دفعة، تحفظها أداة الإصدار في سجل rollout قابل للتدقيق:

| المرحلة | شرطها | أقدم Binary مسموح |
|---|---|---|
| `PRE_PUT` | لم يفتح PUT قط، ولا يوجد صف `source=MANUAL`، ولم تسجل المقارنة `DIFFERENT` | يجوز الرجوع الكامل إلى منطق المستهلك القديم row-unaware، مع بقاء الصفوف غير حاكمة واستمرار سلامة Account |
| `MAPPING_AWARE_REQUIRED` | فتح PUT مرة واحدة **أو** وجد `MANUAL` **أو** سجل `DIFFERENT` | لا يجوز إلا last-known-good mapping-aware يقرأ الصفوف المادية ونسخها |

فتح PUT يرفع الأرضية قبل إتاحة أول طلب ولا يمكن خفضها بإغلاق feature flag أو حذف
metric. كذلك يرفعها اكتشاف `MANUAL/DIFFERENT` دفاعيًا حتى إن كان سجل فتح PUT ناقصًا.
بعد الأرضية الثانية لا يجوز تشغيل Binary يتجاهل rows؛ لأن ذلك قد يحوّل اختيارًا
إداريًا صحيحًا إلى lookup قديم مختلف بصمت.

السماح في `PRE_PUT` يخص منطق تعيين المستهلك فقط؛ بعد ADM-1 يجب أن يكون الأثر القديم
نفسه متوافقًا مع schema ويحافظ على `Account.version` وUsage Guard، ولا يعيد دورة
الحساب إلى writer غير محمي.

قبل فتح PUT تثبت بوابة compatibility أثر last-known-good غير قابل للالتباس: release
id وsource SHA وartifact digest، نطاق schema/migration المقروء، إصدار Registry وعدد
المفاتيح 13، دعم `Account.version/expectedVersion` وUsage Guard، وفهم مصادر الصفوف
ومنها `MANUAL`. يثبت drill على MariaDB وMySQL أن الأثر يستطيع قراءة الصفوف الحالية
و`mappingVersion`، وأن `resolveForCommand` فيه يعتمد الصف فقط، وأن عقد الإقفال
discriminated متوافق. ترفض أداة النشر artifact مفقودًا أو checksum/schema/Registry
غير مطابق، ولا تعد الوسمة المتحركة مثل `latest` دليلًا.

في `MAPPING_AWARE_REQUIRED` يعاد المستهلك كاملًا إلى ذلك الأثر المثبت، لا إلى lookup
قديم ولا إلى مزج «الصف إن وجد وإلا القديم». تبقى rows وversions وAudit من دون حذف أو
إعادة كتابة، وتجمد mapping mutations أثناء التبديل. إذا تعذر جلب الأثر أو فشل فحص
توافقه، يبقى الإصدار الآمن الجاري إن أمكن وتفشل الأوامر المتأثرة مغلقًا بخطأ
readiness/configuration؛ تبقى GET/التشخيص الإداري متاحة، ولا يسمح fallback صامت.
يسجل تقرير الفرق، ثم تعاد completeness وdiagnostic gates قبل محاولة forward جديدة.

لا يسقط `rollback.sql` جدول mapping في هذا المسار؛ الرجوع تطبيقي ويحفظ الصفوف حتى
يقرأها الأثر mapping-aware أو يستخدمها forward retry. لا يحذف Audit ولا يعيد كتابة
source template tags أو حقائق الأطراف.
يبقى عمود `Account.version` بعد cutover لأن إسقاطه يعيد فتح lost updates؛ لا يرجع
إصدارًا لا يرسل `expectedVersion` إلا في rollback مخطط يوقف كتابات Account ويستبدل
الحماية بقفل متشائم مكافئ خلال كامل النافذة.

## البدائل المرفوضة

### إبقاء البحث من القالب في كل خدمة

مرفوض لأنه يكرر قواعد الأهلية، ويربط Runtime بالقالب الأولي، ولا يوفر إدارة واضحة
أو CAS أو readiness موحدًا.

### نقل كل `accountId` إلى جدول مركزي

مرفوض لأن حساب الطرف والصنف والضريبة والبنك وبند المستند حقائق مملوكة لسياقاتها،
ولأن التغيير الرجعي سيكسر اللقطات والتدقيق.

### تخزين المفاتيح كنص قابل للتوسع بلا Migration

مرفوض لأن الخطأ الإملائي يصبح إعدادًا ماليًا صالحًا ظاهريًا. التوسع المقصود يحتاج
تحديث Enum والقاموس وOpenAPI والاختبارات في تغيير واحد.

### الاعتماد على رقم الحساب

مرفوض لأن الرمز دلالي قابل لاختلاف دليل المنشأة. يبقى `3300` أداة backfill legacy
ضيقة، ولا يعبر عقد Runtime.

### Eventual propagation عبر حدث

مرفوض لحل الحساب الحاكم؛ يحتاج المستهلك الحساب الصحيح قبل الترحيل في المعاملة.
يجوز الحدث فقط لأثر لاحق غير حاكم.

### موديول ERP أو rules engine خارجي

لم يعتمد. الحالة Aggregate إعداد صغير شديد الارتباط بـAccount eligibility وRBAC
ومعاملات Ledger. إدخال موديول عام سيكرر دليل الحسابات أو يكشف مخططًا خارجيًا بين
السياقات، ويزيد مخاطر الرخصة والترقية دون قيمة مثبتة. يعاد تقييم Adapter خارجي فقط
إذا ظهر تكامل محاسبي مستقل بعقد واسترداد واضحين.

## النتائج

### إيجابية

- مصدر واحد واضح للحسابات التشغيلية الافتراضية.
- إزالة الاعتماد الدائم على قالب أو رقم حساب في الأوامر المالية.
- بقاء حقائق الأطراف والأصناف والمستندات مستقرة تاريخيًا.
- readiness وأخطاء علاجية موحدة، مع عزل وCAS وتدقيق.
- إضافة قالب جديد لا تتطلب تعديل كل مستهلك.

### تكاليف ومخاطر

- Migration وbackfill محروسان، وفترة dual-read/shadow تشخيصية لا حاكمة.
- ضرورة تسلسل تغييرات Schema/OpenAPI مع Company Profile مؤقتًا.
- ضرورة تحديث Account lifecycle كي لا يصبح mapping صالح ظاهريًا إلى حساب معطل.
- تتطلب كل دفعة completeness وdiagnostic gate، ورجوعًا كامل المسار بلا مزج مصدرين.

## أثر الباركود وقنوات الهاتف

لا يغير القرار هوية الصنف أو الباركود أو parser أو lookup أو الطباعة. عند ملء
`SALES_REVENUE_DEFAULT` لملف بيع صنف جديد يجب أن يبقى resolve الباركود المملوك
لـInventory كما هو، ثم يحفظ Sales الحساب على الملف؛ لا يحمل الباركود مفتاح mapping
ولا يتجاوز RBAC أو تأكيد المستخدم. تختبر رحلة POS/الهاتف مع ملف موجود وآخر جديد كي
لا يصبح default بديلًا عن تحقق الصنف.

## حالة التطبيق

نُفذت محليًا شريحة ADM-1A: أضيف `Account.version`، وأصبحت أوامر تعديل الحساب
وتعطيله وحذفه تستخدم `expectedVersion` وCAS مع عزل الشركة. يزيد reparent نسخة الجذر
وكل تابع تغير مستواه مرة واحدة، ويربط تطبيق القالب الحساب الموجود بـCAS وزيادة واحدة
من دون زيادة عند الإعادة idempotent. يحافظ rollback على العمود حسب قرار السلامة
الرتيبة.

بدأت ADM-1B1 بعقد Usage مملوك لـCore Accounting ونتيجة محدودة
`category/count/hasImmutableHistory`، ومنسق ثابت الترتيب يفشل مغلقًا عند نقص مالك أو
فشل محوله. نُفذ محول Reporting لـ`CashFlowAccountMapping` داخل
`TransactionClient`، كما أصبح كاتب Cash Flow mapping يقفل Account أولًا ويتحقق من
نفس الشركة والنشاط وقابلية الترحيل وكونه leaf. أضافت ADM-1B2 محول Core Accounting
المملوك للحسابات لعد الأبناء وكل `JournalLine` داخل الشركة، ولا يضع
`hasImmutableHistory=true` عند ارتباط سطر بمستند نهائي `POSTED` أو `REVERSED` أو
`CANCELLED`؛ تبقى `DRAFT` وحدها قابلة للتعديل.
أضافت ADM-1B3 محول Sales المملوك للمبيعات لعد Customer وSelling Profile وكل
`SalesInvoiceLine` المرتبط بالحساب داخل الشركة. يفصل عدد أسطر الفواتير الكلي عن
التاريخ غير القابل للتغيير: تبقى `DRAFT` استعمالًا قابلًا للتعديل، بينما تجعل
`POSTED/REVERSED/CANCELLED` الفئة تاريخية غير قابلة للتغيير، ويقتصر مسار المستند
على `SALES_INVOICE/SALES_CREDIT_NOTE`.
أضافت ADM-1B4 محول Purchases المملوك للمشتريات لعد Supplier وكل
`PurchaseInvoiceLine` المرتبط بالحساب داخل الشركة. يشمل العدد الكلي أسطر `DRAFT`،
بينما يقتصر التاريخ غير القابل للتغيير على `POSTED/REVERSED/CANCELLED` لمستندي
`PURCHASE_INVOICE/PURCHASE_DEBIT_NOTE`.
أضافت ADM-1B5 محول Tax المملوك للضرائب لعد كل `TaxRate` يشير إلى الحساب عبر
`outputTaxAccountId` أو `inputTaxAccountId` داخل الشركة. تبقى
`hasImmutableHistory=false` لأن هذه تعيينات حالية، بينما يغطي تاريخ الفواتير
محولو سياقات المستندات وCore Accounting.
أضافت ADM-1B6 محول Treasury المملوك للخزينة لعد `CashBankAccount.ledgerAccountId`
وكل `Receipt/Payment.counterAccountId` داخل الشركة، مع تقييد العلاقة بنوع المستند.
يشمل العدد كل الحالات، ولا يصبح التاريخ immutable إلا مع
`POSTED/REVERSED/CANCELLED`.
أضافت ADM-1B7 محول Inventory المملوك للمخزون لعد كل
`InventoryMovement.offsetAccountId` داخل الشركة. حالات الحركة المحفوظة هي
`POSTED/REVERSED`، ولذلك يعني أي count موجب تاريخًا immutable. يسجل composition
المالكين السبعة الآن (7/7)، لكن يبقى Account lifecycle enforcement معطلًا صراحة؛
اكتمال المحولات وحده لا يسمح بحقن الحارس قبل إغلاق بروتوكولات كتاب المسودات
والأبوة المبينة أدناه.
لم يبدأ جدول default mappings أو API/permissions/consumers الخاصة بـADM-2 وما
بعدها.

تغلق ADM-1B3 كذلك سباق writer/reference في Sales عبر
`AccountReferenceLockPort`: يقفل Customer الحساب عند الإنشاء أو تغيير
`receivableAccountId`، ويقفل Selling Profile عند الإنشاء أو إعادة التفعيل أو تغيير
`revenueAccountId`. أما Sales Invoice فيزيل تكرار حسابات إيراد الأسطر ويرتبها
تصاعديًا ويقفلها داخل المعاملة نفسها قبل قراءة الحسابات أو حفظ الأسطر. تتجاوز
التحديثات التي لا تغيّر مرجعًا هذه الأقفال، وتبقى الخدمات معتمدة على العقد type-only
بينما يحقن composition محول Core الملموس.

وتغلق ADM-1B4 السباق المناظر في Purchases: يقفل Supplier الحساب عند الإنشاء، وكلما
حمل طلب التحديث `payableAccountId` حتى إن ساوى القيمة المقروءة؛ فلا تعتمد السلامة
على مقارنة قراءة قديمة بلا قفل. تقفل كتابة فاتورة المشتريات حسابات الخصم الجديدة
بعد إزالة التكرار وترتيب المعرّفات رقميًا داخل المعاملة وقبل القراءة والكتابة.
مسار preview ومسار post يتحققان بلا قفل لهذه المعرّفات كي لا يعكسا ترتيب الأقفال؛
وإذا استبدل post حساب بند مخزني بـ`inventoryAccountId` فإنه يقفل الحساب البديل
داخل المعاملة قبل `updateMany`، ويتجاوز القفل والكتابة إن كانت البنود تستخدمه أصلًا.

وتغلق ADM-1B5 سباق writer/reference في Tax: يجمع الكاتب كل accountId غير null
سيحفظه، يزيل التكرار ويرتب المعرّفات رقميًا، ثم يقفلها داخل المعاملة قبل
`taxRate.create/updateMany`. كل `accountId` مصرح به في update يقفل حتى إن ساوى
snapshot المقروء، ثم يبقى `version` CAS الحكم النهائي للتزامن؛ غياب الحقل وحده لا
ينشئ مرجعًا جديدًا ولا يطلب قفلًا.

وتغلق ADM-1B6 سباق writer/reference في الكتاب التشغيليين المملوكين للخزينة.
يحجز `TreasuryService` تسلسل الكود أولًا، ثم يقفل ledger account داخل المعاملة
وقبل إنشاء Cash/Bank account، ويقفل كل `ledgerAccountId` مصرح به في update حتى إن
ساوى snapshot؛ يبقى CAS الحكم النهائي، والحقل الغائب لا يقفل. وتقفل Receipt/Payment
كل direct `counterAccountId` جديد أو مصرح به قبل الكتابة، بينما يتحقق post بلا قفل
لأنه لا يستبدل المرجع. تزيل helpers التكرار وترتب المعرّفات رقميًا. يبقى
`demo-seed.ts` bootstrap offline خارج أوامر runtime/concurrency؛ لا يمثل writer
تشغيليًا ولا يجوز تشغيله بالتوازي مع الخدمة.

وأغلق بروتوكول Posting Engine اللاحق مجموعة حسابات القيد: بعد `beforeLedger` يقفل
كل account IDs النهائية بعد إزالة التكرار وبترتيب رقمي على `TransactionClient`
نفسها، وقبل التحقق وكتابة `JournalLine`. يطبق ذلك على `postPlan/postExisting`،
وعلى `reverse` مع أهلية تاريخية ضيقة تشترط وجود الحساب في الشركة ولا تعيد اشتراط
active/posting/leaf. يحجز reverse تسلسل المستند قبل أقفال الحساب والدفتر. يتيح
`postPlan` hook بعد القفل والتحقق وقبل الكتابة. ينسخ المحرك الخطة النهائية بعد
`beforeLedger` إلى snapshot مستقل يملكه وحده، وهو ما يقفله ويتحقق منه ويكتبه؛ لذلك
لا يستطيع hook تغيير الحسابات أو المبالغ أو أرقام الأسطر أو التاريخ/العملة عبر
closure بعد validation.

لتوحيد graph الأقفال، تقفل updates في Sales/Purchases/Receipt/Payment مستند
`AccountingDocument` أولًا، ثم تعيد قراءة status/version والـsnapshot تحت القفل،
ثم تقفل مراجع الحسابات المصرح بها وتنفذ CAS. ويعمل Sales post بوضع validate-only
قبل `PostingEngine`؛ فلا يأخذ قفل revenue محليًا قبل قفل المستند المركزي. وبعد
القفل المركزي يعيد قراءة revenue IDs المحفوظة ويتحقق من تطابق المجموعة وبقاء
active/posting/leaf وفئة REVENUE، ويفشل مغلقًا عند أي تبدل.
كما تحجز embedded Sales/Purchases creates التسلسل أولًا على المعاملة نفسها ثم
تنفذ `prepare` وقفل الحساب، مع تحقق import resolve بوضع بلا قفل مبكر؛ يحافظ rollback
على ذرية الحجز إن فشل التحقق اللاحق.
وفي POS يحجز `PosReceiptCheckoutPort.reserveCaptureInTransaction` رقم RECEIPT بعد
قفل وإعادة قراءة الفترة، وقبل Sales checkout. يعاد تمرير reservation opaque إلى
capture الذي يطابق company/period/date ويمنع الحجز الثاني؛ فلا ينتقل التدفق من
أقفال Sales Account إلى Receipt Sequence.

بذلك أزيل قفل offset الجزئي من Inventory: تبني الحركة والأسطر تمهيديًا، ثم يعيد
hook حل السياسة المتخصصة تحت الأقفال المركزية ويقارن inventory/offset IDs قبل حفظ
المرجع الدائم. ويحوّل Purchases أسطر الترحيل إلى inventory account قبل القفل، ولا
يحفظ استبدال `PurchaseInvoiceLine.debitAccountId` إلا في post-lock hook. بقي
`enforcementEnabled=false`: يحتاج التفعيل شريحة مستقلة لبروتوكول
`ManualJournal` create/update الذي يكتب draft `JournalLine`، وبروتوكول
`AccountService.parentAccountId` مع ترتيب Document/Account الموحد، ثم اختبارات
التزامن الفعلية؛ لا يكفي اكتمال 7/7 أو قفل Posting Engine وحده.
خطة الشرائح وبوابات التنفيذ في
[خطة مركز تعيين الحسابات](CENTRAL_ACCOUNTING_MAPPINGS_SLICE_AR.md).

## حالة ADM-4 (2026-12-27)

نُفذت الشريحة الأولى من ADM-4 للعملاء والموردين: `receivableAccountId` في
`CustomerCreateRequest` و`payableAccountId` في `SupplierCreateRequest` صارا اختياريين
(العقد 1.107.0). الحساب الصريح يقفل Account ولا يقرأ الصف. غيابه يحل
`CUSTOMER_RECEIVABLE_DEFAULT` أو `SUPPLIER_PAYABLE_DEFAULT` عبر
`resolveAccountingDefaultForCommand` داخل معاملة الإنشاء، وغياب الصف أو بطلانه يعيد
`ACCOUNTING_DEFAULT_MAPPING_REQUIRED` (422) بلا رجوع إلى قالب أو رمز. الطرف القائم
يحتفظ بحسابه عند تغيير الافتراض. الترحيل `20261227220000` يملأ الصفين للشركات
القائمة من حسابي القالب الرقابيين. نموذجا الإنشاء في الواجهة يبدآن على «الحساب
الافتراضي» ولا يرسلان الحساب إن لم يُختر، ويبقى الحقل إلزاميًا في التعديل.

الاستيراد كذلك: عمود `receivable_account_code` أو `payable_account_code` صار اختياريًا،
والصف الفارغ يأخذ الحساب الافتراضي. المعاينة تقرأ الصف بلا أقفال، والاعتماد يعيد التحقق
داخل معاملته ويقفل الحساب عند الإنشاء، فلا يُستعمل افتراض تغيّر بعد المعاينة. غياب
الافتراض خطأ صف `ACCOUNTING_DEFAULT_MAPPING_REQUIRED` على عمود الحساب.

بقي من ADM-4: تحويل فرصة CRM إلى عميل، وملفات بيع الأصناف والخدمات وبند المشتريات غير
المخزني.
