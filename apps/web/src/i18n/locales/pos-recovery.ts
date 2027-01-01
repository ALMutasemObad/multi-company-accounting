import { localizedCopyMap } from "../locale-definition";

export const arPosRecovery = {
  title: "استرجاع نتيجة البيع", unknown: "قد يكون البيع قد اكتمل فعلًا. تبقى السلة مقفلة حتى تصل نتيجة مؤكدة، فلا تنشئ بيعًا بديلًا.",
  check: "التحقق من نتيجة البيع", checking: "جارٍ التحقق من النتيجة…", pending: "جارٍ إرسال البيع…",
  confirmed: "أكد الخادم اكتمال محاولة البيع الأصلية.", historical: "هذه نتيجة التنفيذ الأصلية، وليست بيانًا بالحالة الحالية للمستندين بعد أي عكس لاحق.",
  rejected: "أكد الخادم رفض المحاولة دون إنشاء أثر مالي. لن يعاد إرسال البيع تلقائيًا.", review: "مراجعة السلة وتعديلها", reviewHelp: "راجع البيانات قبل تأكيد بيع جديد. تبقى السلة الحالية كما هي؛ لا تستعاد البنود بعد إعادة تحميل الصفحة.",
  expired: "انتهت مهلة إعادة إرسال هذه العملية. التحقق يعرض النتيجة إن وُجدت ولا يغيّر شيئًا؛ وعدم ظهور نتيجة لا يعني أن البيع فشل. راجع المسؤول إذا لم تظهر نتيجة.",
  clock: "وقت الجهاز غير معتبر. يبقى القفل؛ التحقق يقرأ نتيجة الخادم ولا يعيد إرسال البيع.",
  storage: "تعذر التحقق من بيانات استرجاع البيع في هذا المتصفح، فتوقف البيع مؤقتًا. لا تحذف بيانات الموقع لتجاوز التوقف؛ راجع المسؤول.",
  coordination: "تعذر تأمين المحاولة بين تبويبات المتصفح. لم يُسمح ببدء بيع؛ استخدم متصفحًا يدعم التنسيق الآمن.",
  permission: "يلزم سياق مستخدم ونشاط مصرح لهما لإظهار نتيجة البيع. تغيير السياق لا يحسم المحاولة السابقة.",
  invoice: "الفاتورة", receipt: "سند القبض", total: "الإجمالي", newSale: "بيع جديد", fullDetails: "التفاصيل الكاملة", initializing: "جارٍ فحص علامة الاسترجاع…",
} as const;
export type PosRecoveryDictionary = { [K in keyof typeof arPosRecovery]: string };
export const enPosRecovery: PosRecoveryDictionary = {
  title: "Recover sale outcome", unknown: "The sale may already be complete. The basket stays locked until a confirmed result arrives, so do not create a replacement sale.",
  check: "Check sale outcome", checking: "Checking the outcome…", pending: "Sending the sale…",
  confirmed: "The server confirmed completion of the original sale attempt.", historical: "This is the original command outcome, not the current status of documents after any later reversal.",
  rejected: "The server confirmed this attempt was rejected without creating a financial effect. The sale will not be sent again automatically.", review: "Review and edit cart", reviewHelp: "Review the details before confirming a new sale. Your current cart is kept; items are not restored after a page reload.",
  expired: "The time allowed to resend this sale has passed. Checking only shows the result if there is one and changes nothing; no result appearing does not mean the sale failed. Ask an administrator if no result appears.",
  clock: "The device clock is invalid. The lock remains; checking reads the server result without resending the sale.",
  storage: "The sale recovery details in this browser could not be verified, so selling is paused. Do not clear site data to bypass the pause; ask an administrator.",
  coordination: "This browser cannot safely coordinate attempts across tabs. A sale cannot start; use a browser with safe coordination support.",
  permission: "An authorized user and company context is required to show the result. Switching context does not resolve the earlier attempt.",
  invoice: "Invoice", receipt: "Receipt", total: "Total", newSale: "New sale", fullDetails: "Full details", initializing: "Checking the recovery marker…",
};
export const hiPosRecovery: PosRecoveryDictionary = {
  title: "बिक्री का परिणाम प्राप्त करें", unknown: "बिक्री पहले ही पूरी हो चुकी हो सकती है। पुष्ट परिणाम आने तक टोकरी बंद रहेगी, इसलिए नई बिक्री न बनाएँ।",
  check: "बिक्री का परिणाम जाँचें", checking: "परिणाम जाँचा जा रहा है…", pending: "बिक्री भेजी जा रही है…",
  confirmed: "सर्वर ने मूल बिक्री प्रयास पूरा होने की पुष्टि की।", historical: "यह मूल आदेश का परिणाम है, बाद में हुए रिवर्सल के बाद दस्तावेज़ों की वर्तमान स्थिति नहीं।",
  rejected: "सर्वर ने पुष्टि की कि प्रयास बिना वित्तीय प्रभाव के अस्वीकार हुआ। बिक्री अपने आप दोबारा नहीं भेजी जाएगी।", review: "कार्ट की समीक्षा और बदलाव करें", reviewHelp: "नई बिक्री की पुष्टि से पहले विवरण जाँचें। मौजूदा कार्ट रहेगा; पेज दोबारा लोड करने पर आइटम वापस नहीं आते।",
  expired: "इस बिक्री को फिर भेजने का समय बीत गया है। जाँच केवल परिणाम दिखाती है यदि हो और कुछ नहीं बदलती; परिणाम न दिखना बिक्री विफल होने का अर्थ नहीं है। परिणाम न आए तो प्रशासक से संपर्क करें।",
  clock: "डिवाइस का समय मान्य नहीं है। कार्ट बंद रहेगा; जाँच बिक्री दोबारा भेजे बिना सर्वर का परिणाम पढ़ती है।",
  storage: "इस ब्राउज़र में बिक्री पुनर्प्राप्ति विवरण सत्यापित नहीं हो सका, इसलिए बिक्री अस्थायी रूप से रुकी है। इस रोक को हटाने के लिए साइट डेटा न मिटाएँ; प्रशासक से संपर्क करें।",
  coordination: "यह ब्राउज़र अलग टैब में प्रयासों का सुरक्षित समन्वय नहीं कर सकता। बिक्री शुरू नहीं हो सकती; समर्थित ब्राउज़र उपयोग करें।",
  permission: "परिणाम दिखाने के लिए अधिकृत उपयोगकर्ता और कंपनी आवश्यक हैं। संदर्भ बदलने से पिछला प्रयास हल नहीं होता।",
  invoice: "चालान", receipt: "रसीद", total: "कुल", newSale: "नई बिक्री", fullDetails: "पूरा विवरण", initializing: "पुनर्प्राप्ति संकेत जाँचा जा रहा है…",
};
export const urPosRecovery: PosRecoveryDictionary = {
  title: "فروخت کا نتیجہ حاصل کریں", unknown: "ممکن ہے فروخت پہلے ہی مکمل ہو چکی ہو۔ تصدیق شدہ نتیجہ آنے تک ٹوکری مقفل رہے گی، اس لیے متبادل فروخت نہ بنائیں۔",
  check: "فروخت کا نتیجہ دیکھیں", checking: "نتیجہ دیکھا جا رہا ہے…", pending: "فروخت بھیجی جا رہی ہے…",
  confirmed: "سرور نے اصل فروخت کی کوشش مکمل ہونے کی تصدیق کی۔", historical: "یہ اصل عمل کا نتیجہ ہے، بعد میں کسی ریورسل کے بعد دستاویزات کی موجودہ حالت نہیں۔",
  rejected: "سرور نے تصدیق کی کہ کوشش کسی مالی اثر کے بغیر مسترد ہوئی۔ فروخت خود بخود دوبارہ نہیں بھیجی جائے گی۔", review: "ٹوکری کا جائزہ لیں اور ترمیم کریں", reviewHelp: "نئی فروخت کی تصدیق سے پہلے تفصیل دیکھیں۔ موجودہ ٹوکری برقرار ہے؛ صفحہ دوبارہ لوڈ کرنے کے بعد اشیا بحال نہیں ہوتیں۔",
  expired: "اس فروخت کو دوبارہ بھیجنے کی مدت گزر گئی ہے۔ جانچ صرف نتیجہ دکھاتی ہے اگر ہو اور کچھ نہیں بدلتی؛ نتیجہ نظر نہ آنا فروخت کی ناکامی کا مطلب نہیں۔ نتیجہ نہ آئے تو منتظم سے رابطہ کریں۔",
  clock: "آلے کا وقت درست نہیں۔ تالا برقرار ہے؛ جانچ فروخت دوبارہ بھیجے بغیر سرور کا نتیجہ پڑھتی ہے۔",
  storage: "اس براؤزر میں فروخت کی بحالی کی تفصیلات کی تصدیق نہیں ہو سکی، اس لیے فروخت عارضی طور پر رک گئی ہے۔ اس رکاوٹ کو دور کرنے کے لیے سائٹ کا ڈیٹا نہ مٹائیں؛ منتظم سے رابطہ کریں۔",
  coordination: "یہ براؤزر ٹیبز کے درمیان کوششوں کو محفوظ طریقے سے منظم نہیں کر سکتا۔ فروخت شروع نہیں ہو سکتی؛ معاون براؤزر استعمال کریں۔",
  permission: "نتیجہ دکھانے کے لیے مجاز صارف اور کمپنی درکار ہیں۔ سیاق بدلنے سے پچھلی کوشش کا نتیجہ واضح نہیں ہوتا۔",
  invoice: "انوائس", receipt: "رسید", total: "کل", newSale: "نئی فروخت", fullDetails: "مکمل تفصیل", initializing: "بحالی کا نشان دیکھا جا رہا ہے…",
};
export const posRecoveryDictionaries = localizedCopyMap(
  { ar: arPosRecovery, en: enPosRecovery, hi: hiPosRecovery, ur: urPosRecovery },
  "ar",
);
