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
  leadWhatsapp: {
    title: { en: "{name} is interested in {title}", ar: "{name} مهتم بـ {title}" },
    body: { en: "They're opening WhatsApp to message you. The deal is saved in Walashy.", ar: "يفتح واتساب ليراسلك. الصفقة محفوظة في Walashy." },
  },
  leadCall: {
    title: { en: "{name} is interested in {title}", ar: "{name} مهتم بـ {title}" },
    body: { en: "They took your number to call you. The deal is saved in Walashy.", ar: "أخذ رقمك ليتصل بك. الصفقة محفوظة في Walashy." },
  },
  proposal: {
    title: { en: "{name} proposed {amount}", ar: "اقترح {name} سعر {amount}" },
    body: { en: "For {title}. Accept, decline or answer with your price.", ar: "على {title}. اقبل أو ارفض أو رُدّ بسعرك." },
  },
  agreed: {
    title: { en: "Price agreed: {amount}", ar: "تم الاتفاق على السعر: {amount}" },
    body: { en: "{title}. Next: agree where and when to meet.", ar: "{title}. الخطوة التالية: اتفقا على مكان وموعد اللقاء." },
  },
  declined: {
    title: { en: "{name} declined {amount}", ar: "رفض {name} سعر {amount}" },
    body: { en: "For {title}. You can propose another price.", ar: "على {title}. يمكنك اقتراح سعر آخر." },
  },
  meetup: {
    title: { en: "Meetup suggested by {name}", ar: "اقترح {name} موعد لقاء" },
    body: { en: "{place} {when}", ar: "{place} {when}" },
  },
  reserved: {
    title: { en: "Reserved for you: {title}", ar: "محجوز لك: {title}" },
    body: { en: "{name} is holding it for you. Meet, check it and pay the seller directly.", ar: "{name} يحتفظ به لك. قابله وافحص الجهاز وادفع للبائع مباشرة." },
  },
  sellerConfirmed: {
    title: { en: "Did you receive {title}?", ar: "هل استلمت {title}؟" },
    body: { en: "{name} confirmed the handover. Confirm it too to complete the deal.", ar: "أكّد {name} التسليم. أكّده أنت أيضاً لإتمام الصفقة." },
  },
  buyerConfirmed: {
    title: { en: "{name} confirmed receiving {title}", ar: "أكّد {name} استلام {title}" },
    body: { en: "Confirm the handover to complete the deal.", ar: "أكّد التسليم لإتمام الصفقة." },
  },
  completed: {
    title: { en: "Deal completed: {title}", ar: "اكتملت الصفقة: {title}" },
    body: { en: "Your bill of sale is ready. Rate {name} to help others.", ar: "عقد البيع جاهز. قيّم {name} لتساعد غيرك." },
  },
  cancelled: {
    title: { en: "Deal cancelled: {title}", ar: "أُلغيت الصفقة: {title}" },
    body: { en: "{name} cancelled. {reason}", ar: "ألغى {name} الصفقة. {reason}" },
  },
  reviewed: {
    title: { en: "{name} rated you {rating} of 5", ar: "قيّمك {name} {rating} من 5" },
    body: { en: "For {title}.", ar: "على {title}." },
  },
  searchMatch: {
    title: { en: "New match: {title}", ar: "جديد يطابق بحثك: {title}" },
    body: { en: "{amount} in {city}. From your saved search “{label}”.", ar: "{amount} في {city}. من بحثك المحفوظ «{label}»." },
  },
  priceDrop: {
    title: { en: "Price drop: {title}", ar: "انخفض السعر: {title}" },
    body: { en: "Now {amount}, was {was}.", ar: "الآن {amount} بدلاً من {was}." },
  },
  expiring: {
    title: { en: "{title} expires in {days} days", ar: "ينتهي إعلان {title} خلال {days} أيام" },
    body: { en: "Renew it for free to keep it up.", ar: "جدّده مجاناً ليبقى معروضاً." },
  },
  expired: {
    title: { en: "{title} has expired", ar: "انتهى إعلان {title}" },
    body: { en: "Still selling? Renew it for free in one tap.", ar: "ما زلت تبيع؟ جدّده مجاناً بلمسة واحدة." },
  },
  listingRemoved: {
    title: { en: "Listing removed", ar: "تمت إزالة الإعلان" },
    body: { en: "{title} was removed by a moderator: {note}", ar: "أزال أحد المشرفين {title}: {note}" },
  },
  issueOpened: {
    title: { en: "A problem was reported on your deal: {title}", ar: "أُبلغ عن مشكلة في صفقتك: {title}" },
    body: { en: "Request #{ref}. Reply in the request so our team hears both sides.", ar: "الطلب رقم {ref}. رد في الطلب ليسمع فريقنا الطرفين." },
  },
  supportReply: {
    title: { en: "New reply on request #{ref}", ar: "رد جديد على الطلب رقم {ref}" },
    body: { en: "{who} replied. Open the request to read it.", ar: "رد {who}. افتح الطلب لقراءته." },
  },
  supportResolved: {
    title: { en: "Request #{ref} is resolved", ar: "تم حل الطلب رقم {ref}" },
    body: { en: "{note}", ar: "{note}" },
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
const SMS_TYPES = new Set(["deal.reserved", "deal.seller_confirmed"]);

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
  "Product not found.": "المنتج غير موجود.",
  "Signing in with a phone number isn't available right now. Use your e-mail instead.": "تسجيل الدخول برقم الجوال غير متاح حالياً. استخدم بريدك الإلكتروني.",
  "This picture is too narrow for a banner. Use one at least 800 pixels wide (1600×500 is ideal).": "الصورة ضيقة على البانر. استخدم صورة لا يقل عرضها عن ٨٠٠ بكسل (المثالي ١٦٠٠×٥٠٠).",
  // Deals, direct contact, seller tools
  "There aren't enough left for this deal. Ask the buyer to take fewer, or update your stock.": "لم تعد الكمية كافية لهذه الصفقة. اطلب من المشتري كمية أقل، أو حدّث المخزون.",
  "You've contacted many sellers today. Use chat, or try again tomorrow.": "تواصلت مع بائعين كثيرين اليوم. استخدم المحادثة، أو حاول غداً.",
  "You're sending prices too quickly. Wait a moment.": "ترسل الأسعار بسرعة كبيرة. انتظر لحظة.",
  "Prices can't be changed at this stage of the deal.": "لا يمكن تغيير السعر في هذه المرحلة من الصفقة.",
  "The seller doesn't have that many.": "لا يملك البائع هذه الكمية.",
  "This price is no longer open.": "هذا السعر لم يعد مطروحاً.",
  "Leave phone numbers out of the meeting place. Share contact details from the deal instead.": "لا تضع أرقام جوال في مكان اللقاء. شارك رقمك من زر المشاركة في الصفقة.",
  "Choose a time in the future.": "اختر وقتاً في المستقبل.",
  "This deal is closed.": "هذه الصفقة مغلقة.",
  "Only the seller can reserve it.": "الحجز للبائع فقط.",
  "This deal can't be reserved now.": "لا يمكن حجز هذه الصفقة الآن.",
  "Confirm the handover to continue.": "أكّد التسليم للمتابعة.",
  "You've already confirmed this deal, or it's closed.": "أكّدت هذه الصفقة من قبل، أو أنها مغلقة.",
  "The buyer ticks the checks at the handover.": "المشتري هو من يؤشر على قائمة الفحص عند الاستلام.",
  "Add a mobile number in your account first.": "أضف رقم جوال في حسابك أولاً.",
  "You can review once both of you have confirmed the deal.": "يمكنك التقييم بعد أن يؤكد الطرفان الصفقة.",
  "You've already reviewed this deal.": "قيّمت هذه الصفقة من قبل.",
  "The bill of sale is ready once both of you confirm the handover.": "يجهز عقد البيع بعد أن يؤكد الطرفان التسليم.",
  "Add the mobile number buyers should use.": "أضف رقم الجوال الذي سيتواصل عليه المشترون.",
  "Only live listings can be moved to the top.": "يمكن رفع الإعلانات المعروضة فقط.",
  "You can move a listing to the top once a day.": "يمكنك رفع الإعلان مرة واحدة في اليوم.",
  "That's more than you have left.": "هذا أكثر من الكمية المتبقية لديك.",
  "Too many requests. Try again later.": "طلبات كثيرة. حاول لاحقاً.",
  "Search for something first, then save it.": "ابحث عن شيء أولاً، ثم احفظ البحث.",
  "You can keep up to 20 saved searches. Delete one first.": "يمكنك حفظ ٢٠ بحثاً كحد أقصى. احذف واحداً أولاً.",
  "This seller prefers chat over WhatsApp.": "يفضّل هذا البائع المحادثة بدلاً من واتساب.",
  "This seller prefers chat over calls.": "يفضّل هذا البائع المحادثة بدلاً من الاتصال.",
  "Only the person who proposed a price can withdraw it.": "لا يسحب السعر إلا من اقترحه.",
  "The other person answers your proposal.": "الطرف الآخر هو من يرد على اقتراحك.",
  "The seller confirmed the handover. If something is wrong, report it to us.": "أكّد البائع التسليم. إن كان هناك خطأ، أبلغنا.",
  "This deal is already closed.": "هذه الصفقة مغلقة بالفعل.",
  // Support, warranty, IMEI, shop details, privacy and security
  "Finish or cancel your reserved deals before deleting your account.": "أكمل صفقاتك المحجوزة أو ألغها قبل حذف حسابك.",
  "This deal can't have a problem reported now. Contact support instead.": "لا يمكن الإبلاغ عن مشكلة في هذه الصفقة الآن. تواصل مع الدعم.",
  "There's already an open request for this deal.": "يوجد طلب مفتوح لهذه الصفقة بالفعل.",
  "Describe the problem in a sentence or two.": "صِف المشكلة في جملة أو جملتين.",
  "That warranty has already ended.": "انتهى هذا الضمان بالفعل.",
  "You can download your data 5 times a day. Try again tomorrow.": "يمكنك تنزيل بياناتك ٥ مرات يومياً. حاول غداً.",
  "Type DELETE to confirm.": "اكتب DELETE للتأكيد.",
  "Staff accounts are closed by an admin.": "حسابات الموظفين يغلقها المشرف العام.",
  "This IMEI isn't valid. Dial *#06# on the phone to see it: 15 digits.": "رقم IMEI غير صحيح. اطلب ‎*#06#‎ في الجوال لعرضه: ١٥ رقماً.",
  "Another seller has listed a phone with this IMEI. If it's yours, contact support.": "يوجد جوال بنفس رقم IMEI معروض من بائع آخر. إذا كان جوالك فتواصل مع الدعم.",
  "A commercial registration number is 10 digits.": "رقم السجل التجاري ١٠ أرقام.",
  "A VAT number is 15 digits, starting and ending with 3.": "الرقم الضريبي ١٥ رقماً يبدأ وينتهي بالرقم ٣.",
  "Too many requests today. Reply in one you already opened.": "طلبات كثيرة اليوم. رد في طلب فتحته من قبل.",
  "This request is closed. Open a new one if you still need help.": "هذا الطلب مغلق. افتح طلباً جديداً إذا كنت ما زلت تحتاج المساعدة.",
  "Staff can't add photos to a request.": "لا يمكن للموظفين إضافة صور إلى الطلب.",
  "A request can have up to 6 photos.": "يمكن إرفاق ٦ صور كحد أقصى بالطلب.",
  "Only the person who opened the request can close it.": "يمكن لصاحب الطلب فقط إغلاقه.",
  "This request is already resolved.": "تم حل هذا الطلب بالفعل.",
  "For your security, confirm it's you with a code first.": "لحماية حسابك، أكّد هويتك برمز أولاً.",
  "Add an e-mail address to your account first.": "أضف بريداً إلكترونياً إلى حسابك أولاً.",
  "That code isn't right. Check it and try again.": "الرمز غير صحيح. تحقّق منه وحاول مرة أخرى.",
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
