# فهرس التوثيق

هذا الفهرس يضم ما يحتاجه من يطور النظام أو يشغله **اليوم**. سجلات التسليم والموجات
وأدلة الإصدارات واللقطات القديمة أُرشفت ولم تُحذف؛ تجدها كاملة في الفرع
[`archive/docs-2026-12-14`](https://github.com/ALMutasemObad/multi-company-accounting/tree/archive/docs-2026-12-14/docs)
وفي تاريخ Git.

## ابدأ من هنا

- [README الرئيسي](../README.md): القدرات، والتشغيل المحلي، وبوابات التحقق.
- [حالة النظام والخطوات التالية](CURRENT_STATE_AND_NEXT_STEPS_AR.md).
- [تعليمات الوكلاء والمطورين الإلزامية](../AGENTS.md).

## المعمارية

- [فهرس الحوكمة المعمارية](architecture/README.md): الـADRs والسياسات وحدود السياقات.
- [ضوابط المعمارية](architecture/ARCHITECTURE_GUARDRAILS_AR.md) و[خريطة السياقات](architecture/BOUNDED_CONTEXT_MAP_AR.md).
- [قائمة مراجعة التغيير](architecture/CHANGE_REVIEW_CHECKLIST_AR.md).
- [تدقيق DDD والأحداث](ARCHITECTURE_AUDIT_DDD_EVENT_DRIVEN_AR.md).

## المنتج والواجهة

- [خارطة استكمال النظام](roadmap/system-completion-roadmap.md): المرجع الواحد للموجات وحالتها والثغرات المتبقية.
- [خارطة المنتج](product-roadmap.md): العملات واللغات والتسجيل.
- [تعدد اللغات](localization.md).
- [سياسة محتوى الواجهة والتجاوب](UI_CONTENT_RESPONSIVE_POLICY_AR.md).
- [الفحص البصري](visual-qa.md).

## التشغيل والبيئات

- [تصنيف البيئات](ENVIRONMENT_CLASSIFICATION_AR.md).
- [النشر على iFastNet/cPanel](ifastnet-cpanel-deployment.md).
- [دليل التشغيل](production-operations.md) و[المرونة التشغيلية](operational-resilience.md).
- [النسخ الاحتياطي والتعافي من الكوارث](production-disaster-recovery.md).
- [إجراءات التشغيل](operations/).
- [الإشعارات الأمنية للتبعيات](security-advisories.md).

## سياسة التوثيق

- يوثَّق **القرار** (ADR أو سياسة) و**طريقة التشغيل**. لا تضاف إلى `docs/` سجلات
  تسليم أو "موجات" أو أدلة تشغيل CI؛ مكانها وصف طلب الدمج (PR) وسجلات Actions.
- يُحدَّث المستند في الـPR نفسه الذي يغير السلوك الموصوف فيه.
- اللقطات والملفات المولدة لا تُحفظ في المستودع.
