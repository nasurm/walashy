import type { Db } from "./db.js";
import { enqueue } from "./jobs.js";
import type { Locale } from "./text.js";

/**
 * Server-side strings in English and Arabic. API errors are written in English in code and
 * translated here when the request's language is Arabic; the stable `code` field never changes.
 * Notifications use keyed templates so each recipient gets their own language.
 */

type Template = { en: string; ar: string };

export const NOTIFY = {
  chat: { title: { en: "New message from {name}", ar: "رسالة جديدة من {name}" } },
  orderPaid: {
    title: { en: "New order: {title}", ar: "طلب جديد: {title}" },
    body: { en: "Paid. Ship or prepare it for pickup within {days} days.", ar: "تم الدفع. اشحنه أو جهّزه للاستلام خلال {days} أيام." },
  },
  orderConfirmed: {
    title: { en: "Payment confirmed", ar: "تم تأكيد الدفع" },
    body: { en: "Your order for {title} is paid. We'll tell you when it ships.", ar: "تم دفع طلبك لـ {title}. سنخبرك عند شحنه." },
  },
  paymentFailed: {
    title: { en: "Payment didn't go through", ar: "لم تكتمل عملية الدفع" },
    body: { en: "Nothing was charged and the items were released. You can try again.", ar: "لم يُخصم أي مبلغ وأُعيدت القطع للبيع. يمكنك المحاولة مرة أخرى." },
  },
  shipped: {
    title: { en: "Your order is on its way", ar: "طلبك في الطريق" },
    body: { en: "{title} has been sent. {note}", ar: "تم إرسال {title}. {note}" },
  },
  readyForPickup: {
    title: { en: "Ready for pickup", ar: "جاهز للاستلام" },
    body: { en: "{title} is ready. Arrange the pickup in chat. {note}", ar: "{title} جاهز. نسّق موعد الاستلام في المحادثة. {note}" },
  },
  completed: {
    title: { en: "Buyer confirmed delivery", ar: "أكد المشتري الاستلام" },
    body: { en: "Your payout of {amount} is scheduled.", ar: "تمت جدولة تحويل مبلغ {amount} لك." },
  },
  offerAccepted: {
    title: { en: "Your offer was accepted", ar: "تم قبول عرضك" },
    body: { en: "{title} for {amount} each. We're completing the payment now.", ar: "{title} بسعر {amount} للقطعة. نكمل عملية الدفع الآن." },
  },
  offerAutoAccepted: {
    title: { en: "Sold automatically", ar: "تم البيع تلقائياً" },
    body: { en: "Your rule accepted an offer of {amount} each for {title}.", ar: "قبلت قاعدتك عرضاً بسعر {amount} للقطعة لـ {title}." },
  },
  offerMatch: {
    title: { en: "A buyer offered {amount}", ar: "عرض مشترٍ {amount}" },
    body: { en: "New offer for {title}. Review it to sell now.", ar: "عرض جديد على {title}. راجعه للبيع الآن." },
  },
  offerFailed: {
    title: { en: "Offer payment failed", ar: "فشل دفع العرض" },
    body: { en: "The seller accepted, but the payment couldn't be completed. Nothing was charged.", ar: "قبل البائع العرض لكن تعذّر إكمال الدفع. لم يُخصم أي مبلغ." },
  },
  refunded: {
    title: { en: "Refund issued", ar: "تم إصدار استرداد" },
    body: { en: "{amount} is on its way back to you.", ar: "مبلغ {amount} في طريقه إليك." },
  },
  listingRemoved: {
    title: { en: "Listing removed", ar: "تمت إزالة الإعلان" },
    body: { en: "{title} was removed by a moderator: {note}", ar: "أزال أحد المشرفين {title}: {note}" },
  },
  aiDone: {
    title: { en: "Your draft is ready to check", ar: "مسودتك جاهزة للمراجعة" },
    body: { en: "We read the details from your screenshot. Confirm them before publishing.", ar: "قرأنا التفاصيل من لقطة الشاشة. أكّدها قبل النشر." },
  },
} satisfies Record<string, Record<string, Template>>;

const fill = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? "")).trim();

// Only events a person must act on soon also go out by SMS; everything else stays in-app.
const SMS_TYPES = new Set(["order.paid", "offer.auto_accepted", "offer.accepted"]);

/** Inserts a notification in the recipient's language (resolved in the database). */
export async function notify(
  db: Db,
  userId: string,
  type: string,
  tpl: { title: Template; body?: Template },
  vars: Record<string, string | number>,
  link: string | null,
) {
  await db.query("SELECT app_notify_i18n($1, $2, $3, $4, $5, $6, $7)", [
    userId,
    type,
    fill(tpl.title.en, vars),
    tpl.body ? fill(tpl.body.en, vars) : "",
    fill(tpl.title.ar, vars),
    tpl.body ? fill(tpl.body.ar, vars) : "",
    link,
  ]);
  if (SMS_TYPES.has(type)) {
    await enqueue(db, "notify.sms", {
      userId,
      en: `Walashy: ${fill(tpl.title.en, vars)}`,
      ar: `Walashy: ${fill(tpl.title.ar, vars)}`,
    });
  }
}

export function formatMoney(cents: number, currency: string, locale: Locale = "en") {
  return new Intl.NumberFormat(locale === "ar" ? "ar-SA-u-nu-latn" : "en", { style: "currency", currency }).format(cents / 100);
}

// --- API error messages (English source → Arabic) ---
const AR: Record<string, string> = {
  "Sign in to continue.": "سجّل الدخول للمتابعة.",
  "You don't have access to this.": "لا تملك صلاحية الوصول إلى هذا.",
  "Not found.": "غير موجود.",
  "Too many attempts. Try again later.": "محاولات كثيرة. حاول لاحقاً.",
  "Enter a valid mobile number, including the country code.": "أدخل رقم جوال صحيحاً مع رمز الدولة.",
  "Too many codes requested. Wait a few minutes and try again.": "طلبت رموزاً كثيرة. انتظر بضع دقائق ثم حاول مجدداً.",
  "Too many attempts. Request a new code later.": "محاولات كثيرة. اطلب رمزاً جديداً لاحقاً.",
  "Enter the code from the text message.": "أدخل الرمز الموجود في الرسالة النصية.",
  "This code has expired or was tried too many times. Request a new code.": "انتهت صلاحية هذا الرمز أو جُرّب مرات كثيرة. اطلب رمزاً جديداً.",
  "That code isn't right. Check the text message and try again.": "الرمز غير صحيح. تحقق من الرسالة وحاول مجدداً.",
  "This code was already used. Request a new code.": "استُخدم هذا الرمز من قبل. اطلب رمزاً جديداً.",
  "This account is suspended. Contact support.": "هذا الحساب موقوف. تواصل مع الدعم.",
  "Your authenticator is already set up.": "تطبيق المصادقة مُعدّ مسبقاً.",
  "Enter the 6-digit code.": "أدخل الرمز المكوّن من 6 أرقام.",
  "Too many attempts. Wait 15 minutes.": "محاولات كثيرة. انتظر 15 دقيقة.",
  "Set up your authenticator first.": "أعدّ تطبيق المصادقة أولاً.",
  "That code isn't right.": "الرمز غير صحيح.",
  "This area is for Walashy staff.": "هذه المنطقة مخصصة لفريق Walashy.",
  "Verify with your authenticator app to continue.": "تحقّق باستخدام تطبيق المصادقة للمتابعة.",
  "Listing not found.": "الإعلان غير موجود.",
  "Brand, model and storage can't change after publishing. Create a new listing instead.":
    "لا يمكن تغيير العلامة التجارية والطراز وسعة التخزين بعد النشر. أنشئ إعلاناً جديداً بدلاً من ذلك.",
  "Don't include IMEI, serial numbers or contact details. Buyers never need them.":
    "لا تضف رقم IMEI أو الأرقام التسلسلية أو بيانات التواصل. المشترون لا يحتاجونها.",
  "Remove IMEI or serial numbers from the text. Buyers never need them.": "احذف رقم IMEI أو الأرقام التسلسلية من النص. المشترون لا يحتاجونها.",
  "Confirm the preview to publish.": "أكّد المعاينة للنشر.",
  "A few things are needed before publishing.": "بقيت أشياء قليلة قبل النشر.",
  "Only drafts can be deleted. Pause the listing instead.": "يمكن حذف المسودات فقط. أوقف الإعلان مؤقتاً بدلاً من ذلك.",
  "Set a minimum amount you'll receive per unit, and confirm the rule.": "حدّد أقل مبلغ تستلمه عن كل قطعة، وأكّد القاعدة.",
  "Confirm the rule to turn on automatic acceptance.": "أكّد القاعدة لتفعيل القبول التلقائي.",
  "Unknown photo step.": "خطوة صورة غير معروفة.",
  "A listing can have up to 20 photos.": "يمكن إضافة 20 صورة كحد أقصى للإعلان.",
  "Too many uploads. Try again in a while.": "رفعت ملفات كثيرة. حاول بعد قليل.",
  "Reading screenshots is switched off right now. Enter the details yourself; it only takes a minute.":
    "قراءة لقطات الشاشة متوقفة حالياً. أدخل التفاصيل بنفسك؛ لن يستغرق ذلك سوى دقيقة.",
  "You've reached today's limit for reading screenshots. Enter the details yourself instead.":
    "وصلت إلى الحد اليومي لقراءة لقطات الشاشة. أدخل التفاصيل بنفسك.",
  "Screenshots can only be read for drafts.": "تُقرأ لقطات الشاشة للمسودات فقط.",
  "Upload the image as a file.": "ارفع الصورة كملف.",
  "Upload one image file.": "ارفع ملف صورة واحداً.",
  "Choose an image to upload.": "اختر صورة لرفعها.",
  "This file isn't a supported image. Upload a JPEG, PNG or WebP photo.": "هذا الملف ليس صورة مدعومة. ارفع صورة JPEG أو PNG أو WebP.",
  "HEIC photos aren't supported yet. Choose JPEG or PNG (on iPhone: Settings → Camera → Formats → Most Compatible).":
    "صور HEIC غير مدعومة بعد. اختر JPEG أو PNG (على آيفون: الإعدادات ← الكاميرا ← التنسيقات ← الأكثر توافقاً).",
  "This image couldn't be read. It may be damaged; try taking the photo again.": "تعذّرت قراءة الصورة. قد تكون تالفة؛ التقطها مرة أخرى.",
  "This photo is too small. Use a photo at least 300 pixels on each side.": "الصورة صغيرة جداً. استخدم صورة لا يقل كل ضلع فيها عن 300 بكسل.",
  "This image couldn't be read. Try another screenshot.": "تعذّرت قراءة الصورة. جرّب لقطة شاشة أخرى.",
  "This listing isn't available.": "هذا الإعلان غير متاح.",
  "This is your own listing.": "هذا إعلانك.",
  "You're sending messages too quickly. Wait a moment.": "ترسل الرسائل بسرعة كبيرة. انتظر لحظة.",
  "The request body isn't valid JSON.": "محتوى الطلب غير صالح.",
  "Request blocked: unexpected origin.": "تم حظر الطلب: مصدر غير متوقع.",
  "Request blocked: missing origin.": "تم حظر الطلب: المصدر غير معروف.",
  "Something went wrong on our side. Try again.": "حدث خطأ من جهتنا. حاول مرة أخرى.",
  "That file is too large.": "الملف كبير جداً.",
  "Unsupported content type.": "نوع المحتوى غير مدعوم.",
  "Invalid request.": "طلب غير صالح.",
  "Only admins can change staff roles.": "يمكن للمسؤولين فقط تغيير أدوار الفريق.",
  "You can't change your own role or status.": "لا يمكنك تغيير دورك أو حالتك بنفسك.",
  "Already removed.": "تمت الإزالة مسبقاً.",
  "Only removed listings can be restored.": "يمكن استعادة الإعلانات المُزالة فقط.",
  "This report is already resolved.": "تمت معالجة هذا البلاغ مسبقاً.",
  "Only captured payments can be refunded.": "يمكن استرداد المدفوعات المُحصّلة فقط.",
  "Only available in the sandbox.": "متاح في وضع الاختبار فقط.",
  "Only captured payments can be disputed.": "يمكن الاعتراض على المدفوعات المُحصّلة فقط.",
  "Offer not found.": "العرض غير موجود.",
  "This offer is no longer available. It may have expired, been withdrawn or been accepted by someone else.":
    "هذا العرض لم يعد متاحاً. ربما انتهت صلاحيته أو سُحب أو قبله بائع آخر.",
  "A better offer just arrived. Review it before selling.": "وصل للتو عرض أفضل. راجعه قبل البيع.",
  "The offer changed. Review it again before selling.": "تغيّر العرض. راجعه مرة أخرى قبل البيع.",
  "Not enough stock left for this offer.": "لا توجد كمية كافية لهذا العرض.",
  "The buyer's payment authorization is no longer valid.": "لم يعد تفويض الدفع الخاص بالمشتري صالحاً.",
  "Each listing can appear only once in the cart.": "يمكن إضافة كل إعلان مرة واحدة فقط إلى السلة.",
  "All items must be in the same currency.": "يجب أن تكون كل القطع بالعملة نفسها.",
  "Missing Idempotency-Key header.": "طلب الدفع غير مكتمل. حدّث الصفحة وحاول مجدداً.",
  "Add a delivery address.": "أضف عنوان التوصيل.",
  "This checkout key was already used for a different cart.": "تغيّرت السلة. حدّث الصفحة وحاول مجدداً.",
  "This checkout is still being prepared. Try again in a moment.": "ما زلنا نجهّز طلبك. حاول بعد لحظة.",
  "Too many checkout attempts. Try again later.": "محاولات دفع كثيرة. حاول لاحقاً.",
  "Some items can't be bought as requested.": "لا يمكن شراء بعض القطع كما طلبت.",
  "Payments are unavailable right now. Nothing was charged; try again shortly.": "الدفع غير متاح حالياً. لم يُخصم أي مبلغ؛ حاول بعد قليل.",
  "Add the city where you can pick up.": "أضف المدينة التي يمكنك الاستلام منها.",
  "Too many offers in a short time. Try again later.": "قدّمت عروضاً كثيرة في وقت قصير. حاول لاحقاً.",
  "You can't make an offer on your own listing.": "لا يمكنك تقديم عرض على إعلانك.",
  "Product not found.": "المنتج غير موجود.",
  "Payments are unavailable right now. Your offer wasn't placed.": "الدفع غير متاح حالياً. لم يُقدَّم عرضك.",
  "This offer can't be withdrawn now.": "لا يمكن سحب هذا العرض الآن.",
  "Confirm the sale to continue.": "أكّد البيع للمتابعة.",
  "Only paid orders can be marked as sent or ready.": "يمكن تحديد الطلبات المدفوعة فقط كمُرسلة أو جاهزة.",
  "This order can't be confirmed now.": "لا يمكن تأكيد هذا الطلب الآن.",
  "You can review items from completed orders only.": "يمكنك تقييم القطع من الطلبات المكتملة فقط.",
  "You've already reviewed this item.": "قيّمت هذه القطعة من قبل.",
  "Choose what the offer is for.": "اختر المنتج الذي تقدّم عليه العرض.",
};

const AR_PATTERNS: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^Unknown field: (.+)$/, (m) => `حقل غير معروف: ${m[1]}`],
  [/^This listing is already (\w+)\.$/, (m) => `هذا الإعلان بالفعل ${m[1]}.`],
  [/^This listing is (\w+)\.$/, (m) => `حالة هذا الإعلان: ${m[1]}.`],
  [/^(\d+) unit\(s\) are already sold or reserved; quantity can't go below that\.$/, (m) => `${m[1]} قطعة مباعة أو محجوزة؛ لا يمكن أن تقل الكمية عن ذلك.`],
  [/^Images must be under (\d+) MB\.$/, (m) => `يجب أن يكون حجم الصورة أقل من ${m[1]} ميغابايت.`],
];

export function translateError(message: string, locale: Locale): string {
  if (locale !== "ar") return message;
  if (AR[message]) return AR[message];
  for (const [re, fn] of AR_PATTERNS) {
    const m = message.match(re);
    if (m) return fn(m);
  }
  return message;
}

export function registerTranslations(entries: Record<string, string>, patterns: typeof AR_PATTERNS = []) {
  Object.assign(AR, entries);
  AR_PATTERNS.push(...patterns);
}
