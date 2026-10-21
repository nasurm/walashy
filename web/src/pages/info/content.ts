// The store's information pages (about, help, terms, privacy, returns, contact), English and Arabic side by side.
// Long-form text lives here rather than in messages.ts. Have the legal pages reviewed by a Saudi lawyer before launch.

/** Company details shown on the contact page and in the footer. Rows left empty are hidden, never shown as blanks. */
export const COMPANY = {
  nameEn: "Walashy",
  nameAr: "Walashy",
  // Confirm these mailboxes exist before going live.
  supportEmail: "support@walashy.com",
  privacyEmail: "privacy@walashy.com",
  // Required on Saudi e-commerce sites: fill in once issued, and the footer and contact page show them.
  commercialRegistration: "",
  vatNumber: "",
  address: { en: "", ar: "" },
  updated: "2026-10-14",
};

export type Bi = { en: string; ar: string };
export type Section = { h: Bi; p: Bi[] };
export type InfoPage = { title: Bi; intro: Bi; sections: Section[] };
export type Faq = { q: Bi; a: Bi };

const s = (en: string, ar: string): Bi => ({ en, ar });

export const ABOUT: InfoPage = {
  title: s("About Walashy", "عن Walashy"),
  intro: s(
    "Walashy is a Saudi marketplace for new and used phones. Shops and individuals list their phones, buyers compare them side by side, and the payment goes through Walashy so both sides are covered.",
    "Walashy سوق سعودي للجوالات الجديدة والمستعملة. تعرض المتاجر والأفراد جوالاتهم، ويقارن المشترون بينها جنباً إلى جنب، ويتم الدفع عبر Walashy ليكون الطرفان في أمان.",
  ),
  sections: [
    {
      h: s("Why we built it", "لماذا أنشأنا Walashy"),
      p: [
        s(
          "Buying a used phone usually means guessing: is the price fair, is the battery what they say, will the seller show up? We wanted one place where every listing says the same things the same way, where you can see the same model from several sellers, and where the money is safe until the phone arrives.",
          "شراء جوال مستعمل يعني غالباً التخمين: هل السعر مناسب؟ هل البطارية كما يقول البائع؟ هل سيحضر البائع أصلاً؟ أردنا مكاناً واحداً يعرض فيه كل إعلان المعلومات نفسها بالطريقة نفسها، وترى فيه الطراز نفسه من عدة بائعين، ويبقى فيه المال في أمان حتى يصل الجوال.",
        ),
      ],
    },
    {
      h: s("How it works", "كيف يعمل"),
      p: [
        s("Sellers list in a few minutes. They can read the specs from a screenshot of the phone's About screen; serial numbers and IMEI are hidden automatically.", "يعرض البائع جواله خلال دقائق، ويمكنه قراءة المواصفات من لقطة شاشة «حول الجهاز»، مع إخفاء الرقم التسلسلي ورقم IMEI تلقائياً."),
        s("Every listing has guided photos, a clear condition grade and the price new, so you can see what you save.", "لكل إعلان صور موجّهة وتقييم واضح للحالة وسعر الجهاز جديداً لتعرف كم توفّر."),
        s("Buyers pay through Walashy. The seller is paid after the buyer confirms the phone arrived as described.", "يدفع المشتري عبر Walashy، ويستلم البائع المبلغ بعد أن يؤكد المشتري وصول الجوال كما هو موصوف."),
        s("Chat stays inside Walashy. Phone numbers and e-mails typed in chat are hidden, so nobody has to share them.", "تبقى المحادثة داخل Walashy، وتُخفى أرقام الجوال والبريد الإلكتروني المكتوبة فيها، فلا يحتاج أحد لمشاركتها."),
      ],
    },
    {
      h: s("Made for Saudi Arabia", "صُمّم للسعودية"),
      p: [
        s("Arabic first, with English. Prices in riyals including VAT where the seller charges it, cities across the Kingdom, and pickup or delivery as each seller offers.", "بالعربية أولاً مع الإنجليزية، والأسعار بالريال، ومدن المملكة كلها، والاستلام أو التوصيل حسب ما يقدمه كل بائع."),
      ],
    },
  ],
};

export const TERMS: InfoPage = {
  title: s("Terms and conditions", "الشروط والأحكام"),
  intro: s(
    "These terms apply to everyone who uses Walashy. By creating an account, listing or buying, you agree to them. They are governed by the laws of the Kingdom of Saudi Arabia, including the E-Commerce Law and its Implementing Regulations.",
    "تسري هذه الشروط على كل من يستخدم Walashy. بإنشائك حساباً أو عرضك جهازاً أو شرائك فإنك توافق عليها. وتخضع لأنظمة المملكة العربية السعودية، ومنها نظام التجارة الإلكترونية ولائحته التنفيذية.",
  ),
  sections: [
    {
      h: s("1. What Walashy is", "١. ما هو Walashy"),
      p: [
        s("Walashy is a marketplace. Sellers, whether shops or individuals, sell their own phones to buyers. Walashy is not the seller of listed items unless a listing says so; we provide the listing tools, chat, payment handling and support.", "Walashy سوق إلكتروني يبيع فيه البائعون، متاجر كانوا أو أفراداً، أجهزتهم للمشترين. لا يُعد Walashy بائعاً للأجهزة المعروضة إلا إذا ذُكر ذلك في الإعلان، وإنما يقدّم أدوات العرض والمحادثة ومعالجة الدفع والدعم."),
      ],
    },
    {
      h: s("2. Accounts", "٢. الحسابات"),
      p: [
        s("You must be at least 18 years old and give accurate details. Keep your account to yourself; you are responsible for what is done with it. One person, one account.", "يجب أن يكون عمرك ١٨ سنة على الأقل وأن تقدّم بيانات صحيحة. حسابك لك وحدك وأنت مسؤول عمّا يتم من خلاله. لكل شخص حساب واحد."),
        s("We may suspend or close accounts that break these terms, mislead other users, or put payments at risk.", "يحق لنا إيقاف أو إغلاق الحسابات التي تخالف هذه الشروط أو تضلّل المستخدمين أو تعرّض المدفوعات للخطر."),
      ],
    },
    {
      h: s("3. Selling", "٣. البيع"),
      p: [
        s("List only phones you own and have the right to sell. Stolen, blocked, blacklisted, counterfeit or iCloud/Google-locked devices are not allowed.", "اعرض فقط الأجهزة التي تملكها ويحق لك بيعها. يُمنع عرض الأجهزة المسروقة أو المحظورة أو المقلّدة أو المقفلة بحساب iCloud أو Google."),
        s("Describe the phone honestly: model, storage, colour, condition, battery health where shown, defects and what's in the box. Photos must be of the actual phone.", "صِف الجهاز بصدق: الطراز والسعة واللون والحالة وصحة البطارية إن وُجدت والعيوب ومحتويات العلبة. ويجب أن تكون الصور للجهاز نفسه."),
        s("Wipe your data and sign out of all accounts before handing the phone over.", "امسح بياناتك وسجّل الخروج من جميع الحسابات قبل تسليم الجهاز."),
        s("Ship or prepare the order for pickup within the time stated in your listing. Shops must issue a tax invoice where VAT applies.", "اشحن الطلب أو جهّزه للاستلام خلال المدة المذكورة في إعلانك. وعلى المتاجر إصدار فاتورة ضريبية عند انطباق ضريبة القيمة المضافة."),
      ],
    },
    {
      h: s("4. Fees and payouts", "٤. الرسوم والتحويلات"),
      p: [
        s("Listing is free. When a phone sells, Walashy keeps a commission shown to you before you publish and again when you accept an offer. Buyers pay no fee beyond the price and any delivery charge shown at checkout.", "العرض مجاني. عند بيع الجهاز يحتفظ Walashy بعمولة تظهر لك قبل النشر وعند قبول أي عرض. ولا يدفع المشتري أي رسوم غير السعر وتكلفة التوصيل الظاهرة عند الدفع."),
        s("Your payout, the sale price minus the commission, is released after the buyer confirms receipt and a short holding period has passed, to the bank account (IBAN) in your name saved in your account.", "يُحوَّل لك المبلغ، وهو سعر البيع ناقص العمولة، بعد أن يؤكد المشتري الاستلام وتنقضي مدة احتجاز قصيرة، إلى الحساب البنكي (الآيبان) المسجّل باسمك في حسابك."),
      ],
    },
    {
      h: s("5. Buying and offers", "٥. الشراء والعروض"),
      p: [
        s("Prices are in Saudi riyals. The total, including delivery, is shown before you pay. A purchase is confirmed once payment succeeds.", "الأسعار بالريال السعودي، ويظهر الإجمالي شاملاً التوصيل قبل الدفع. ويُعد الشراء مؤكداً عند نجاح الدفع."),
        s("An offer is a commitment: if a seller accepts it, you buy at that price. Where your card is held for an offer, it is charged only when a seller accepts; you can cancel an offer before then.", "العرض التزام: إذا قبله البائع فإنك تشتري بذلك السعر. وإذا حُجز المبلغ على بطاقتك لعرض ما فلا يُخصم إلا عند قبول البائع، ويمكنك إلغاء العرض قبل ذلك."),
        s("Pay only through Walashy. Payments made outside Walashy are not covered by our buyer protection.", "ادفع عبر Walashy فقط، فالمدفوعات خارج Walashy لا تشملها حماية المشتري."),
      ],
    },
    {
      h: s("6. Delivery and pickup", "٦. التوصيل والاستلام"),
      p: [
        s("Each seller chooses whether to offer delivery, pickup or both, and sets the delivery fee and time. For pickup, meet in a safe public place and check the phone before you confirm receipt.", "يحدد كل بائع ما إذا كان يقدّم التوصيل أو الاستلام أو كليهما، ويحدد رسوم التوصيل ومدته. عند الاستلام قابل البائع في مكان عام آمن وافحص الجهاز قبل تأكيد الاستلام."),
      ],
    },
    {
      h: s("7. Returns, refunds and buyer protection", "٧. الإرجاع والاسترداد وحماية المشتري"),
      p: [
        s("If the phone doesn't arrive, or isn't as described, you are entitled to a refund. The details are in our Returns and refunds policy, which forms part of these terms.", "إذا لم يصل الجهاز أو لم يكن مطابقاً للوصف فيحق لك استرداد المبلغ. التفاصيل في سياسة الإرجاع والاسترداد، وهي جزء من هذه الشروط."),
      ],
    },
    {
      h: s("8. What isn't allowed", "٨. ما هو غير مسموح"),
      p: [
        s("Misleading listings, fake reviews, harassment, asking to pay or chat outside Walashy, sharing others' personal data, and anything illegal in Saudi Arabia. Report anything suspicious from the listing or chat and our team will review it.", "الإعلانات المضللة، والتقييمات الوهمية، والإساءة، وطلب الدفع أو التواصل خارج Walashy، ومشاركة البيانات الشخصية للآخرين، وكل ما يخالف أنظمة المملكة. أبلغ عن أي شيء مريب من صفحة الإعلان أو المحادثة وسيراجعه فريقنا."),
      ],
    },
    {
      h: s("9. Liability", "٩. المسؤولية"),
      p: [
        s("Sellers are responsible for their listings and the phones they sell. Walashy is responsible for running the platform with reasonable care and for handling payments and refunds as these terms describe. Nothing here limits rights you have under Saudi consumer protection law.", "البائع مسؤول عن إعلانه وعن الجهاز الذي يبيعه، وWalashy مسؤول عن تشغيل المنصة بعناية معقولة ومعالجة المدفوعات والاسترداد كما تصف هذه الشروط. ولا يحدّ أي شيء هنا من حقوقك وفق أنظمة حماية المستهلك في المملكة."),
      ],
    },
    {
      h: s("10. Changes and disputes", "١٠. التعديلات والنزاعات"),
      p: [
        s("We may update these terms; we will tell you in the app before important changes take effect. If you disagree with a decision, contact support first. Disputes that can't be settled are referred to the competent courts in the Kingdom of Saudi Arabia.", "قد نحدّث هذه الشروط، وسنبلغك داخل التطبيق قبل سريان أي تغيير مهم. إذا اعترضت على قرار فتواصل مع الدعم أولاً، وما يتعذّر حله يُحال إلى المحاكم المختصة في المملكة العربية السعودية."),
      ],
    },
  ],
};

export const RETURNS: InfoPage = {
  title: s("Returns and refunds", "الإرجاع والاسترداد"),
  intro: s(
    "Your money is held by Walashy until you confirm the phone arrived as described. If something is wrong, tell us before you confirm.",
    "يبقى مبلغك لدى Walashy حتى تؤكد وصول الجهاز كما هو موصوف. إذا كان هناك خطأ فأخبرنا قبل التأكيد.",
  ),
  sections: [
    {
      h: s("You get a full refund when", "تسترد المبلغ كاملاً في الحالات التالية"),
      p: [
        s("The phone never arrives, or the seller doesn't send it within the time in the listing. If it isn't sent in time you can cancel the order yourself from the order page and get a full refund.", "لم يصل الجهاز، أو لم يرسله البائع خلال المدة المذكورة في الإعلان. وإذا لم يُرسل في الوقت المحدد يمكنك إلغاء الطلب بنفسك من صفحة الطلب واسترداد المبلغ كاملاً."),
        s("It isn't what was listed: a different model, storage or colour, a worse condition, a lower battery health than stated, or defects that weren't mentioned.", "الجهاز غير المعروض: طراز أو سعة أو لون مختلف، أو حالة أسوأ، أو صحة بطارية أقل من المذكورة، أو عيوب لم تُذكر."),
        s("It is locked to someone else's account (iCloud, Google, carrier), blocked, or not genuine.", "الجهاز مقفل بحساب شخص آخر (iCloud أو Google أو شركة اتصالات) أو محظور أو غير أصلي."),
        s("The payment went through but the item was no longer available. This refund is automatic.", "تم الدفع لكن القطعة لم تعد متاحة، ويكون الاسترداد هنا تلقائياً."),
      ],
    },
    {
      h: s("How to ask for a refund", "كيف تطلب الاسترداد"),
      p: [
        s("Don't confirm receipt. Open the order and tap Report a problem within 3 days of delivery or pickup, and add photos of the problem.", "لا تؤكد الاستلام. افتح الطلب واضغط «الإبلاغ عن مشكلة» خلال ٣ أيام من التوصيل أو الاستلام، وأضف صوراً للمشكلة."),
        s("We ask the seller to respond. If the claim is upheld, return the phone as instructed (we cover the return cost when the seller is at fault) and the refund is issued to your original payment method.", "نطلب من البائع الرد، وإذا ثبتت المطالبة فأعد الجهاز حسب التعليمات (نتحمّل تكلفة الإرجاع إذا كان الخطأ من البائع) ويُعاد المبلغ إلى وسيلة الدفع الأصلية."),
        s("Refunds usually reach your card or account within 5 to 14 working days, depending on your bank.", "يصل المبلغ عادة إلى بطاقتك أو حسابك خلال ٥ إلى ١٤ يوم عمل حسب البنك."),
      ],
    },
    {
      h: s("Changed your mind?", "غيّرت رأيك؟"),
      p: [
        s("Phones bought from shops: you can return a phone that is unused and in its original, unopened packaging within 7 days of receipt, as Saudi e-commerce rules provide. The shop may deduct the delivery cost.", "الأجهزة المشتراة من المتاجر: يمكنك إرجاع الجهاز غير المستخدم في عبوته الأصلية غير المفتوحة خلال ٧ أيام من الاستلام وفق أنظمة التجارة الإلكترونية في المملكة، وقد يخصم المتجر تكلفة التوصيل."),
        s("Phones bought from individuals: returns for a change of mind are up to the seller. Ask in chat before you buy.", "الأجهزة المشتراة من الأفراد: الإرجاع بسبب تغيير الرأي متروك للبائع، فاسأله في المحادثة قبل الشراء."),
      ],
    },
    {
      h: s("After you confirm receipt", "بعد تأكيد الاستلام"),
      p: [
        s("Confirming tells us the phone is as described, and the seller is paid. If you don't confirm or report a problem, the order completes on its own 14 days after it was sent; we remind you two days before. Check it fully first: power, screen, cameras, buttons, charging, battery health and that it is signed out of the previous owner's accounts.", "تأكيدك يعني أن الجهاز مطابق للوصف، فيُحوَّل المبلغ للبائع. وإذا لم تؤكد أو تبلغ عن مشكلة يكتمل الطلب تلقائياً بعد ١٤ يوماً من إرساله، ونذكّرك قبلها بيومين. افحصه جيداً قبل ذلك: التشغيل والشاشة والكاميرات والأزرار والشحن وصحة البطارية وخروجه من حسابات المالك السابق."),
      ],
    },
  ],
};

export const PRIVACY: InfoPage = {
  title: s("Privacy policy", "سياسة الخصوصية"),
  intro: s(
    "This policy explains what personal data Walashy collects, why, and the choices you have. We process personal data in line with the Saudi Personal Data Protection Law (PDPL).",
    "توضح هذه السياسة البيانات الشخصية التي يجمعها Walashy وسبب جمعها والخيارات المتاحة لك. ونعالج البيانات الشخصية وفق نظام حماية البيانات الشخصية في المملكة العربية السعودية.",
  ),
  sections: [
    {
      h: s("What we collect", "البيانات التي نجمعها"),
      p: [
        s("Account: your mobile number or e-mail, display name, city and language.", "الحساب: رقم جوالك أو بريدك الإلكتروني، والاسم الظاهر، والمدينة، واللغة."),
        s("Orders: delivery address, order history and reviews.", "الطلبات: عنوان التوصيل، وسجل الطلبات، والتقييمات."),
        s("Sellers: listings and photos, and the bank account (IBAN) and account holder name for payouts.", "البائعون: الإعلانات والصور، والحساب البنكي (الآيبان) واسم صاحبه لتحويل المبالغ."),
        s("Chat messages between buyers and sellers, which our team may review when a report is made.", "رسائل المحادثة بين المشترين والبائعين، وقد يطّلع عليها فريقنا عند وجود بلاغ."),
        s("Technical data: device and browser type, IP address and security logs.", "بيانات تقنية: نوع الجهاز والمتصفح، وعنوان IP، وسجلات الأمان."),
        s("We do not store your card details. Payments are processed by our licensed payment provider.", "لا نخزّن بيانات بطاقتك، فالمدفوعات تتم عبر مزوّد دفع مرخّص."),
      ],
    },
    {
      h: s("How we protect it", "كيف نحميها"),
      p: [
        s("Phone numbers and bank details are encrypted. Location data (GPS) is removed from photos before they are stored. Serial numbers and IMEI are blacked out from About-screen screenshots, and phone numbers and e-mails typed in chat are hidden from the other person.", "تُشفَّر أرقام الجوال والبيانات البنكية، وتُحذف بيانات الموقع من الصور قبل حفظها، ويُخفى الرقم التسلسلي ورقم IMEI من لقطات شاشة «حول الجهاز»، وتُخفى أرقام الجوال والبريد المكتوبة في المحادثة عن الطرف الآخر."),
      ],
    },
    {
      h: s("Why we use it", "لماذا نستخدمها"),
      p: [
        s("To run your account and orders, process payments and payouts, deliver notifications, prevent fraud, keep the marketplace safe, meet legal and tax obligations, and improve Walashy. We do not sell your personal data.", "لإدارة حسابك وطلباتك، ومعالجة المدفوعات والتحويلات، وإرسال الإشعارات، ومنع الاحتيال، والحفاظ على أمان السوق، والوفاء بالالتزامات النظامية والضريبية، وتحسين Walashy. ولا نبيع بياناتك الشخصية."),
      ],
    },
    {
      h: s("Who we share it with", "مع من نشاركها"),
      p: [
        s("The other side of your order sees what's needed to complete it: your display name and city, and for delivery the address and contact details the seller needs to ship.", "يرى الطرف الآخر في طلبك ما يلزم لإتمامه فقط: اسمك الظاهر ومدينتك، وعند التوصيل العنوان وبيانات التواصل اللازمة للشحن."),
        s("Service providers who work for us: payment, SMS and e-mail delivery, hosting, and, when you use the screenshot reader, an AI service that reads the specs after serial numbers are removed. They may use the data only to provide their service.", "مزودو الخدمات الذين يعملون لصالحنا: الدفع، وإرسال الرسائل النصية والبريد، والاستضافة، وعند استخدامك قارئ لقطة الشاشة خدمة ذكاء اصطناعي تقرأ المواصفات بعد إخفاء الأرقام التسلسلية. ولا يحق لهم استخدام البيانات إلا لتقديم خدمتهم."),
        s("Authorities, when Saudi law requires it.", "الجهات الرسمية عندما تُلزمنا الأنظمة السعودية بذلك."),
      ],
    },
    {
      h: s("How long we keep it", "مدة الاحتفاظ"),
      p: [
        s("As long as your account is open, then only what we must keep by law (for example order and tax records), after which it is deleted or anonymised.", "طوال فترة فتح حسابك، ثم نحتفظ فقط بما تلزمنا الأنظمة بالاحتفاظ به (مثل سجلات الطلبات والضرائب)، وبعدها تُحذف أو تُجهّل."),
      ],
    },
    {
      h: s("Your rights", "حقوقك"),
      p: [
        s("You can ask to see, correct or delete your personal data, ask for a copy, or withdraw consent where we rely on it. In Account → Your data you can download a copy of your data and delete your account; most other details can be changed in Account. For anything else, e-mail us and we will reply within 30 days.", "يحق لك طلب الاطلاع على بياناتك الشخصية أو تصحيحها أو حذفها أو الحصول على نسخة منها، أو سحب موافقتك متى كانت أساس المعالجة. من «حسابي» ← «بياناتك» يمكنك تنزيل نسخة من بياناتك وحذف حسابك، ويمكنك تعديل معظم البيانات الأخرى من «حسابي». ولغير ذلك راسلنا بالبريد وسنرد خلال ٣٠ يوماً."),
        s("If you are not satisfied with our answer you may complain to the Saudi Data and AI Authority (SDAIA).", "إذا لم تكن راضياً عن ردنا فيحق لك تقديم شكوى إلى الهيئة السعودية للبيانات والذكاء الاصطناعي (سدايا)."),
      ],
    },
    {
      h: s("Cookies and local storage", "ملفات تعريف الارتباط والتخزين المحلي"),
      p: [
        s("We use a sign-in cookie to keep you signed in, and your browser's storage to remember your language and cart. We don't use advertising trackers.", "نستخدم ملف تعريف ارتباط لإبقائك مسجّلاً، وتخزين المتصفح لتذكّر لغتك وسلتك. ولا نستخدم أدوات تتبّع إعلانية."),
      ],
    },
  ],
};

export const FAQ: { topic: Bi; items: Faq[] }[] = [
  {
    topic: s("Buying", "الشراء"),
    items: [
      { q: s("How do I know a listing is accurate?", "كيف أتأكد من دقة الإعلان؟"), a: s("Each listing shows guided photos of the actual phone, a condition grade with what it means, and specs. Specs read from the phone's About screen carry a scan icon. You can also chat with the seller and compare the same model from other sellers on the listing page.", "يعرض كل إعلان صوراً موجّهة للجهاز نفسه وتقييماً للحالة مع معناه والمواصفات، وتحمل المواصفات المقروءة من شاشة «حول الجهاز» أيقونة المسح. ويمكنك محادثة البائع ومقارنة الطراز نفسه لدى بائعين آخرين في صفحة الإعلان.") },
      { q: s("What do the condition grades mean?", "ماذا تعني درجات الحالة؟"), a: s("New: sealed in the original box. Like new: no visible marks. Good: light marks, works perfectly. Fair: visible wear, works. For parts: faulty or not working.", "جديد: مختوم في علبته الأصلية. كالجديد: بلا آثار ظاهرة. جيد: آثار خفيفة ويعمل بشكل ممتاز. مقبول: آثار استخدام واضحة ويعمل. قطع غيار: به عطل أو لا يعمل.") },
      { q: s("What is 'Price new'?", "ما هو «سعره جديداً»؟"), a: s("The current price of the same model and storage, new, in Saudi stores. We show it only for models still sold new, so the saving you see is real.", "سعر الطراز والسعة نفسيهما جديداً في متاجر المملكة حالياً. نعرضه فقط للأجهزة التي ما زالت تُباع جديدة، ليكون التوفير الظاهر حقيقياً.") },
      { q: s("Can I make an offer?", "هل يمكنني تقديم عرض سعر؟"), a: s("Yes. Choose 'Make an offer' on a listing and say how many you want and at what price. Any seller with that phone can accept it. You can cancel before it's accepted.", "نعم. اختر «قدّم عرضاً» في الإعلان وحدد الكمية والسعر، ويمكن لأي بائع لديه الجهاز قبوله، ويمكنك إلغاؤه قبل القبول.") },
      { q: s("Can I buy several phones at once?", "هل يمكنني شراء عدة أجهزة معاً؟"), a: s("Yes. Add them to your cart, even from different sellers, and pay once. Each seller ships their part.", "نعم. أضفها إلى السلة ولو كانت من بائعين مختلفين وادفع مرة واحدة، ويشحن كل بائع ما يخصه.") },
    ],
  },
  {
    topic: s("Payment and safety", "الدفع والأمان"),
    items: [
      { q: s("How do I pay?", "كيف أدفع؟"), a: s("By card through our licensed payment provider, on a secure payment page. Never pay a seller directly or by bank transfer: payments outside Walashy aren't protected.", "بالبطاقة عبر مزوّد دفع مرخّص في صفحة دفع آمنة. لا تدفع للبائع مباشرة أو بتحويل بنكي، فالمدفوعات خارج Walashy غير محمية.") },
      { q: s("When does the seller get my money?", "متى يستلم البائع المبلغ؟"), a: s("Only after you confirm the phone arrived as described. Until then Walashy holds it.", "فقط بعد أن تؤكد وصول الجهاز كما هو موصوف، ويبقى المبلغ لدى Walashy حتى ذلك الحين.") },
      { q: s("Something is wrong with my phone. What do I do?", "هناك مشكلة في الجهاز الذي استلمته، ماذا أفعل؟"), a: s("Don't confirm receipt. Open the order and tap Report a problem within 3 days, with photos. See Returns and refunds for the details.", "لا تؤكد الاستلام، وافتح الطلب واضغط «الإبلاغ عن مشكلة» خلال ٣ أيام مع صور. التفاصيل في صفحة الإرجاع والاسترداد.") },
      { q: s("Why can't I see the seller's phone number?", "لماذا لا أرى رقم البائع؟"), a: s("To protect both of you. Use the chat; numbers and e-mails typed there are hidden.", "لحماية الطرفين. استخدم المحادثة، فالأرقام والبريد المكتوب فيها يُخفى.") },
    ],
  },
  {
    topic: s("Selling", "البيع"),
    items: [
      { q: s("How do I list a phone?", "كيف أعرض جوالي؟"), a: s("Tap Sell, then New listing. Upload a screenshot of the About screen to fill the specs, or type them. Pick the colour, grade the condition, take the guided photos and set your price.", "اضغط «بيع» ثم «إعلان جديد». ارفع لقطة شاشة «حول الجهاز» لتعبئة المواصفات أو اكتبها بنفسك، ثم اختر اللون وحدد الحالة والتقط الصور الموجّهة وضع السعر.") },
      { q: s("Why can I only pick certain colours?", "لماذا أستطيع اختيار ألوان محددة فقط؟"), a: s("The colours are the ones the maker sells that model in, so buyers can search and compare reliably. If your model isn't listed yet, you can type the colour.", "هي الألوان التي تبيع بها الشركة المصنّعة هذا الطراز، ليتمكن المشترون من البحث والمقارنة بدقة. وإذا لم يكن طرازك مدرجاً بعد فيمكنك كتابة اللون.") },
      { q: s("What does it cost to sell?", "كم تكلفة البيع؟"), a: s("Listing is free. A commission is taken only when a phone sells; you see it, and what you'll receive, before you publish.", "العرض مجاني، وتُخصم العمولة فقط عند البيع، وتراها مع صافي ما ستستلمه قبل النشر.") },
      { q: s("When do I get paid?", "متى أستلم المبلغ؟"), a: s("After the buyer confirms receipt and a short holding period, to the IBAN saved in your account.", "بعد تأكيد المشتري الاستلام وانقضاء مدة احتجاز قصيرة، إلى الآيبان المسجّل في حسابك.") },
      { q: s("Before I hand over my phone, what should I do?", "ماذا أفعل قبل تسليم جوالي؟"), a: s("Back it up, sign out of iCloud or your Google account, remove the SIM and memory card, then erase all content and settings.", "خذ نسخة احتياطية، وسجّل الخروج من iCloud أو حساب Google، وأخرج الشريحة وبطاقة الذاكرة، ثم امسح كل المحتوى والإعدادات.") },
    ],
  },
  {
    topic: s("Account", "الحساب"),
    items: [
      { q: s("How do I sign in?", "كيف أسجّل الدخول؟"), a: s("With your mobile number or e-mail. We send you a one-time code; there's no password to remember.", "برقم جوالك أو بريدك الإلكتروني، ونرسل لك رمزاً لمرة واحدة دون كلمة مرور.") },
      { q: s("How do I delete my account?", "كيف أحذف حسابي؟"), a: s("Account → Your data → Delete my account. Open orders and payouts must be finished first; orders and reviews stay, without your name, as records the law requires. You can also download a copy of your data there.", "من «حسابي» ← «بياناتك» ← «حذف حسابي». يجب إنهاء الطلبات والتحويلات المفتوحة أولاً، وتبقى الطلبات والتقييمات دون اسمك كسجلات يلزمنا بها النظام. ويمكنك من هناك أيضاً تنزيل نسخة من بياناتك.") },
    ],
  },
];
