# تدقيق الواجهات وتجربة المستخدم — ديسمبر 2026

آخر تحديث: 23 ديسمبر 2026. المسار: تحسين الواجهات وإزالة الارتباك (Claude وSpark).

المرجع الحاكم: [سياسة محتوى الواجهة والتجاوب](../UI_CONTENT_RESPONSIVE_POLICY_AR.md). أغلب ما يلي
مخالفات لهذه السياسة تراكمت مع الموجات، لا قواعد جديدة.

مصادر التدقيق: قراءة الكود في `apps/web/src`، وقواميس الترجمة، ولقطات شاشة سابقة للرواتب
والمشتريات ونقطة البيع والموافقات. فحص النسخة التجريبية بصريًا هو المهمة 46.

## مواضع الارتباك مرتبة حسب الأثر

| # | الموضع | الدليل | الإصلاح | المنفذ |
|---|---|---|---|---|
| 1 | القائمة الجانبية قائمة واحدة طويلة | حتى 34 صفحة تحت «أنظمة الشركة» بترتيب تاريخي، وتسع صفحات بثلاث أيقونات، والرئيسية تجمع الصفحات نفسها في أربع مجموعات بأسماء أخرى | ثماني مجموعات قابلة للطي، والمجموعات نفسها في الرئيسية | Claude، ADR-130 |
| 2 | نوافذ المتصفح الأصلية للتأكيد والسبب والتاريخ | 60 `window.prompt` و21 `window.confirm` في 31 ملفًا. تاريخ العكس يُكتب نصًا، وسبب أقصر من 3 أحرف يلغي العملية بلا رسالة، والنافذة بلغة المتصفح لا الواجهة | مكوّن حوار موحد بحقل سبب وحقل تاريخ ورسالة تحقق، ثم تحويل الشاشات | Claude (المكوّن والفواتير والقبض والصرف) ثم Spark (47 إلى 49) |
| 3 | نصوص بلغة المطوّر | مصطلحات مثل «ذريًا» و«خادميًا» و«المحرك» و`Outbox` و`Maker/Checker` و`F2` و`Sales`، وجمل كثيرة تشرح ما لا تفعله الشاشة («لا ينشئ هذا السجل...»)، 73 نصًا في الملحق أ | إعادة صياغة بقالب السياسة: ما الذي يحدث، وأثره، والخطوة التالية. الأثر المحاسبي يبقى إن كان يغير قرار المستخدم | Spark (50)، ومراجعة Claude |
| 4 | التواريخ بصيغ مختلفة | الرواتب تعرض التاريخ خامًا `2026-01-01` في 10 مواضع، وفترة المسير تعرض تاريخ النهاية غير المشمول فتبدو شهرين، وصفحات أخرى تنسق التاريخ بلغة الواجهة | دالة عرض موحدة للتاريخ، وعرض آخر يوم مشمول في الفترات | Claude |
| 5 | طلبات الشراء وأوامره وأوامر البيع والفواتير المتكررة مطوية أسفل صفحة الفواتير | `<details>` في أسفل الصفحة تحت جدول الفواتير، فلا يراها من لا ينزل إليها | تبويبات بجانب «الفواتير والإشعارات» | Spark (51) بعد دمج المهمة 2 |
| 6 | حقول حرة لقيم لها قائمة معروفة | المنطقة الزمنية تكتب نصًا `Asia/Riyadh`، ورمز الدولة يكتب `SA` | قوائم اختيار | Spark (52) |
| 7 | الحالة الفارغة تعرض حرف الشعار | `EmptyState` يعرض «م» في كل صفحة فارغة | أيقونة تدل على المحتوى | Claude، ADR-130 |
| 8 | عنوان صغير يكرر العنوان الكبير | الرواتب: «مسير الرواتب» فوق «مسير الرواتب» | اسم المجموعة فوق عنوان الصفحة | Claude، ADR-130 |
| 9 | الرواتب تبدأ بنموذج إدخال مفتوح قبل القائمة | نموذج اتفاقية جديدة يملأ أعلى الصفحة قبل عنوانها وشرحها وقائمة الاتفاقيات | القائمة أولًا وزر «اتفاقية جديدة» يفتح النموذج | Claude، بعد تجربة الرواتب في 24 ديسمبر |

## ما بعد هذه الدفعة

نتيجة الفحص البصري (المهمة 46) تضيف بنودًا إلى هذا الجدول بالترتيب نفسه.

## الملحق أ — نصوص بلغة المطوّر

الملف والمفتاح في القاموس العربي. المفتاح نفسه يُعدّل في الإنجليزية والأوردية والهندية بالمعنى الجديد.

| الملف | المفتاح |
|---|---|
| `approvals.ts` | `approvals.description` |
| `ar.locale.ts` | `organization.boundary.description` |
| `ar.locale.ts` | `organization.members.externalNotice` |
| `ar.locale.ts` | `crm.legalBlocked` |
| `ar.locale.ts` | `subscriptionChanges.contextAttemptUncertain` |
| `ar.locale.ts` | `billingRecovery.storageUnavailable` |
| `ar.locale.ts` | `billingRecovery.readError` |
| `ar.locale.ts` | `reconciliation.safetyDescription` |
| `ar.locale.ts` | `reconciliation.classifyDescription` |
| `ar.locale.ts` | `financialClose.awaitingApprovalDescription` |
| `ar.locale.ts` | `pos.retryExpired` |
| `ar.locale.ts` | `pos.unknownHelp` |
| `ar.locale.ts` | `approvals.description` |
| `ar.locale.ts` | `service.boundary` |
| `ar.locale.ts` | `professional.billingDescription` |
| `ar.locale.ts` | `home.module.approvals` |
| `ar.locale.ts` | `platform.scope.description` |
| `ar.locale.ts` | `platform.health.pendingOutbox` |
| `ar.locale.ts` | `platform.health.failedOutbox` |
| `ar.locale.ts` | `platform.billing.accountDescription` |
| `ar.locale.ts` | `platform.invoice.subscriptionChangeOptional` |
| `ar.locale.ts` | `subscription.modulesDescription` |
| `ar.locale.ts` | `publicPlans.operator.serverCheck` |
| `ar.locale.ts` | `publicPlans.check.active` |
| `ar.locale.ts` | `imports.safetyText` |
| `ar.locale.ts` | `inventory.movements.reverseNotice` |
| `ar.locale.ts` | `salesDeliveries.hint` |
| `ar.locale.ts` | `branches.accessFormDescription` |
| `ar.locale.ts` | `cheques.depositHint` |
| `ar.ts` | `imports.safetyText` |
| `ar.ts` | `inventory.movements.reverseNotice` |
| `billing-recovery.ts` | `billingRecovery.storageUnavailable` |
| `billing-recovery.ts` | `billingRecovery.readError` |
| `cashier-context.ts` | `LOADING` |
| `cashier-context.ts` | `readinessHelp` |
| `costing.ts` | `notice` |
| `costing.ts` | `totalDriverQuantity` |
| `costing.ts` | `driverQuantityPerOutput` |
| `costing.ts` | `denominatorKind` |
| `costing.ts` | `poolRate` |
| `costing.ts` | `COSTING_POOL_AND_DRIVER_ZERO` |
| `costing.ts` | `COSTING_DRIVER_QUANTITY_ZERO` |
| `crm.ts` | `crm.legalBlocked` |
| `financial-close.ts` | `financialClose.awaitingApprovalDescription` |
| `fixed-asset-counts.ts` | `description` |
| `fixed-asset-depreciation-forecast.ts` | `description` |
| `fixed-asset-import.ts` | `description` |
| `fixed-asset-maintenance.ts` | `description` |
| `fixed-asset-movements.ts` | `description` |
| `fixed-assets.ts` | `description` |
| `inventory-count.ts` | `settlementDescription` |
| `inventory-stock-card.ts` | `description` |
| `organization-owner.ts` | `organization.boundary.description` |
| `organization-owner.ts` | `organization.members.externalNotice` |
| `pos-recovery.ts` | `unknown` |
| `pos-recovery.ts` | `expired` |
| `pos-recovery.ts` | `storage` |
| `pos.ts` | `pos.retryExpired` |
| `pos.ts` | `pos.sessionWizardDescription` |
| `pos.ts` | `pos.unknownHelp` |
| `professional-projects.ts` | `professional.billingDescription` |
| `public-plans.ts` | `publicPlans.operator.serverCheck` |
| `public-plans.ts` | `publicPlans.check.active` |
| `reconciliation.ts` | `reconciliation.safetyDescription` |
| `reconciliation.ts` | `reconciliation.classifyDescription` |
| `selling-profile.ts` | `priceHelp` |
| `system-home-platform.ts` | `home.module.approvals` |
| `system-home-platform.ts` | `platform.scope.description` |
| `system-home-platform.ts` | `platform.health.pendingOutbox` |
| `system-home-platform.ts` | `platform.health.failedOutbox` |
| `system-home-platform.ts` | `platform.billing.accountDescription` |
| `system-home-platform.ts` | `platform.invoice.subscriptionChangeOptional` |
| `system-home-platform.ts` | `subscription.modulesDescription` |
