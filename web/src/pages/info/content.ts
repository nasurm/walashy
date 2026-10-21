// The store's information pages (about, help, terms, privacy, safety, contact), English and Arabic side by side.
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
  updated: "2026-10-21",
};

export type Bi = { en: string; ar: string };
export type Section = { h: Bi; p: Bi[] };
export type InfoPage = { title: Bi; intro: Bi; sections: Section[] };
export type Faq = { q: Bi; a: Bi };

const s = (en: string, ar: string): Bi => ({ en, ar });

export const ABOUT: InfoPage = {
  title: s("About Walashy", "عن Walashy"),
  intro: s(
    "Walashy is a free Saudi marketplace for new and used phones. Shops and individuals list their phones, buyers compare them with a fair-price guide, and the two deal directly: no fees, and Walashy never holds anyone's money.",
    "Walashy سوق سعودي مجاني للجوالات الجديدة والمستعملة. تعرض المتاجر والأفراد جوالاتهم، ويقارن المشترون بينها بدليل أسعار عادل، ثم يتعامل الطرفان مباشرة: بدون رسوم، ولا يحتفظ Walashy بأموال أحد.",
  ),
  sections: [
    {
      h: s("Why we built it", "لماذا أنشأنا Walashy"),
      p: [
        s(
          "Buying a used phone usually means guessing: is the price fair, is the battery what they say, will the seller show up? We wanted one place where every listing says the same things the same way, where you can see what the same phone really sells for, and where every deal leaves a record.",
          "شراء جوال مستعمل يعني غالباً التخمين: هل السعر مناسب؟ هل البطارية كما يقول البائع؟ هل سيحضر البائع أصلاً؟ أردنا مكاناً واحداً يعرض فيه كل إعلان المعلومات نفسها بالطريقة نفسها، وترى فيه بكم يُباع الجوال نفسه فعلاً، وتترك فيه كل صفقة سجلاً موثّقاً.",
        ),
      ],
    },
    {
      h: s("How it works", "كيف يعمل"),
      p: [
        s("Sellers list in about a minute. They can read the specs from a screenshot of the phone's About screen; serial numbers and IMEI are hidden automatically.", "يعرض البائع جواله في دقيقة تقريباً، ويمكنه قراءة المواصفات من لقطة شاشة «حول الجهاز»، مع إخفاء الرقم التسلسلي ورقم IMEI تلقائياً."),
        s("Every listing has guided photos, a clear condition grade, the price new, and a fair-price verdict from live listings and completed deals.", "لكل إعلان صور موجّهة وتقييم واضح للحالة وسعر الجهاز جديداً، وحكم على عدالة السعر من الإعلانات الحالية والصفقات المكتملة."),
        s("Buyers chat with the seller in Walashy, or on WhatsApp and by phone when the seller allows it. Every conversation becomes a deal room: agree a price, plan the meetup, reserve the phone, and confirm the handover.", "يتحدث المشتري مع البائع داخل Walashy، أو عبر واتساب والاتصال إذا سمح البائع. وتصبح كل محادثة غرفة صفقة: اتفقا على السعر، وحددا موعد اللقاء، واحجزا الجوال، وأكّدا التسليم."),
        s("The buyer pays the seller directly, after checking the phone. When both confirm, Walashy issues a bill of sale anyone can verify, and each side can review the other.", "يدفع المشتري للبائع مباشرة بعد فحص الجوال. وعندما يؤكد الطرفان، يصدر Walashy عقد بيع يمكن لأي شخص التحقق منه، ويقيّم كل طرف الآخر."),
      ],
    },
    {
      h: s("Made for Saudi Arabia", "صُمّم للسعودية"),
      p: [
        s("Arabic first, with English. Prices in riyals, cities across the Kingdom, verified shops with their commercial registration shown, and meetup or delivery as each seller offers.", "بالعربية أولاً مع الإنجليزية، والأسعار بالريال، ومدن المملكة كلها، ومتاجر موثّقة يظهر سجلها التجاري، واللقاء أو التوصيل حسب ما يقدمه كل بائع."),
      ],
    },
  ],
};

export const TERMS: InfoPage = {
  title: s("Terms and conditions", "الشروط والأحكام"),
  intro: s(
    "These terms apply to everyone who uses Walashy. By creating an account, listing or contacting a seller, you agree to them. They are governed by the laws of the Kingdom of Saudi Arabia, including the E-Commerce Law and its Implementing Regulations.",
    "تسري هذه الشروط على كل من يستخدم Walashy. بإنشائك حساباً أو عرضك جهازاً أو تواصلك مع بائع فإنك توافق عليها. وتخضع لأنظمة المملكة العربية السعودية، ومنها نظام التجارة الإلكترونية ولائحته التنفيذية.",
  ),
  sections: [
    {
      h: s("1. What Walashy is", "١. ما هو Walashy"),
      p: [
        s("Walashy is a free marketplace that introduces buyers and sellers. Sellers, whether shops or individuals, sell their own phones. Walashy is not a party to any sale, does not sell the listed phones, and does not receive, hold or transfer payment for them. We provide the listing tools, chat, deal records, bills of sale and support.", "Walashy سوق مجاني يجمع المشترين بالبائعين. يبيع البائعون، متاجر كانوا أو أفراداً، أجهزتهم بأنفسهم. وليس Walashy طرفاً في أي عملية بيع، ولا يبيع الأجهزة المعروضة، ولا يستلم ثمنها أو يحتفظ به أو يحوّله. وإنما يقدّم أدوات العرض والمحادثة وسجل الصفقات وعقود البيع والدعم."),
      ],
    },
    {
      h: s("2. Accounts", "٢. الحسابات"),
      p: [
        s("You must be at least 18 years old and give accurate details. Keep your account to yourself; you are responsible for what is done with it. One person, one account.", "يجب أن يكون عمرك ١٨ سنة على الأقل وأن تقدّم بيانات صحيحة. حسابك لك وحدك وأنت مسؤول عمّا يتم من خلاله. لكل شخص حساب واحد."),
        s("We may suspend or close accounts that break these terms, mislead or pressure other users, or put them at risk.", "يحق لنا إيقاف أو إغلاق الحسابات التي تخالف هذه الشروط أو تضلّل المستخدمين أو تضغط عليهم أو تعرّضهم للخطر."),
      ],
    },
    {
      h: s("3. Selling", "٣. البيع"),
      p: [
        s("List only phones you own and have the right to sell. Stolen, blocked, blacklisted, counterfeit or iCloud/Google-locked devices are not allowed.", "اعرض فقط الأجهزة التي تملكها ويحق لك بيعها. يُمنع عرض الأجهزة المسروقة أو المحظورة أو المقلّدة أو المقفلة بحساب iCloud أو Google."),
        s("Describe the phone honestly: model, storage, colour, condition, battery health where shown, defects, warranty and what's in the box. Photos must be of the actual phone.", "صِف الجهاز بصدق: الطراز والسعة واللون والحالة وصحة البطارية إن وُجدت والعيوب والضمان ومحتويات العلبة. ويجب أن تكون الصور للجهاز نفسه."),
        s("Keep your listing current: mark it reserved or sold, and change the price in Walashy rather than in chat. Listings expire after 30 days unless renewed.", "حافظ على إعلانك محدّثاً: اجعله محجوزاً أو مباعاً، وعدّل السعر في Walashy لا في المحادثة. وتنتهي الإعلانات بعد ٣٠ يوماً ما لم تُجدَّد."),
        s("Wipe your data and sign out of all accounts before handing the phone over. Shops must give the buyer a tax invoice where VAT applies.", "امسح بياناتك وسجّل الخروج من جميع الحسابات قبل تسليم الجهاز. وعلى المتاجر إعطاء المشتري فاتورة ضريبية عند انطباق ضريبة القيمة المضافة."),
      ],
    },
    {
      h: s("4. Fees", "٤. الرسوم"),
      p: [
        s("Walashy is free for buyers and sellers: no listing fee, no commission and no charge to contact a seller. If we ever introduce paid features, we will tell you before they apply, and nothing you already use will start costing money without your agreement.", "Walashy مجاني للمشترين والبائعين: لا رسوم عرض ولا عمولة ولا مقابل للتواصل مع البائع. وإذا أضفنا يوماً مزايا مدفوعة فسنبلغك قبل تطبيقها، ولن يصبح أي شيء تستخدمه حالياً مدفوعاً دون موافقتك."),
      ],
    },
    {
      h: s("5. Contact and deals", "٥. التواصل والصفقات"),
      p: [
        s("Chat in Walashy always works. A seller may also let buyers reach them on WhatsApp or by phone; their number is shown one at a time, to signed-in buyers only, and each reveal is recorded. Use it only for that deal.", "تعمل المحادثة داخل Walashy دائماً. ويمكن للبائع أن يسمح للمشترين بالتواصل عبر واتساب أو الاتصال؛ فيظهر رقمه مرة بعد مرة للمشترين المسجّلين فقط، ويُسجَّل كل إظهار. استخدمه لتلك الصفقة فقط."),
        s("A price agreed in a deal room, a reservation, and both people's confirmation of the handover are recorded. They show what the two of you agreed, but the contract of sale is between you.", "يُسجَّل السعر المتفق عليه في غرفة الصفقة، والحجز، وتأكيد الطرفين للتسليم. وتوثّق هذه ما اتفقتما عليه، أما عقد البيع فهو بينكما."),
        s("The bill of sale records the item, the agreed price, the date and both confirmations. Walashy issues it from what the two of you confirmed; it does not inspect the phone or witness the payment.", "يوثّق عقد البيع الجهاز والسعر المتفق عليه والتاريخ وتأكيد الطرفين. ويصدره Walashy بناءً على ما أكدتماه، دون أن يفحص الجهاز أو يشهد الدفع."),
      ],
    },
    {
      h: s("6. Paying and handing over", "٦. الدفع والتسليم"),
      p: [
        s("The buyer pays the seller directly, in the way the two of you agree. Pay only after you have checked the phone, never transfer money in advance, and never send codes you receive by SMS to anyone.", "يدفع المشتري للبائع مباشرة بالطريقة التي تتفقان عليها. ادفع فقط بعد فحص الجوال، ولا تحوّل أي مبلغ مسبقاً، ولا ترسل لأحد الرموز التي تصلك برسالة نصية."),
        s("Meet in a busy public place in daylight. If the seller offers delivery, the two of you agree its cost and how to pay; Walashy does not arrange or guarantee shipping.", "تقابلا في مكان عام مزدحم وفي النهار. وإذا عرض البائع التوصيل فتتفقان على تكلفته وطريقة الدفع؛ ولا يرتّب Walashy الشحن ولا يضمنه."),
      ],
    },
    {
      h: s("7. Problems after a deal", "٧. المشكلات بعد الصفقة"),
      p: [
        s("Returns and refunds are between the buyer and the seller. Shops must honour the buyer's rights under Saudi consumer protection and e-commerce rules. If something goes wrong, report it from the deal room within 7 days of the deal ending: both of you can reply, and our team will review it and can warn or suspend accounts and remove listings. Walashy cannot refund money it never held.", "الإرجاع والاسترداد بين المشتري والبائع. وعلى المتاجر الالتزام بحقوق المشتري وفق أنظمة حماية المستهلك والتجارة الإلكترونية في المملكة. وإذا حدثت مشكلة فأبلغ عنها من غرفة الصفقة خلال ٧ أيام من انتهائها: يمكنكما الرد كلاكما، وسيراجعها فريقنا، وله أن يحذّر الحسابات أو يوقفها ويزيل الإعلانات. ولا يستطيع Walashy رد مبلغ لم يحتفظ به قط."),
      ],
    },
    {
      h: s("8. What isn't allowed", "٨. ما هو غير مسموح"),
      p: [
        s("Misleading listings, fake reviews, harassment, asking for payment before the buyer has seen the phone, using a revealed number for anything but that deal, sharing others' personal data, and anything illegal in Saudi Arabia. Report anything suspicious from the listing or chat and our team will review it.", "الإعلانات المضللة، والتقييمات الوهمية، والإساءة، وطلب الدفع قبل أن يرى المشتري الجهاز، واستخدام رقم ظهر لك لغير تلك الصفقة، ومشاركة البيانات الشخصية للآخرين، وكل ما يخالف أنظمة المملكة. أبلغ عن أي شيء مريب من صفحة الإعلان أو المحادثة وسيراجعه فريقنا."),
      ],
    },
    {
      h: s("9. Liability", "٩. المسؤولية"),
      p: [
        s("Sellers are responsible for their listings and the phones they sell; buyers and sellers are responsible for the deals they make. Walashy is responsible for running the platform with reasonable care, keeping deal records accurate and acting on reports. Nothing here limits rights you have under Saudi consumer protection law.", "البائع مسؤول عن إعلانه وعن الجهاز الذي يبيعه، والمشتري والبائع مسؤولان عن الصفقات التي يعقدانها. وWalashy مسؤول عن تشغيل المنصة بعناية معقولة وحفظ سجلات الصفقات بدقة والتعامل مع البلاغات. ولا يحدّ أي شيء هنا من حقوقك وفق أنظمة حماية المستهلك في المملكة."),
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

export const SAFETY: InfoPage = {
  title: s("Buying and selling safely", "الشراء والبيع بأمان"),
  intro: s(
    "On Walashy you deal with each other directly and the buyer pays the seller in person. These habits keep both of you safe, and the deal room keeps a record of everything you agree.",
    "في Walashy تتعاملان مباشرة ويدفع المشتري للبائع وجهاً لوجه. هذه العادات تحمي الطرفين، وتحفظ غرفة الصفقة سجلاً لكل ما تتفقان عليه.",
  ),
  sections: [
    {
      h: s("Before you meet", "قبل اللقاء"),
      p: [
        s("Agree the price and the meetup in the deal room, not only on WhatsApp, so there's a record. Check the seller's ratings, reply speed and completed sales on their page.", "اتفقا على السعر وموعد اللقاء في غرفة الصفقة، لا في واتساب فقط، ليبقى هناك سجل. واطّلع على تقييمات البائع وسرعة رده ومبيعاته المكتملة في صفحته."),
        s("Never pay a deposit or transfer money before you have the phone in your hands. No genuine seller needs your bank login or the codes you receive by SMS.", "لا تدفع عربوناً ولا تحوّل أي مبلغ قبل أن يكون الجوال في يدك. ولا يحتاج أي بائع حقيقي إلى بيانات دخولك للبنك أو الرموز التي تصلك برسالة نصية."),
      ],
    },
    {
      h: s("At the meetup", "عند اللقاء"),
      p: [
        s("Meet in a busy public place in daylight, like a mall entrance. Bring someone if you can.", "تقابلا في مكان عام مزدحم وفي النهار، مثل مدخل مجمع تجاري. واصطحب أحداً إن أمكن."),
        s("Use the handover checklist in the deal room: dial *#06# and check the IMEI matches the box and settings, make sure iCloud or Google is signed out and Find My is off, and test the screen, cameras, speakers, charging and a call with your SIM.", "استخدم قائمة الفحص في غرفة الصفقة: اطلب ‎*#06#‎ وتأكد أن رقم IMEI يطابق العلبة والإعدادات، وتأكد من تسجيل الخروج من iCloud أو Google وإيقاف «تحديد الموقع»، وجرّب الشاشة والكاميرات والسماعات والشحن ومكالمة بشريحتك."),
        s("Pay only once you're satisfied, then both confirm the handover in Walashy. You get a bill of sale with a code anyone can check.", "ادفع فقط بعد أن تطمئن، ثم أكّدا التسليم في Walashy لتحصلا على عقد بيع برمز يمكن لأي شخص التحقق منه."),
      ],
    },
    {
      h: s("Sellers", "للبائعين"),
      p: [
        s("Back up, sign out of iCloud or Google, remove the SIM and memory card, and erase the phone before the handover. Count the money or check the transfer has really arrived before you let the phone go: screenshots of transfers can be faked.", "خذ نسخة احتياطية، وسجّل الخروج من iCloud أو Google، وأخرج الشريحة وبطاقة الذاكرة، وامسح الجوال قبل التسليم. وعُدّ المبلغ أو تأكد من وصول التحويل فعلاً قبل أن تسلّم الجوال، فصور التحويلات يمكن تزويرها."),
      ],
    },
    {
      h: s("If something goes wrong", "إذا حدثت مشكلة"),
      p: [
        s("Open the deal and tap Report a problem, during the deal or within 7 days after it ends, and add photos. The other person can reply, and our team reviews it. We can warn or suspend accounts, remove listings and keep the record for you, but we can't refund money we never held.", "افتح الصفقة واضغط «أبلغنا» أثناء الصفقة أو خلال ٧ أيام من انتهائها، وأضف صوراً. يمكن للطرف الآخر الرد، ويراجعها فريقنا. ويمكننا تحذير الحسابات أو إيقافها وإزالة الإعلانات وحفظ السجل لك، لكن لا يمكننا رد مبلغ لم نحتفظ به."),
        s("Bought from a registered shop? Saudi e-commerce rules give you return rights with the shop. If you were defrauded, report it to the police (Kollona Amn app) and keep the bill of sale and the deal record.", "اشتريت من متجر مسجّل؟ تمنحك أنظمة التجارة الإلكترونية في المملكة حق الإرجاع لدى المتجر. وإذا تعرّضت للاحتيال فأبلغ الشرطة (تطبيق كلنا أمن) واحتفظ بعقد البيع وسجل الصفقة."),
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
        s("Deals: your conversations, agreed prices, meetup plans, handover confirmations, bills of sale and reviews.", "الصفقات: محادثاتك، والأسعار المتفق عليها، ومواعيد اللقاء، وتأكيدات التسليم، وعقود البيع، والتقييمات."),
        s("Sellers: listings and photos, the IMEI if you choose to record it, your choice of WhatsApp or calls, and the number buyers should use. Shops: the business name, commercial registration and VAT number.", "البائعون: الإعلانات والصور، ورقم IMEI إذا اخترت تسجيله، واختيارك للتواصل عبر واتساب أو الاتصال، والرقم الذي يتواصل عليه المشترون. والمتاجر: اسم المنشأة والسجل التجاري والرقم الضريبي."),
        s("Activity on listings: views, saves, chats, number reveals and shares, counted once per visitor per day.", "النشاط على الإعلانات: المشاهدات والحفظ والمحادثات وإظهار الأرقام والمشاركة، وتُحسب مرة واحدة لكل زائر في اليوم."),
        s("Technical data: device and browser type, IP address and security logs. Walashy handles no payments, so we never see your card or bank details.", "بيانات تقنية: نوع الجهاز والمتصفح، وعنوان IP، وسجلات الأمان. ولا يتعامل Walashy مع أي مدفوعات، فلا نرى بيانات بطاقتك أو حسابك البنكي أبداً."),
      ],
    },
    {
      h: s("How we protect it", "كيف نحميها"),
      p: [
        s("Phone numbers, e-mails and IMEIs are encrypted. Location data (GPS) is removed from photos before they are stored. Serial numbers and IMEI are blacked out from About-screen screenshots, and phone numbers and e-mails typed in chat are hidden from the other person unless you share your number on purpose.", "تُشفَّر أرقام الجوال والبريد الإلكتروني وأرقام IMEI، وتُحذف بيانات الموقع من الصور قبل حفظها، ويُخفى الرقم التسلسلي ورقم IMEI من لقطات شاشة «حول الجهاز»، وتُخفى أرقام الجوال والبريد المكتوبة في المحادثة عن الطرف الآخر ما لم تشارك رقمك عمداً."),
      ],
    },
    {
      h: s("Why we use it", "لماذا نستخدمها"),
      p: [
        s("To run your account and deals, connect buyers with sellers, issue bills of sale, show price guides and trust badges, send notifications and alerts, prevent fraud and scraping, keep the marketplace safe, meet legal obligations, and improve Walashy. We do not sell your personal data.", "لإدارة حسابك وصفقاتك، والتواصل بين المشترين والبائعين، وإصدار عقود البيع، وعرض أدلة الأسعار وشارات الثقة، وإرسال الإشعارات والتنبيهات، ومنع الاحتيال وجمع البيانات آلياً، والحفاظ على أمان السوق، والوفاء بالالتزامات النظامية، وتحسين Walashy. ولا نبيع بياناتك الشخصية."),
      ],
    },
    {
      h: s("Who we share it with", "مع من نشاركها"),
      p: [
        s("The other person in a deal sees your display name, city, ratings and the deal record. If you're a seller who allows WhatsApp or calls, a signed-in buyer who asks sees your number, one buyer at a time, and each reveal is recorded and limited per day. You can switch this off at any time in Account → Contact.", "يرى الطرف الآخر في الصفقة اسمك الظاهر ومدينتك وتقييماتك وسجل الصفقة. وإذا كنت بائعاً يسمح بواتساب أو الاتصال، فيرى رقمك المشتري المسجّل الذي يطلبه، مشترياً بعد آخر، ويُسجَّل كل إظهار ويُحدّ يومياً. ويمكنك إيقاف ذلك في أي وقت من «حسابي» ← «التواصل»."),
        s("Anyone holding a bill of sale can check it's genuine; the check shows the item, date and first names only, never the price.", "يمكن لأي شخص لديه عقد بيع التحقق من صحته، ولا يظهر في التحقق إلا الجهاز والتاريخ والاسم الأول، دون السعر أبداً."),
        s("Service providers who work for us: SMS and e-mail delivery, hosting, and, when you use the screenshot reader, an AI service that reads the specs after serial numbers are removed. They may use the data only to provide their service.", "مزودو الخدمات الذين يعملون لصالحنا: إرسال الرسائل النصية والبريد، والاستضافة، وعند استخدامك قارئ لقطة الشاشة خدمة ذكاء اصطناعي تقرأ المواصفات بعد إخفاء الأرقام التسلسلية. ولا يحق لهم استخدام البيانات إلا لتقديم خدمتهم."),
        s("Authorities, when Saudi law requires it.", "الجهات الرسمية عندما تُلزمنا الأنظمة السعودية بذلك."),
      ],
    },
    {
      h: s("How long we keep it", "مدة الاحتفاظ"),
      p: [
        s("As long as your account is open. When you delete it, your contact details are erased and your listings removed; completed deals, bills of sale and reviews stay as records without your name, because the other person relies on them.", "طوال فترة فتح حسابك. وعند حذفه تُمحى بيانات التواصل وتُزال إعلاناتك، وتبقى الصفقات المكتملة وعقود البيع والتقييمات كسجلات دون اسمك لأن الطرف الآخر يعتمد عليها."),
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
        s("We use a sign-in cookie to keep you signed in, and your browser's storage to remember your language. We don't use advertising trackers.", "نستخدم ملف تعريف ارتباط لإبقائك مسجّلاً، وتخزين المتصفح لتذكّر لغتك. ولا نستخدم أدوات تتبّع إعلانية."),
      ],
    },
  ],
};

export const FAQ: { topic: Bi; items: Faq[] }[] = [
  {
    topic: s("Buying", "الشراء"),
    items: [
      { q: s("How do I know a listing is accurate?", "كيف أتأكد من دقة الإعلان؟"), a: s("Each listing shows guided photos of the actual phone, a condition grade with what it means, and specs. Specs read from the phone's About screen carry a scan icon. Check the seller's ratings, reply speed and completed sales, and use the handover checklist when you meet.", "يعرض كل إعلان صوراً موجّهة للجهاز نفسه وتقييماً للحالة مع معناه والمواصفات، وتحمل المواصفات المقروءة من شاشة «حول الجهاز» أيقونة المسح. واطّلع على تقييمات البائع وسرعة رده ومبيعاته المكتملة، واستخدم قائمة الفحص عند اللقاء.") },
      { q: s("What do the condition grades mean?", "ماذا تعني درجات الحالة؟"), a: s("New: sealed in the original box. Like new: no visible marks. Good: light marks, works perfectly. Fair: visible wear, works. For parts: faulty or not working.", "جديد: مختوم في علبته الأصلية. كالجديد: بلا آثار ظاهرة. جيد: آثار خفيفة ويعمل بشكل ممتاز. مقبول: آثار استخدام واضحة ويعمل. قطع غيار: به عطل أو لا يعمل.") },
      { q: s("What do 'Great price' and 'Fair price' mean?", "ماذا يعني «سعر ممتاز» و«سعر عادل»؟"), a: s("We compare the price with live listings and completed deals for the same phone in the same condition (completed deals count double). 'Great price' is below the usual range, 'Fair price' is within it, 'Above market' is over it.", "نقارن السعر بالإعلانات الحالية والصفقات المكتملة للجوال نفسه بالحالة نفسها (وللصفقات المكتملة وزن مضاعف). «سعر ممتاز» أقل من المعتاد، و«سعر عادل» ضمنه، و«أعلى من السوق» فوقه.") },
      { q: s("Can I negotiate?", "هل يمكنني التفاوض؟"), a: s("Yes, when the seller marks the price negotiable. Propose a price in the deal room; the seller can accept, decline or counter, and the agreed price is recorded.", "نعم، إذا جعل البائع السعر قابلاً للتفاوض. اقترح سعراً في غرفة الصفقة، ويمكن للبائع القبول أو الرفض أو اقتراح سعر آخر، ويُسجَّل السعر المتفق عليه.") },
      { q: s("Can Walashy tell me when a phone I want is listed?", "هل يخبرني Walashy عند عرض جوال أريده؟"), a: s("Yes. Search for it and tap Alert me. Save a listing to hear when its price drops.", "نعم. ابحث عنه واضغط «نبّهني». واحفظ الإعلان لتعرف عند انخفاض سعره.") },
    ],
  },
  {
    topic: s("Paying and safety", "الدفع والأمان"),
    items: [
      { q: s("How do I pay?", "كيف أدفع؟"), a: s("Directly to the seller, in the way you agree, after you've checked the phone. Walashy charges nothing and never holds your money. Don't pay a deposit or transfer money before you have the phone.", "للبائع مباشرة بالطريقة التي تتفقان عليها، بعد فحص الجوال. لا يأخذ Walashy أي رسوم ولا يحتفظ بأموالك. لا تدفع عربوناً ولا تحوّل أي مبلغ قبل استلام الجوال.") },
      { q: s("Why confirm the handover in Walashy?", "لماذا أؤكد التسليم في Walashy؟"), a: s("When both of you confirm, you get a bill of sale with a code anyone can check, both sides can review each other, and the sale counts towards your trust badges.", "عندما يؤكد الطرفان تحصلان على عقد بيع برمز يمكن لأي شخص التحقق منه، ويقيّم كل منكما الآخر، وتُحسب البيعة في شارات الثقة.") },
      { q: s("Something went wrong with a deal. What do I do?", "حدثت مشكلة في صفقة، ماذا أفعل؟"), a: s("Open the deal and tap Report a problem, during the deal or within 7 days after it ends, with photos. See Buying and selling safely for the details.", "افتح الصفقة واضغط «أبلغنا» أثناء الصفقة أو خلال ٧ أيام من انتهائها مع صور. التفاصيل في صفحة الشراء والبيع بأمان.") },
      { q: s("Why can't I see some sellers' numbers?", "لماذا لا أرى أرقام بعض البائعين؟"), a: s("Chat always works; WhatsApp and calls are the seller's choice. When a seller allows them, sign in and tap the button to see the number. Numbers typed in chat stay hidden unless someone shares theirs on purpose.", "المحادثة متاحة دائماً، أما واتساب والاتصال فاختيار البائع. وإذا سمح بهما فسجّل الدخول واضغط الزر لترى الرقم. وتبقى الأرقام المكتوبة في المحادثة مخفية ما لم يشارك أحد رقمه عمداً.") },
    ],
  },
  {
    topic: s("Selling", "البيع"),
    items: [
      { q: s("How do I list a phone?", "كيف أعرض جوالي؟"), a: s("Tap Sell, then New listing. Pick your phone from the list or upload a screenshot of the About screen, choose the condition and price with the market price shown, then take two photos and publish.", "اضغط «بيع» ثم «إعلان جديد». اختر جوالك من القائمة أو ارفع لقطة شاشة «حول الجهاز»، وحدد الحالة والسعر مع سعر السوق أمامك، ثم التقط صورتين وانشر.") },
      { q: s("What does it cost to sell?", "كم تكلفة البيع؟"), a: s("Nothing. Listing, bumping and renewing are free, and you keep the full price.", "لا شيء. العرض والرفع والتجديد مجانية، والسعر كامل لك.") },
      { q: s("Should I allow WhatsApp or calls?", "هل أسمح بالتواصل عبر واتساب أو الاتصال؟"), a: s("It's up to you, in Account → Contact. Buyers who reach you that way still get a deal saved in Walashy, so nothing is lost. Your number is shown one buyer at a time and you can switch it off any time.", "الأمر لك، من «حسابي» ← «التواصل». والمشتري الذي يتواصل معك بهذه الطريقة تُحفظ له صفقة في Walashy فلا يضيع شيء. ويظهر رقمك لمشترٍ بعد آخر ويمكنك إيقافه متى شئت.") },
      { q: s("How long does my listing stay up?", "كم يبقى إعلاني معروضاً؟"), a: s("30 days. We remind you before it expires; renewing is one tap. You can also move it to the top once a day for free.", "٣٠ يوماً، ونذكّرك قبل انتهائه، والتجديد بلمسة واحدة. ويمكنك أيضاً رفعه إلى الأعلى مرة يومياً مجاناً.") },
      { q: s("Before I hand over my phone, what should I do?", "ماذا أفعل قبل تسليم جوالي؟"), a: s("Back it up, sign out of iCloud or your Google account, remove the SIM and memory card, then erase all content and settings. Check the money has really arrived before you let it go.", "خذ نسخة احتياطية، وسجّل الخروج من iCloud أو حساب Google، وأخرج الشريحة وبطاقة الذاكرة، ثم امسح كل المحتوى والإعدادات. وتأكد من وصول المبلغ فعلاً قبل التسليم.") },
    ],
  },
  {
    topic: s("Account", "الحساب"),
    items: [
      { q: s("How do I sign in?", "كيف أسجّل الدخول؟"), a: s("With your mobile number or e-mail. We send you a one-time code; there's no password to remember.", "برقم جوالك أو بريدك الإلكتروني، ونرسل لك رمزاً لمرة واحدة دون كلمة مرور.") },
      { q: s("How do I delete my account?", "كيف أحذف حسابي؟"), a: s("Account → Your data → Delete my account. Reserved deals must be finished or cancelled first, and deals still being talked about are cancelled for the other person. Completed deals, bills of sale and reviews stay, without your name. You can also download a copy of your data there.", "من «حسابي» ← «بياناتك» ← «حذف حسابي». يجب إكمال الصفقات المحجوزة أو إلغاؤها أولاً، وتُلغى الصفقات التي ما زالت قيد النقاش ويُبلَّغ الطرف الآخر. وتبقى الصفقات المكتملة وعقود البيع والتقييمات دون اسمك. ويمكنك من هناك أيضاً تنزيل نسخة من بياناتك.") },
    ],
  },
];
