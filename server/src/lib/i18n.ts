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
  offerAcceptedPay: {
    title: { en: "Your offer was accepted: pay to confirm", ar: "تم قبول عرضك: ادفع لتأكيده" },
    body: {
      en: "{title} for {amount} each. It's held for you for {hours} hours; pay before then to get it.",
      ar: "{title} بسعر {amount} للقطعة. محجوز لك {hours} ساعة؛ ادفع قبل انتهائها لتحصل عليه.",
    },
  },
  offerPaymentLapsed: {
    title: { en: "Offer not paid in time", ar: "لم يُدفع العرض في الوقت المحدد" },
    body: { en: "The hold on {title} ended without payment, so it's back on sale. Nothing was charged.", ar: "انتهى حجز {title} دون دفع، فعاد للبيع. لم يُخصم أي مبلغ." },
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
  issueOpened: {
    title: { en: "Buyer reported a problem: {title}", ar: "أبلغ المشتري عن مشكلة: {title}" },
    body: { en: "Request #{ref}. Reply in the request; the payout waits until it's settled.", ar: "الطلب رقم {ref}. رد في الطلب؛ يُؤجَّل التحويل حتى تُحل المشكلة." },
  },
  supportReply: {
    title: { en: "New reply on request #{ref}", ar: "رد جديد على الطلب رقم {ref}" },
    body: { en: "{who} replied. Open the request to read it.", ar: "رد {who}. افتح الطلب لقراءته." },
  },
  supportResolved: {
    title: { en: "Request #{ref} is resolved", ar: "تم حل الطلب رقم {ref}" },
    body: { en: "{note}", ar: "{note}" },
  },
  trackingAdded: {
    title: { en: "Tracking for {title}", ar: "تتبّع شحنة {title}" },
    body: { en: "{carrier}: {number}. Open the order to follow it.", ar: "{carrier}: {number}. افتح الطلب لتتبّعه." },
  },
  confirmReminder: {
    title: { en: "Got your order? Confirm it", ar: "استلمت طلبك؟ أكّد الاستلام" },
    body: {
      en: "{title} completes automatically in {days} days. Report a problem before then if something is wrong.",
      ar: "سيكتمل {title} تلقائياً بعد {days} أيام. أبلغ عن أي مشكلة قبل ذلك.",
    },
  },
  orderAutoCompleted: {
    title: { en: "Order completed", ar: "اكتمل الطلب" },
    body: { en: "{title} completed automatically. Thanks for buying on Walashy.", ar: "اكتمل {title} تلقائياً. شكراً لشرائك عبر Walashy." },
  },
  orderCancelledLate: {
    title: { en: "Order cancelled: not sent in time", ar: "أُلغي الطلب: لم يُرسل في الوقت المحدد" },
    body: { en: "The buyer cancelled {title} because it wasn't sent in time, and was refunded.", ar: "ألغى المشتري {title} لأنه لم يُرسل في الوقت المحدد، وتم رد المبلغ له." },
  },
  aiDone: {
    title: { en: "Your draft is ready to check", ar: "مسودتك جاهزة للمراجعة" },
    body: { en: "We read the details from your screenshot. Confirm them before publishing.", ar: "قرأنا التفاصيل من لقطة الشاشة. أكّدها قبل النشر." },
  },
  securityEmailChanged: {
    title: { en: "Your sign-in e-mail was changed", ar: "تم تغيير بريد تسجيل الدخول" },
    body: { en: "If this wasn't you, contact support right away.", ar: "إذا لم تقم بذلك فتواصل مع الدعم فوراً." },
  },
  securityPhoneChanged: {
    title: { en: "Your mobile number was changed", ar: "تم تغيير رقم الجوال" },
    body: { en: "If this wasn't you, contact support right away.", ar: "إذا لم تقم بذلك فتواصل مع الدعم فوراً." },
  },
  securityPayoutChanged: {
    title: { en: "Your payout account was changed", ar: "تم تغيير حساب التحويل" },
    body: {
      en: "Payouts wait 72 hours after a change. If this wasn't you, contact support right away.",
      ar: "تنتظر التحويلات ٧٢ ساعة بعد أي تغيير. إذا لم تقم بذلك فتواصل مع الدعم فوراً.",
    },
  },
} satisfies Record<string, Record<string, Template>>;

/** An amount inside a notification. Formatted per copy: the riyal sign in the app, a text code in SMS. */
export type MoneyVar = { cents: number; currency: string };
export const moneyVar = (cents: number, currency: string): MoneyVar => ({ cents, currency });
type Vars = Record<string, string | number | MoneyVar>;

const fill = (s: string, vars: Vars, locale: Locale, where: "app" | "text") =>
  s.replace(/\{(\w+)\}/g, (_, k) => {
    const v = vars[k];
    return v == null ? "" : typeof v === "object" ? formatMoney(v.cents, v.currency, locale, where) : String(v);
  }).trim();

// Only events a person must act on soon also go out by SMS; everything else stays in-app.
const SMS_TYPES = new Set(["order.paid", "offer.auto_accepted", "offer.accepted"]);

/** Inserts a notification in the recipient's language (resolved in the database). */
export async function notify(
  db: Db,
  userId: string,
  type: string,
  tpl: { title: Template; body?: Template },
  vars: Vars,
  link: string | null,
) {
  await db.query("SELECT app_notify_i18n($1, $2, $3, $4, $5, $6, $7)", [
    userId,
    type,
    fill(tpl.title.en, vars, "en", "app"),
    tpl.body ? fill(tpl.body.en, vars, "en", "app") : "",
    fill(tpl.title.ar, vars, "ar", "app"),
    tpl.body ? fill(tpl.body.ar, vars, "ar", "app") : "",
    link,
  ]);
  if (SMS_TYPES.has(type)) {
    await enqueue(db, "notify.sms", {
      userId,
      en: `Walashy: ${fill(tpl.title.en, vars, "en", "text")}`,
      ar: `Walashy: ${fill(tpl.title.ar, vars, "ar", "text")}`,
    });
  }
}

/**
 * Formats an amount. In the app ("app") Saudi riyals use the official riyal sign (U+20C1), which the web app's
 * bundled font draws, to the left of the number as SAMA requires. In SMS, e-mail and server-rendered pages
 * ("text") the sign may not render, so the text forms "SAR 1,599" / "1,599 ر.س" are used instead.
 */
export function formatMoney(cents: number, currency: string, locale: Locale = "en", where: "app" | "text" = "text") {
  const whole = cents % 100 === 0;
  const tag = locale === "ar" ? "ar-SA-u-nu-latn" : "en";
  if (currency !== "SAR") return new Intl.NumberFormat(tag, { style: "currency", currency, maximumFractionDigits: whole ? 0 : 2 }).format(cents / 100);
  const n = new Intl.NumberFormat("en", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(cents / 100);
  if (where === "app") return `\u2066\u20c1\u00a0${n}\u2069`;
  return locale === "ar" ? `${n} ر.س` : `SAR ${n}`;
}

// --- API error messages (English source → Arabic) ---
const AR: Record<string, string> = {
  "Sign in to continue.": "سجّل الدخول للمتابعة.",
  "The start of the range must be before its end.": "يجب أن تكون بداية الفترة قبل نهايتها.",
  "Choose a range of three years or less.": "اختر فترة لا تزيد على ثلاث سنوات.",
  "You don't have access to this.": "لا تملك صلاحية الوصول إلى هذا.",
  "Not found.": "غير موجود.",
  "Phones can't be listed right now.": "لا يمكن عرض الجوالات للبيع حالياً.",
  "Laptops can't be listed right now.": "لا يمكن عرض اللابتوبات للبيع حالياً.",
  "Categories can be renamed, reordered, shown or hidden.": "يمكن إعادة تسمية الفئات وترتيبها وإظهارها أو إخفاؤها فقط.",
  "Too many attempts. Try again later.": "محاولات كثيرة. حاول لاحقاً.",
  "Enter a valid mobile number, including the country code.": "أدخل رقم جوال صحيحاً مع رمز الدولة.",
  "Too many codes requested. Wait a few minutes and try again.": "طلبت رموزاً كثيرة. انتظر بضع دقائق ثم حاول مجدداً.",
  "Too many attempts. Request a new code later.": "محاولات كثيرة. اطلب رمزاً جديداً لاحقاً.",
  "Enter the code from the text message.": "أدخل الرمز الموجود في الرسالة النصية.",
  "This code has expired or was tried too many times. Request a new code.": "انتهت صلاحية هذا الرمز أو جُرّب مرات كثيرة. اطلب رمزاً جديداً.",
  "That code isn't right. Check the text message and try again.": "الرمز غير صحيح. تحقق من الرسالة وحاول مجدداً.",
  "This code was already used. Request a new code.": "استُخدم هذا الرمز من قبل. اطلب رمزاً جديداً.",
  "Enter a valid e-mail address.": "أدخل بريداً إلكترونياً صحيحاً.",
  "Enter the code from the e-mail.": "أدخل الرمز الموجود في البريد الإلكتروني.",
  "That code isn't right. Check the e-mail and try again.": "الرمز غير صحيح. تحقق من البريد الإلكتروني وحاول مجدداً.",
  "We couldn't send the e-mail right now. Try again in a minute.": "تعذّر إرسال البريد الإلكتروني الآن. حاول مجدداً بعد دقيقة.",
  "Use a name of 2 to 40 characters.": "استخدم اسماً من 2 إلى 40 حرفاً.",
  "Leave contact details out of your name. Buyers and sellers talk in Walashy chat.": "لا تضع بيانات تواصل في اسمك. يتواصل البائعون والمشترون عبر محادثة Walashy.",
  "Choose your city from the list.": "اختر مدينتك من القائمة.",
  "Enter the recipient's first and last name.": "أدخل الاسم الأول واسم العائلة للمستلم.",
  "Enter the district (neighbourhood).": "أدخل اسم الحي.",
  "Enter the street name.": "أدخل اسم الشارع.",
  "The building number has 4 digits. It's on the blue plate on the building.": "رقم المبنى من 4 أرقام، وتجده على اللوحة الزرقاء على المبنى.",
  "The postal code has 5 digits.": "الرمز البريدي من 5 أرقام.",
  "The additional number has 4 digits.": "الرقم الإضافي من 4 أرقام.",
  "The short address is 4 letters and 4 numbers, like RRRD2929.": "العنوان المختصر 4 أحرف و4 أرقام، مثل RRRD2929.",
  "Leave phone numbers and e-mail addresses out of the address.": "لا تضع أرقام جوال أو بريداً إلكترونياً في العنوان.",
  "Enter the account holder's full name, as the bank has it.": "أدخل الاسم الكامل لصاحب الحساب كما هو مسجّل في البنك.",
  "A Saudi IBAN starts with SA and has 24 characters.": "يبدأ الآيبان السعودي بـ SA ويتكوّن من 24 خانة.",
  "This IBAN doesn't add up. Check each digit against your bank app.": "هذا الآيبان غير صحيح. طابِق كل رقم مع تطبيق بنكك.",
  "This e-mail is already linked to another Walashy account.": "هذا البريد مرتبط بحساب آخر في Walashy.",
  "This e-mail is already on your account.": "هذا البريد مضاف إلى حسابك مسبقاً.",
  "This number is already linked to another Walashy account.": "هذا الرقم مرتبط بحساب آخر في Walashy.",
  "This number is already on your account.": "هذا الرقم مضاف إلى حسابك مسبقاً.",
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
  "Add a mobile number for the payment page, then try again.": "أضف رقم جوال لصفحة الدفع ثم حاول مرة أخرى.",
  "Signing in with a phone number isn't available right now. Use your e-mail instead.": "تسجيل الدخول برقم الجوال غير متاح حالياً. استخدم بريدك الإلكتروني.",
  "The payment page is being prepared. Try again in a moment.": "نجهّز صفحة الدفع. حاول بعد لحظات.",
  "This order can't be paid anymore.": "لم يعد بالإمكان دفع هذا الطلب.",
  "This picture is too narrow for a banner. Use one at least 800 pixels wide (1600×500 is ideal).": "الصورة ضيقة على البانر. استخدم صورة لا يقل عرضها عن ٨٠٠ بكسل (المثالي ١٦٠٠×٥٠٠).",
  "Refunds are settled by the payment provider automatically.": "تُسوّى المبالغ المستردة تلقائياً عبر مزوّد الدفع.",
  "This refund is already settled.": "تمت تسوية هذا الاسترداد مسبقاً.",
  "This seller hasn't added bank details yet. Ask them to add an IBAN in their account.": "لم يُضف هذا البائع بياناته البنكية بعد. اطلب منه إضافة رقم الآيبان في حسابه.",
  "Payouts are sent by the payment provider automatically.": "تُرسَل المستحقات تلقائياً عبر مزوّد الدفع.",
  "Only pending payouts for completed orders can be marked paid.": "يمكن تأكيد تحويل المستحقات المعلّقة للطلبات المكتملة فقط.",
  "This offer can't be withdrawn now.": "لا يمكن سحب هذا العرض الآن.",
  "Confirm the sale to continue.": "أكّد البيع للمتابعة.",
  "Only paid orders can be marked as sent or ready.": "يمكن تحديد الطلبات المدفوعة فقط كمُرسلة أو جاهزة.",
  "This order can't be confirmed now.": "لا يمكن تأكيد هذا الطلب الآن.",
  "You can review items from completed orders only.": "يمكنك تقييم القطع من الطلبات المكتملة فقط.",
  "You've already reviewed this item.": "قيّمت هذه القطعة من قبل.",
  "Choose what the offer is for.": "اختر المنتج الذي تقدّم عليه العرض.",
  "Describe the problem in a sentence or two.": "صِف المشكلة في جملة أو جملتين.",
  "That warranty has already ended.": "انتهى هذا الضمان بالفعل.",
  "You can download your data 5 times a day. Try again tomorrow.": "يمكنك تنزيل بياناتك ٥ مرات يومياً. حاول غداً.",
  "Type DELETE to confirm.": "اكتب DELETE للتأكيد.",
  "Staff accounts are closed by an admin.": "حسابات الموظفين يغلقها المشرف العام.",
  "Finish your open orders and payouts before deleting your account.": "أكمل طلباتك وتحويلاتك المفتوحة قبل حذف حسابك.",
  "Check the tracking number: letters and digits only.": "تحقّق من رقم التتبّع: حروف وأرقام فقط.",
  "Tracking can be added only to delivery orders that haven't completed.": "يمكن إضافة التتبّع لطلبات التوصيل غير المكتملة فقط.",
  "This IMEI isn't valid. Dial *#06# on the phone to see it: 15 digits.": "رقم IMEI غير صحيح. اطلب ‎*#06#‎ في الجوال لعرضه: ١٥ رقماً.",
  "Another seller has listed a phone with this IMEI. If it's yours, contact support.": "يوجد جوال بنفس رقم IMEI معروض من بائع آخر. إذا كان جوالك فتواصل مع الدعم.",
  "A commercial registration number is 10 digits.": "رقم السجل التجاري ١٠ أرقام.",
  "A VAT number is 15 digits, starting and ending with 3.": "الرقم الضريبي ١٥ رقماً يبدأ وينتهي بالرقم ٣.",
  "This order can't be cancelled now. If it hasn't arrived, report a problem instead.": "لا يمكن إلغاء هذا الطلب الآن. إذا لم يصل فأبلغ عن مشكلة.",
  "Too many requests today. Reply in one you already opened.": "طلبات كثيرة اليوم. رد في طلب فتحته من قبل.",
  "This order can't have a problem reported now. Contact support instead.": "لا يمكن الإبلاغ عن مشكلة في هذا الطلب الآن. تواصل مع الدعم.",
  "This order has already been sent.": "تم إرسال هذا الطلب بالفعل.",
  "There's already an open request for this order.": "يوجد طلب مفتوح لهذا الطلب بالفعل.",
  "This request is closed. Open a new one if you still need help.": "هذا الطلب مغلق. افتح طلباً جديداً إذا كنت ما زلت تحتاج المساعدة.",
  "Staff can't add photos to a request.": "لا يمكن للموظفين إضافة صور إلى الطلب.",
  "A request can have up to 6 photos.": "يمكن إرفاق ٦ صور كحد أقصى بالطلب.",
  "Only the person who opened the request can close it.": "يمكن لصاحب الطلب فقط إغلاقه.",
  "This request is already resolved.": "تم حل هذا الطلب بالفعل.",
  "For your security, confirm it's you with a code first.": "لحماية حسابك، أكّد هويتك برمز أولاً.",
  "Add an e-mail address to your account first.": "أضف بريداً إلكترونياً إلى حسابك أولاً.",
  "That code isn't right. Check it and try again.": "الرمز غير صحيح. تحقّق منه وحاول مرة أخرى.",
  "You have too many offers waiting for a seller. Withdraw one or wait until one is accepted or expires.":
    "لديك عروض كثيرة بانتظار البائعين. اسحب أحدها أو انتظر حتى يُقبل أحدها أو تنتهي مدته.",
  "An offer you won wasn't paid in time, so you can't make new offers for a few days. You can still buy at the listed price.":
    "لم تدفع قيمة عرض قُبل لك في الوقت المحدد، لذا لا يمكنك تقديم عروض جديدة لبضعة أيام. يمكنك الشراء بالسعر المعروض.",
  "Payouts to a new bank account wait 72 hours after the change.": "التحويل إلى حساب بنكي جديد ينتظر ٧٢ ساعة بعد التغيير.",
};

const AR_PATTERNS: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^Unknown field: (.+)$/, (m) => `حقل غير معروف: ${m[1]}`],
  [/^The (.+) comes in (.+)\. Choose one of these\.$/, (m) => `يتوفر ${m[1]} بالألوان: ${m[2]}. اختر أحدها.`],
  [/^Choose one of the colours the (.+) comes in\.$/, (m) => `اختر أحد الألوان التي يتوفر بها ${m[1]}.`],
  [/^This listing is already (\w+)\.$/, (m) => `هذا الإعلان بالفعل ${m[1]}.`],
  [/^This listing is (\w+)\.$/, (m) => `حالة هذا الإعلان: ${m[1]}.`],
  [/^(\d+) unit\(s\) are already sold or reserved; quantity can't go below that\.$/, (m) => `${m[1]} قطعة مباعة أو محجوزة؛ لا يمكن أن تقل الكمية عن ذلك.`],
  [/^Images must be under (\d+) MB\.$/, (m) => `يجب أن يكون حجم الصورة أقل من ${m[1]} ميغابايت.`],
  [/^An offer can be at most ([\d.,]+) (\w+) per unit for this phone\.$/, (m) => `الحد الأقصى للعرض على هذا الجوال ${m[1]} ${m[2]} للقطعة.`],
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
