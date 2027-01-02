import 'dotenv/config';
import { hash } from 'argon2';
import { applyDefaultChartTemplate } from '../src/accounts/default-chart-template.js';
import { createDatabase } from '../src/database.js';
import { ensureHeadOfficeBranch } from '../src/branches/branch-reference.js';
import { currencyDefinitions } from '../src/platform/reference-data.js';
import { paymentMethodDefinitions } from '../src/treasury/treasury-reference-data.js';
import { PrismaCompanySubscriptionProvisioningAdapter } from '../src/platform-subscriptions/prisma-company-subscription-provisioning-adapter.js';

const databaseUrl = process.env.DATABASE_URL;
const adminPassword = process.env.SEED_ADMIN_PASSWORD;
if (!databaseUrl) throw new Error('DATABASE_URL is required');
if (!adminPassword || adminPassword.length < 12) throw new Error('SEED_ADMIN_PASSWORD must contain at least 12 characters');

const prisma = createDatabase(databaseUrl);

try {
  for (const definition of currencyDefinitions) {
    await prisma.currency.upsert({
      where: { scopeKey_code: { scopeKey: 'GLOBAL', code: definition.code } },
      update: { nameAr: definition.nameAr, decimals: definition.decimals, isActive: true, scope: 'GLOBAL', ownerCompanyId: null },
      create: { ...definition, scope: 'GLOBAL', scopeKey: 'GLOBAL' },
    });
  }
  const currency = await prisma.currency.findUniqueOrThrow({ where: { scopeKey_code: { scopeKey: 'GLOBAL', code: 'SAR' } } });
  const existingOrganization = await prisma.organization.findFirst({ where: { name: 'المؤسسة التجريبية' } });
  const organization = existingOrganization
    ? await prisma.organization.update({ where: { id: existingOrganization.id }, data: { code: 'MCAP-DEVELOPMENT' } })
    : await prisma.organization.create({ data: { code: 'MCAP-DEVELOPMENT', name: 'المؤسسة التجريبية' } });
  const existingCompany = await prisma.company.findFirst({ where: { organizationId: organization.id, name: 'الشركة التجريبية' } });
  const company = existingCompany
    ? await prisma.company.update({ where: { id: existingCompany.id }, data: { code: 'MCAP-DEMO' } })
    : await prisma.company.create({ data: { organizationId: organization.id, baseCurrencyId: currency.id, code: 'MCAP-DEMO', name: 'الشركة التجريبية', timezone: 'Asia/Riyadh' } });
  await prisma.$transaction((tx) => ensureHeadOfficeBranch(tx, company.id));
  await prisma.companyCurrency.upsert({
    where: { companyId_currencyId: { companyId: company.id, currencyId: currency.id } },
    update: { isActive: true },
    create: { companyId: company.id, currencyId: currency.id },
  });
  await prisma.$transaction((tx) => new PrismaCompanySubscriptionProvisioningAdapter()
    .provisionGrandfatheredAccess(tx, {
      companyId: company.id,
      baseCurrencyCode: currency.code,
      effectiveFrom: company.createdAt,
    }));
  const user = await prisma.user.upsert({
    where: { emailNormalized: 'admin@mcap.local' },
    update: { passwordHash: await hash(adminPassword), displayName: 'مدير النظام', isActive: true },
    create: { emailNormalized: 'admin@mcap.local', passwordHash: await hash(adminPassword), displayName: 'مدير النظام' },
  });
  await prisma.userCompany.upsert({
    where: { userId_companyId: { userId: user.id, companyId: company.id } },
    update: { isActive: true },
    create: { userId: user.id, companyId: company.id },
  });
  await prisma.organizationMembership.upsert({
    where: { organizationId_userId: { organizationId: organization.id, userId: user.id } },
    update: { role: 'OWNER', isActive: true },
    create: { organizationId: organization.id, userId: user.id, role: 'OWNER' },
  });
  const administratorRole = await prisma.role.upsert({
    where: { companyId_code: { companyId: company.id, code: 'ADMINISTRATOR' } },
    update: { nameAr: 'مدير النظام', isActive: true, isSystemRole: true },
    create: { companyId: company.id, code: 'ADMINISTRATOR', nameAr: 'مدير النظام', isSystemRole: true },
  });
  const permissionDefinitions = [
    ['audit_logs.view', 'audit_logs', 'عرض سجل التدقيق'],
    ['audit_logs.export', 'audit_logs', 'تصدير سجل التدقيق'],
    ['security_events.view', 'security', 'عرض سجل الأمان والتنبيهات'],
    ['security_events.acknowledge', 'security', 'الإقرار بتنبيهات سجل الأمان'],
    ['receipts.print', 'receipts', 'طباعة وأرشفة سندات القبض'],
    ['payments.print', 'payments', 'طباعة وأرشفة سندات الصرف'],
    ['manual_journals.print', 'manual_journals', 'طباعة وأرشفة القيود اليدوية'],
    ['companies.view', 'companies', 'عرض بيانات الشركة'],
    ['companies.update', 'companies', 'تعديل بيانات الشركة'],
    ['companies.profile.view', 'companies', 'عرض الملف التجاري للمنشأة'],
    ['companies.profile.manage', 'companies', 'إدارة الملف التجاري للمنشأة'],
    ['companies.compliance.view', 'companies', 'عرض البيانات النظامية للمنشأة'],
    ['companies.compliance.manage', 'companies', 'إدارة البيانات النظامية للمنشأة'],
    ['settings.manage', 'settings', 'إدارة إعدادات الشركة'],
    ['subscriptions.view', 'subscriptions', 'عرض اشتراك الشركة وخطتها'],
    ['subscriptions.manage', 'subscriptions', 'طلب تغيير خطة اشتراك الشركة ووحداتها الاختيارية'],
    ['currencies.view', 'currencies', 'عرض العملات المفعلة وأسعار الصرف'],
    ['currencies.manage', 'currencies', 'إدارة عملات الشركة وأسعار الصرف'],
    ['currencies.create', 'currencies', 'إنشاء عملة مخصصة للشركة'],
    ['auth.sessions.view', 'auth', 'عرض جلسات المستخدم'],
    ['auth.sessions.revoke', 'auth', 'إلغاء جلسة مستخدم'],
    ['users.view', 'users', 'عرض المستخدمين'],
    ['users.create', 'users', 'إنشاء مستخدم'],
    ['users.update', 'users', 'تعديل مستخدم'],
    ['users.disable', 'users', 'تعطيل مستخدم'],
    ['roles.view', 'roles', 'عرض الأدوار والصلاحيات'],
    ['roles.manage', 'roles', 'إدارة أدوار المستخدمين'],
    ['fiscal_periods.view', 'fiscal', 'عرض السنوات والفترات المالية'],
    ['fiscal_periods.manage', 'fiscal', 'إدارة السنوات والفترات المالية'],
    ['fiscal_periods.close', 'fiscal', 'إغلاق فترة مالية'],
    ['approvals.view', 'approvals', 'عرض طلبات وقرارات الموافقة'],
    ['approvals.decide', 'approvals', 'اعتماد أو رفض طلبات الموافقة'],
    ['professional_projects.view', 'professional_projects', 'عرض المشاريع والقضايا المهنية'],
    ['general_projects.view', 'general_projects', 'عرض إدارة المشاريع'],
    ['general_projects.manage', 'general_projects', 'إنشاء وإدارة المشاريع وفريقها'],
    ['general_projects.progress', 'general_projects', 'تحديث تقدم المهام المسندة'],
    ['general_projects.follow', 'general_projects', 'متابعة المشاريع ذاتيًا'],
    ['general_projects.comment', 'general_projects', 'إضافة تعليقات المشاريع'],
    ['professional_projects.manage', 'professional_projects', 'إدارة المشاريع والقضايا المهنية وأعضائها'],
    ['professional_conflict_checks.view', 'professional_projects', 'عرض فحوص تعارض المصالح وأطرافها ونتائجها'],
    ['professional_conflict_checks.manage', 'professional_projects', 'إنشاء فحوص تعارض المصالح وإعادة البحث فيها'],
    ['professional_conflict_checks.decide', 'professional_projects', 'اتخاذ قرار فحص تعارض المصالح بالسماح أو الرفض'],
    ['professional_time.view', 'professional_projects', 'عرض سجلات الوقت المهنية'],
    ['professional_time.log', 'professional_projects', 'تسجيل الوقت المهني وتعديل السجل الشخصي'],
    ['professional_timesheets.view', 'professional_projects', 'عرض فترات الوقت الأسبوعية وحالات اعتمادها'],
    ['professional_timesheets.submit', 'professional_projects', 'إنشاء فترة الوقت الشخصية وإرسالها للموافقة'],
    ['professional_contracts.view', 'professional_projects', 'عرض عقود الخدمات المهنية المؤرخة'],
    ['professional_contracts.manage', 'professional_projects', 'إنشاء وإنهاء عقود الخدمات المهنية'],
    ['professional_rates.view', 'professional_projects', 'عرض أسعار الخدمات المهنية الحساسة'],
    ['professional_rates.manage', 'professional_projects', 'إنشاء وإنهاء أسعار الخدمات المهنية الحساسة'],
    ['professional_billing.view', 'professional_projects', 'عرض تشغيلات فوترة الخدمات ومصادرها'],
    ['professional_billing.execute', 'professional_projects', 'تحويل الوقت المعتمد إلى فاتورة مبيعات مرحلة'],
    ['professional_planning.view', 'professional_projects', 'عرض مراحل ومهام واعتماديات وميزانية وقت المشاريع المهنية'],
    ['professional_planning.manage', 'professional_projects', 'إدارة مراحل ومهام واعتماديات وميزانية وقت المشاريع المهنية'],
    ['professional_tasks.progress', 'professional_projects', 'تحديث تقدم المهام المهنية للمسؤولين والمديرين'],
    ['professional_access.manage', 'professional_projects', 'إدارة الجدار الأخلاقي ومنح الوصول للقضايا المهنية'],
    ['payroll.view', 'payroll', 'عرض مسيرات الرواتب وفق خصوصية المالك'],
    ['payroll.runs.manage', 'payroll', 'إعداد مسيرات الاستحقاقات الثابتة'],
    ['payroll.agreements.manage', 'payroll', 'إدارة اتفاقيات الأجر الخاصة بالمالك'],
    ['hr.employees.view', 'human_resources', 'عرض سجل الموظفين وبياناتهم غير المالية'],
    ['hr.employees.manage', 'human_resources', 'إنشاء الموظفين وتعديل حالتهم وهيكلهم'],
    ['hr.structure.view', 'human_resources', 'عرض الأقسام والمناصب'],
    ['hr.structure.manage', 'human_resources', 'إنشاء وتعديل وتعطيل الأقسام والمناصب'],
    ['hr.contracts.view', 'human_resources', 'عرض عقود العمل غير المالية'],
    ['hr.contracts.manage', 'human_resources', 'إنشاء عقود العمل وإنهاؤها'],
    ['hr.leave.view', 'human_resources', 'عرض أنواع الإجازات وأرصدتها وحركاتها'],
    ['hr.leave.manage', 'human_resources', 'إدارة أنواع الإجازات ومنحها وتسوية أرصدتها'],
    ['hr.leave.request', 'human_resources', 'تقديم طلب إجازة للموظف المرتبط بالحساب ومتابعته'],
    ['employee_expenses.view', 'employee_expenses', 'عرض مطالبات المصروفات الشخصية'],
    ['employee_expenses.submit', 'employee_expenses', 'إنشاء مطالبات المصروفات الشخصية وتعديلها وإرسالها'],
    ['employee_expenses.review', 'employee_expenses', 'عرض مطالبات المصروفات على مستوى الشركة'],
    ['employee_expenses.fulfill', 'employee_expenses', 'ترحيل مطالبات المصروفات المعتمدة وإعداد سند صرفها'],
    ['employee_advances.view', 'employee_advances', 'عرض سلف الموظفين وعهدهم وأرصدتها'],
    ['employee_advances.manage', 'employee_advances', 'إنشاء مسودات السلف والعهد وإلغاؤها'],
    ['employee_advances.post', 'employee_advances', 'صرف السلف والعهد وتسويتها وعكسها'],
    ['attendance.view', 'attendance', 'عرض كشف الحضور اليومي وملخص الشهر'],
    ['attendance.manage', 'attendance', 'تسجيل حضور الموظفين وتعديله'],
    ['attendance.close', 'attendance', 'إقفال شهر الحضور وإعادة فتحه'],
    ['fiscal_periods.reopen', 'fiscal', 'إعادة فتح فترة مالية'],
    ['accounts.view', 'accounts', 'عرض دليل الحسابات'],
    ['accounts.create', 'accounts', 'إنشاء حساب'],
    ['accounts.update', 'accounts', 'تعديل حساب'],
    ['accounts.deactivate', 'accounts', 'تعطيل حساب'],
    ['accounts.delete', 'accounts', 'حذف حساب غير مستخدم'],
    ['accounts.template.apply', 'accounts', 'تطبيق قالب دليل الحسابات'],
    ['accounting_defaults.manage', 'accounts', 'تعديل الحسابات الافتراضية للعمليات'],
    ['cost_centers.manage', 'cost_centers', 'إدارة مراكز التكلفة'],
    ['manual_journals.view', 'manual_journals', 'عرض القيود اليدوية'],
    ['manual_journals.create', 'manual_journals', 'إنشاء القيود اليدوية'],
    ['manual_journals.update', 'manual_journals', 'تعديل القيود اليدوية'],
    ['manual_journals.post', 'manual_journals', 'ترحيل القيود اليدوية'],
    ['manual_journals.cancel', 'manual_journals', 'إلغاء القيود اليدوية'],
    ['manual_journals.reverse', 'manual_journals', 'عكس القيود اليدوية'],
    ['recurring_journals.view', 'recurring_journals', 'عرض قوالب القيود المتكررة'],
    ['recurring_journals.manage', 'recurring_journals', 'إنشاء قوالب القيود المتكررة وتعديلها وإيقافها وتوليد مسوداتها'],
    ['customers.view', 'customers', 'عرض العملاء'],
    ['customers.manage', 'customers', 'إدارة العملاء'],
    ['crm.view', 'crm', 'عرض العملاء المحتملين والفرص والأنشطة'],
    ['crm.manage', 'crm', 'إدارة العملاء المحتملين والفرص'],
    ['crm.activities.manage', 'crm', 'إدارة أنشطة المتابعة والإجراء التالي'],
    ['crm.convert', 'crm', 'تحويل العميل المحتمل إلى عميل'],
    ['crm.reopen', 'crm', 'إعادة فتح فرصة مغلقة بالفوز أو الخسارة مع ذكر السبب'],
    ['services.view', 'service_catalog', 'عرض كتالوج الخدمات وتصنيفاته وبدائله'],
    ['services.manage', 'service_catalog', 'إدارة تعريفات الخدمات وتصنيفاتها وبدائلها'],
    ['services.prices.manage', 'service_catalog', 'إدارة دفاتر وأسعار الخدمات المؤرخة'],
    ['cash_bank_accounts.view', 'treasury', 'عرض الصناديق والحسابات البنكية'],
    ['cash_bank_accounts.manage', 'treasury', 'إدارة الصناديق والحسابات البنكية'],
    ['bank_reconciliation.view', 'bank_reconciliation', 'عرض استيرادات وجلسات المطابقة البنكية'],
    ['bank_reconciliation.import', 'bank_reconciliation', 'معاينة واعتماد استيراد كشوف البنك'],
    ['bank_reconciliation.review', 'bank_reconciliation', 'مراجعة واعتماد وفك وتصنيف المطابقات البنكية'],
    ['bank_reconciliation.close', 'bank_reconciliation', 'إقفال جلسات المطابقة البنكية'],
    ['branches.view', 'branches', 'عرض فروع الشركة'],
    ['branches.manage', 'branches', 'إدارة فروع الشركة'],
    ['warehouses.view', 'inventory', 'عرض المستودعات'],
    ['warehouses.manage', 'inventory', 'إدارة المستودعات'],
    ['inventory_catalog.view', 'inventory', 'عرض وحدات القياس وكتالوج الأصناف'],
    ['inventory_catalog.manage', 'inventory', 'إدارة وحدات القياس وكتالوج الأصناف'],
    ['inventory_barcodes.view', 'inventory', 'عرض باركودات الأصناف'],
    ['inventory_barcodes.manage', 'inventory', 'إدارة باركودات الأصناف'],
    ['inventory_barcodes.resolve', 'inventory', 'التعرف على الأصناف بواسطة الباركود'],
    ['inventory_barcodes.print', 'inventory', 'تنزيل ملصقات باركود الأصناف'],
    ['pos.view', 'pos', 'عرض شاشة نقاط البيع والمبيعات النقدية'],
    ['pos.checkout', 'pos', 'تنفيذ بيع نقدي كامل عبر نقاط البيع'],
    ['pos.returns', 'pos', 'تنفيذ مرتجع نقدي لبيع نقاط البيع'],
    ['pos.shifts', 'pos', 'فتح وإغلاق وردية صندوق نقاط البيع'],
    ['pos.shifts.manage', 'pos', 'إغلاق وردية كاشير آخر وإعداد إلزام الوردية في نقاط البيع'],
    ['pos.terminals.manage', 'pos', 'إضافة محطات نقاط البيع وتعديلها وإيقافها'],
    ['sales_catalog.view', 'sales_catalog', 'عرض كتالوج البيع وملفات بيع الأصناف'],
    ['sales_catalog.manage', 'sales_catalog', 'إدارة السعر والعملة والحساب والضريبة الافتراضية للصنف'],
    ['inventory_movements.view', 'inventory', 'عرض أرصدة وحركات المخزون'],
    ['inventory_movements.create', 'inventory', 'إنشاء حركات المخزون'],
    ['inventory_movements.reverse', 'inventory', 'عكس حركات المخزون اليدوية'],
    ['inventory_counts.enter', 'inventory', 'تسجيل دفعات العد في جلسات الجرد'],
    ['inventory_counts.manage', 'inventory', 'إنشاء جلسات الجرد ومراجعتها واعتمادها وتسويتها'],
    ['fixed_assets.view', 'fixed_assets', 'عرض سجل الأصول الثابتة وفئاتها'],
    ['fixed_assets.manage', 'fixed_assets', 'إدارة الأصول الثابتة وفئاتها وإلغاء البطاقات المدخلة بالخطأ'],
    ['fixed_assets.depreciate', 'fixed_assets', 'إنشاء تشغيل الإهلاك الشهري للأصول وترحيله وعكسه'],
    ['fixed_assets.dispose', 'fixed_assets', 'استبعاد الأصول الثابتة وبيعها وطلب اعتماد ذلك وترحيله وعكسه'],
    ['fixed_assets.print', 'fixed_assets', 'طباعة ملصقات الأصول الثابتة بكود الأصل'],
    ['fixed_asset_counts.enter', 'fixed_assets', 'تسجيل نتائج جرد الأصول الثابتة بمسح الكود أو الرقم التسلسلي'],
    ['fixed_asset_counts.manage', 'fixed_assets', 'فتح جرد الأصول الثابتة وإقفاله وإلغاؤه'],
    ['receipts.view', 'receipts', 'عرض سندات القبض'],
    ['receipts.create', 'receipts', 'إنشاء سندات القبض'],
    ['receipts.update', 'receipts', 'تعديل سندات القبض'],
    ['receipts.post', 'receipts', 'ترحيل سندات القبض'],
    ['receipts.cancel', 'receipts', 'إلغاء سندات القبض'],
    ['receipts.reverse', 'receipts', 'عكس سندات القبض'],
    ['suppliers.view', 'suppliers', 'عرض الموردين'],
    ['suppliers.manage', 'suppliers', 'إدارة الموردين'],
    ['payments.view', 'payments', 'عرض سندات الصرف'],
    ['payments.create', 'payments', 'إنشاء سندات الصرف'],
    ['payments.update', 'payments', 'تعديل سندات الصرف'],
    ['payments.post', 'payments', 'ترحيل سندات الصرف'],
    ['payments.cancel', 'payments', 'إلغاء سندات الصرف'],
    ['payments.reverse', 'payments', 'عكس سندات الصرف'],
    ['dashboard.view', 'dashboard', 'عرض لوحة التحكم المالية'],
    ['reports.trial_balance.view', 'reports', 'عرض تقرير ميزان المراجعة'],
    ['reports.financial_position.view', 'reports', 'عرض تقرير المركز المالي'],
    ['reports.income_statement.view', 'reports', 'عرض تقرير قائمة الدخل'],
    ['reports.ledger.view', 'reports', 'عرض تقرير الأستاذ العام وكشف الحساب'],
    ['reports.ledger.export', 'reports', 'تصدير كشف حساب الأستاذ أو العميل أو المورد'],
    ['reports.financial_statements.export', 'reports', 'تصدير القوائم المالية'],
    ['reports.journal.view', 'reports', 'عرض تقرير دفتر اليومية'],
    ['reports.journal.export', 'reports', 'تصدير تقرير دفتر اليومية'],
    ['reports.cash_flow.view', 'reports', 'عرض قائمة التدفق النقدي بالطريقة غير المباشرة'],
    ['reports.cash_flow.manage', 'reports', 'إدارة تصنيف حسابات قائمة التدفق النقدي'],
    ['reports.tax_summary.view', 'reports', 'عرض ملخص الضريبة الداخلي المحايد للدولة'],
    ['reports.cost_centers.view', 'reports', 'عرض تقرير حركة مراكز التكلفة الفعلية'],
    ['reports.cost_centers.export', 'reports', 'تصدير تقرير حركة مراكز التكلفة الفعلية'],
    ['sales_invoices.view', 'sales_invoices', 'عرض فواتير المبيعات والإشعارات الدائنة'],
    ['sales_invoices.create', 'sales_invoices', 'إنشاء فواتير المبيعات والإشعارات الدائنة'],
    ['sales_invoices.update', 'sales_invoices', 'تعديل فواتير المبيعات والإشعارات الدائنة'],
    ['sales_invoices.post', 'sales_invoices', 'ترحيل فواتير المبيعات والإشعارات الدائنة'],
    ['sales_invoices.cancel', 'sales_invoices', 'إلغاء مسودات فواتير المبيعات'],
    ['sales_invoices.reverse', 'sales_invoices', 'عكس فواتير المبيعات المرحلة'],
    ['sales_invoices.print', 'sales_invoices', 'طباعة وأرشفة فواتير المبيعات والإشعارات الدائنة'],
    ['recurring_sales_invoices.view', 'recurring_sales_invoices', 'عرض قوالب فواتير المبيعات المتكررة'],
    ['recurring_sales_invoices.manage', 'recurring_sales_invoices', 'إنشاء قوالب فواتير المبيعات المتكررة وتعديلها وإيقافها وتوليد مسوداتها'],
    ['sales_orders.view', 'sales_orders', 'عرض عروض الأسعار وأوامر البيع'],
    ['sales_orders.manage', 'sales_orders', 'إنشاء عروض الأسعار وإرسالها وتأكيدها أوامر بيع وإلغاؤها وإقفالها'],
    ['sales_orders.deliver', 'sales_orders', 'تسجيل إذن تسليم البضاعة لأوامر البيع وإلغاؤه'],
    ['sales_orders.override_shortage', 'sales_orders', 'تأكيد أمر بيع رغم نقص المخزون بسبب مسجل'],
    ['tax_rates.manage', 'sales_invoices', 'إدارة نسب ضريبة المبيعات'],
    ['reports.receivables.view', 'reports', 'عرض أرصدة العملاء وأعمار الديون'],
    ['purchase_invoices.view', 'purchase_invoices', 'عرض فواتير المشتريات والإشعارات المدينة'],
    ['purchase_orders.view', 'purchase_orders', 'عرض أوامر الشراء'],
    ['purchase_orders.manage', 'purchase_orders', 'إنشاء أوامر الشراء واعتمادها وإلغاؤها وإقفالها'],
    ['purchase_orders.receive', 'purchase_orders', 'تسجيل استلام البضاعة لأوامر الشراء وإلغاؤه'],
    ['cash_transfers.view', 'cash_transfers', 'عرض التحويلات الداخلية بين الصناديق والبنوك'],
    ['cash_transfers.manage', 'cash_transfers', 'إنشاء التحويلات الداخلية وتعديلها وإلغاؤها'],
    ['cash_transfers.post', 'cash_transfers', 'ترحيل التحويلات الداخلية وعكسها'],
    ['budgets.view', 'budgets', 'عرض الموازنات وتقرير الفعلي مقابل الموازنة'],
    ['budgets.manage', 'budgets', 'إنشاء الموازنات وتعديل مسوداتها وحذفها'],
    ['budgets.approve', 'budgets', 'اعتماد الموازنات وإعادة فتحها'],
    ['cheques.view', 'cheques', 'عرض سجل الشيكات الآجلة'],
    ['cheques.manage', 'cheques', 'تسجيل الشيكات وإيداعها وتسجيل ارتدادها'],
    ['cheques.post', 'cheques', 'تحصيل الشيكات بقيد تحويل إلى البنك'],
    ['collections.view', 'collections', 'عرض لوحة التحصيل وسجل متابعات العملاء'],
    ['collections.manage', 'collections', 'تسجيل متابعات التحصيل وإلغاؤها'],
    ['collections.reminders.manage', 'collections', 'إعداد تذكير التحصيل الآلي واستثناء العملاء وإرسال التذكير يدويًا'],
    ['e_invoicing.view', 'e_invoicing', 'عرض إعدادات الفوترة الإلكترونية وسجل الفواتير الإلكترونية'],
    ['e_invoicing.manage', 'e_invoicing', 'إدارة إعدادات الفوترة الإلكترونية وملفات المشترين وفئات الضريبة'],
    ['purchase_requests.view', 'purchase_requests', 'عرض طلبات الشراء'],
    ['purchase_requests.manage', 'purchase_requests', 'إنشاء طلبات الشراء وتعديلها وإرسالها للاعتماد وإلغاؤها'],
    ['purchase_invoices.create', 'purchase_invoices', 'إنشاء فواتير المشتريات والإشعارات المدينة'],
    ['purchase_invoices.update', 'purchase_invoices', 'تعديل فواتير المشتريات والإشعارات المدينة'],
    ['purchase_invoices.post', 'purchase_invoices', 'ترحيل فواتير المشتريات والإشعارات المدينة'],
    ['purchase_invoices.cancel', 'purchase_invoices', 'إلغاء مسودات فواتير المشتريات'],
    ['purchase_invoices.reverse', 'purchase_invoices', 'عكس فواتير المشتريات المرحلة'],
    ['purchase_invoices.print', 'purchase_invoices', 'طباعة وأرشفة فواتير المشتريات والإشعارات المدينة'],
    ['input_tax_rates.manage', 'purchase_invoices', 'إدارة حساب ضريبة المدخلات'],
    ['reports.payables.view', 'reports', 'عرض أرصدة الموردين وأعمار الديون'],
    ['data_imports.view', 'data_imports', 'عرض قوالب ومعاينات وسجل استيراد البيانات'],
    ['data_imports.execute', 'data_imports', 'تنفيذ استيراد البيانات بعد المعاينة'],
    ['costing.calculate', 'costing', 'حساب تكلفة منتج أو خدمة وسعرها دون حفظ'],
    ['costing.view', 'costing', 'عرض بطاقات التكلفة المحفوظة'],
    ['costing.manage', 'costing', 'حفظ بطاقات التكلفة وتعديلها وأرشفتها'],
  ] as const;
  for (const [code, module, descriptionAr] of permissionDefinitions) {
    const permission = await prisma.permission.upsert({
      where: { code },
      update: { module, descriptionAr },
      create: { code, module, descriptionAr },
    });
    await prisma.rolePermission.upsert({
      where: { roleId_permissionId: { roleId: administratorRole.id, permissionId: permission.id } },
      update: {},
      create: { roleId: administratorRole.id, permissionId: permission.id },
    });
  }
  await prisma.userCompanyRole.upsert({
    where: { userId_companyId_roleId: { userId: user.id, companyId: company.id, roleId: administratorRole.id } },
    update: {},
    create: { userId: user.id, companyId: company.id, roleId: administratorRole.id },
  });
  const accountTypes = [
    { code: 'ASSET', nameAr: 'الأصول', class: 'ASSET', normalBalance: 'DEBIT', statementSection: 'BALANCE_SHEET' },
    { code: 'LIABILITY', nameAr: 'الالتزامات', class: 'LIABILITY', normalBalance: 'CREDIT', statementSection: 'BALANCE_SHEET' },
    { code: 'EQUITY', nameAr: 'حقوق الملكية', class: 'EQUITY', normalBalance: 'CREDIT', statementSection: 'BALANCE_SHEET' },
    { code: 'REVENUE', nameAr: 'الإيرادات', class: 'REVENUE', normalBalance: 'CREDIT', statementSection: 'INCOME_STATEMENT' },
    { code: 'EXPENSE', nameAr: 'المصروفات', class: 'EXPENSE', normalBalance: 'DEBIT', statementSection: 'INCOME_STATEMENT' },
  ] as const;
  for (const accountType of accountTypes) {
    await prisma.accountType.upsert({ where: { code: accountType.code }, update: accountType, create: accountType });
  }
  await prisma.$transaction((tx) => applyDefaultChartTemplate(tx, company.id));
  for (const method of paymentMethodDefinitions) {
    await prisma.paymentMethod.upsert({ where: { code: method.code }, update: { ...method, isActive: true, scope: 'GLOBAL', companyId: null }, create: { ...method, scope: 'GLOBAL' } });
  }
  console.log('Development seed completed.');
} finally {
  await prisma.$disconnect();
}
