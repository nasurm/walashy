# Regulatory constraints for a Saudi SMB selling / payments / invoicing / AI-messaging startup (as of Oct 2026)

Research notes, not legal advice. Researched 14 Oct 2026. Many sources are secondary (vendors, blogs). Primary sources are marked [PRIMARY]. A Saudi lawyer must confirm anything marked "lawyer to confirm".

## 1. ZATCA e-invoicing (Fatoora): phases, waves, thresholds, VAT registration, penalties

### Takeaway
Phase 2 ("integration") now reaches very small VAT-registered sellers. Wave 23 (>SAR 750k) was due 31 Mar 2026. Wave 24 (>SAR 375k) was due 30 Jun 2026. Wave 25 (>SAR 187,500) was announced around 24 Jul 2026 and is due 1 Feb 2027. Any VAT-registered micro-seller, including voluntary registrants, will soon need clearance/reporting-capable e-invoicing software. That is a burden a product can absorb.

### Cited Findings
- Wave 24: threshold is VAT-taxable revenue above SAR 375,000 in 2022, 2023 or 2024. Integration deadline is 30 Jun 2026. One guide says the decision was gazetted 26 Sep 2025. — [vatupdate](https://www.vatupdate.com/2026/06/30/saudi-arabia-ksa-zatca-phase-2-wave-24-compliance-by-30-june-2026/); [sharayeh](https://sharayeh.com/en/blog/zatca-phase-2-guide); [flick.network](https://www.flick.network/en-sa/zatca-wave-24-phase-2-einvoicing-2026-guide)
- Wave 23: above SAR 750,000 (2022–2024 revenue), deadline 31 Mar 2026. — [origami.sa](https://origami.sa/en/blog/zatca-phase-2-wave-24-integration-guide/); [zynobooks](https://zynobooks.wordpress.com/2026/04/21/zatca-e-invoicing-wave-23-24-deadlines/). One tracker gives a different band for Wave 23 (SAR 750k–1M). — [einvoicestudio](https://www.einvoicestudio.com/compliance-map/sa)
- Wave 25: ZATCA reportedly published the criteria on 24 Jul 2026. The threshold is SAR 187,500 and integration is due by 1 Feb 2027. — [vatupdate](https://www.vatupdate.com/2026/07/31/zatca-announces-25th-e-invoicing-integration-wave-for-saudi-vat-taxpayers/); [vatupdate readiness](https://www.vatupdate.com/2026/08/05/ksa-zatca-announces-e-invoicing-readiness-for-wave-25/); [dariba](https://www.dariba.co/zatca-e-invoicing-wave-25/); [origami](https://origami.sa/en/blog/zatca-wave-25-e-invoicing-integration-guide/)
  - Sources conflict on the reference years. Most say 2022–2025, some say 2022–2024. — same sources as above
- ZATCA notifies targeted taxpayers at least 6 months before their integration date. — [flick.network](https://www.flick.network/en-sa/zatca-wave-24-phase-2-einvoicing-2026-guide)
- Phase 2 technical requirements: UBL 2.1 XML, or PDF/A-3 with embedded XML, plus UUID, QR code and a cryptographic stamp. — [sharayeh](https://sharayeh.com/en/blog/zatca-phase-2-guide)
- VAT registration: mandatory above SAR 375,000 in annual taxable supplies, voluntary from SAR 187,500. — [ZATCA FAQ 024 [PRIMARY, 2018-era]](https://zatca.gov.sa/en/HelpCenter/FAQs/Pages/FAQ_024.aspx); [Kintsugi](https://trykintsugi.com/sales-tax-guides/middle-east/saudi-arabia)
- Late VAT registration: fixed penalty of SAR 10,000. One source adds 5% of outstanding tax per month of delay. — [Kintsugi](https://trykintsugi.com/sales-tax-guides/middle-east/saudi-arabia); [Wafeq](https://www.wafeq.com/en-sa/tax-and-reporting/vat-registration-in-saudi-arabia-zatca-step-by-step-guide-for-businesses)
- E-invoicing penalties (secondary sources, conflicting):
  - Non-issuance or non-archiving: from SAR 5,000.
  - Deleting or amending invoices after issuance: from SAR 10,000. — [flick.network](https://www.flick.network/en-sa/zatca-wave-24-phase-2-einvoicing-2026-guide)
  - Other guides give ranges from SAR 5k–50k up to SAR 100k, with doubling for repeat offences. — [analytix](https://analytix.sa/zatca-compliance-saudi-arabia/)
  - A penalty waiver was reported to run through 30 Jun 2026. — [einvoicestudio](https://www.einvoicestudio.com/compliance-map/sa)

### Inferences
- Phase 1 (generation, from 4 Dec 2021) applies to all VAT-registered persons. Phase 2 waves have stepped down from very large taxpayers to the registration threshold, and with Wave 25 to the voluntary threshold. (The Phase 1 date comes from background knowledge and was not re-verified this session.)
- Non-VAT-registered sellers (below SAR 375k who have not registered voluntarily) appear to be outside e-invoicing. Their obligation starts once they register. Any growing merchant that crosses SAR 375k must register within 30 days and then falls into the e-invoicing regime.
- Opportunity: build Fatoora-compliant invoicing into checkout, so a merchant becomes "Wave-ready" automatically. Pair it with revenue tracking that warns before the SAR 187.5k and 375k thresholds are crossed. This is directly monetisable for 2026–27 entrants.

### Gaps
- I did not read ZATCA's official Wave 23/24/25 notices, so lawyer or accountant should confirm thresholds, reference years and dates on zatca.gov.sa.
- I did not verify the official penalty schedule for e-invoicing violations.
- Unclear whether Wave 25 targets every taxpayer above SAR 187.5k or only those notified by ZATCA.

## 2. SAMA: when a platform that collects money for merchants needs a licence

### Takeaway
Collecting, holding or settling funds for merchants is a "payment service" and needs a SAMA licence (Payment Institution or E-Money Institution), or Sandbox permission. Since SAMA Circular 46004436 (24 Jul 2024), a non-licensed tech company may only do "linkage and technical support". It may not onboard or KYC merchants, and it may not settle funds into merchant accounts. The safe model for a startup is a technical integrator: each merchant contracts with, and is KYC'd and settled directly by, a licensed PSP (Paylink, Tap, Moyasar, etc.). Holding funds or doing payouts yourself requires licensing.

### Cited Findings
- SAMA Circular No. 46004436, dated 24 Jul 2024 and in force [PRIMARY]:
  - Linkage and technical-support providers for e-commerce payments "do not require a license from SAMA at this time". They must obtain technical permits from Saudi Payments.
  - Their services "must be limited to linkage and technical support only".
  - They are expressly prohibited from:
    - directly contracting with and registering merchants;
    - doing KYC/AML/fraud verification of merchants;
    - "finalizing financial settlement procedures and depositing funds into a merchant's bank account".
  - Banks and PSPs may deal only with licensed payment companies, and must report unlicensed ones to SAMA.
  - Source: [SAMA Rulebook](https://rulebook.sama.gov.sa/en/rules-dealing-e-commerce-payment-service-and-support-providers)
- Legal basis: Payments and Payment Services Law (Royal Decree M/26, 22/03/1443H) and its Implementing Regulations (24/11/1444H). — [SAMA Rulebook [PRIMARY]](https://rulebook.sama.gov.sa/en/implementing-regulations-payments-and-payment-services-law)
- Under the PSP Regulations, providing payment services without a licence is barred. A licence is valid 3 years. — [SAMA PSP Regulations [PRIMARY]](https://www.sama.gov.sa/ar-sa/payment/Documents/payment_services_PROVIDER_Regulations.pdf); [PSP Regulatory Guidelines](https://www.sama.gov.sa/ar-sa/payment/Documents/Payment_Services_Provider_Regulatory_Guidelines_.pdf)
- Licence tiers and capital:
  - Micro PI: SAR 1m paid-up. It cannot issue e-money and is capped at SAR 10m average monthly payment value.
  - Major PI: SAR 3m, or 1% of average monthly value if higher.
  - Micro EMI: SAR 2m (per a secondary source).
  - Major EMI: SAR 10m, or 2% of outstanding e-money if higher.
  - A security deposit of at least 5% of required capital is held with SAMA.
  - Sources: [SAMA PSP Regs update [PRIMARY]](https://sama.gov.sa/en-US/payment/Documents/PSPs%20Regulations%20111.pdf); [Lexology](https://www.lexology.com/library/detail.aspx?g=36edd3a6-fb14-4556-abe1-39c321cc7dbe); [Prifinance](https://prifinance.com/en/payments/saudi-arabia-payment-license/)
- SAMA Regulatory Sandbox still runs alongside the PSP regime. Sandbox permissions are limited and conditional at SAMA's discretion. — [Lexology](https://www.lexology.com/library/detail.aspx?g=36edd3a6-fb14-4556-abe1-39c321cc7dbe); [Fresme (vendor, verify)](https://www.fresme.com/global/blog/sama-fintech-regulations-saudi-2025)
- A vendor guide lists a "Payment Facilitator (Category B)" tier for sub-merchant onboarding under a master acquiring agreement, with SAR 3m capital. I could not find this tier in SAMA texts. — [Fresme](https://www.fresme.com/global/blog/sama-fintech-regulations-saudi-2025)

### Inferences
- Reselling Paylink/Tap/Moyasar as a sub-merchant or "payfac-lite" model, where the startup is the merchant of record, takes the money and then pays out sellers, looks like exactly what the 2024 circular prohibits for unlicensed firms (onboarding plus settlement). It is probably not allowed without a licence. Lawyer to confirm.
- Allowed pattern: each merchant opens its own account with a licensed PSP, under the PSP's KYC, possibly through a partner or referral API. The startup orchestrates the integration and charges a SaaS or referral fee. The PSP settles directly to the merchant.
- Split payments and marketplace commissions should be executed by the licensed PSP (a PSP-side split feature), not by the startup holding funds.
- If the startup later wants wallets, escrow or payouts, it needs a Micro PI at minimum (SAR 1m capital) or a Sandbox entry.

### Gaps
- I found no explicit SAMA marketplace or split-payment rule, and no official "payment facilitator" category.
- Whether partner/referral programs of specific PSPs (Paylink, Tap, Moyasar) are structured compliantly is unverified. Check each PSP's partner terms.
- Whether a Saudi Payments technical permit is needed for a pure SaaS integrator that only calls PSP APIs (versus connecting to mada/SARIE) is unclear. Lawyer to confirm.

## 3. E-Commerce Law, Ministry of Commerce, SBC/business.sa, freelance and home-business licensing, home food

### Takeaway
The E-Commerce Law (Royal Decree M/126, July 2019) and its Implementing Regulations (31 Jan 2020) govern online selling. Since 2023 every e-store must be verified on the Saudi Business Center's Business Platform (business.sa), not Maroof. That needs either a commercial registration (CR) or a freelance document, plus a business bank account.

Whether a freelance document still covers goods trading is now contested. A product that walks micro-sellers through CR or freelance setup and business.sa verification could absorb real friction, but the legal pathway must be confirmed.

### Cited Findings
- Law dates: E-Commerce Law by Royal Decree M/126 (July 2019). Implementing Regulations issued 31 Jan 2020, effective the same day. — [Saudipedia](https://saudipedia.com/en/e-commerce-law-in-saudi-arabia); [Digital Policy Alert](https://digitalpolicyalert.org/event/13427-implemented-implementing-regulations-of-e-commerce-law-including-consumer-protection-regulation); [Lexology](https://www.lexology.com/library/detail.aspx?g=ca0bc2f5-ff72-4bf8-8d11-0a5d198de6fd)
- Store registration (2023):
  - MoC told e-stores to register through the Business Platform (Saudi Business Center) instead of Maroof.
  - Requirements: a CR or valid freelance certificate, plus a commercial bank account.
  - business.sa is "the one and only" place to verify and register e-stores.
  - Sources: [MoC [PRIMARY]](https://mc.gov.sa/en/mediacenter/News/Pages/29-03-23-02.aspx); [Saudi Gazette](https://saudigazette.com.sa/article/631414/SAUDI-ARABIA/Commerce-Ministry-introduces-new-requirements-to-document-Saudi-E-stores); [Zawya](https://www.zawya.com/en/legal/regulations/saudi-e-stores-must-be-registered-via-business-platform-instead-of-maroof-c64mwjoz)
- Verified businesses must use commercial bank accounts tied to the business, not personal accounts. — [MoC [PRIMARY]](https://mc.gov.sa/en/mediacenter/News/Pages/03-09-23-01.aspx)
- Maroof still exists as a trust and rating badge, but it is not the official registration. — [middleeastcommerce](https://middleeastcommerce.net/blog/maroof-store-verification)
- Freelance document:
  - Issued free via freelance.sa (Ministry of Human Resources and Social Development) to Saudi citizens aged 18+ (Hijri) with Absher. Valid one year.
  - Salla says the E-Commerce Law allows e-commerce without a CR once a freelance certificate is held.
  - Sources: [Salla help](https://help.salla.sa/en/article/freelance-certificate-productive-families-document-faq/k84an3n6swow9upry8xoa0xl); [Salla merchant obligations](https://help.salla.sa/en/article/merchant-ecommerce-obligations/g0cbvwqncrfmptexs580y6f7); [Salla blog](https://salla.com/en/blog/online-store-license-saudi-arabia)
  - Contradicted by noon, which says freelance-certificate registration for individual sellers is suspended. Its account: only service activities are covered, and on MoC guidance SBC has halted e-commerce registration for freelance-certificate holders. Date unclear. — [noon partners](https://support.noon.partners/portal/en/kb/articles/documents-required-to-sell-on-noon)
- Home and food:
  - Balady/MOMAH "Home Delivery Permit" has been mandatory since 1 Jul 2025 for food and non-food delivery establishments. It requires health certificates per worker and branded vehicles. — [MOMAH [PRIMARY]](https://momah.gov.sa/en/node/14986)
  - Balady "Home Services Permit" attaches to an existing commercial licence. — [Balady [PRIMARY]](https://balady.gov.sa/en/services/providing-home-services-permit)
  - Home food sellers reportedly need a Productive Families licence or a Balady home-business licence, plus a kitchen health inspection and a health certificate. — [allksago (blog, unverified)](https://allksago.com/home-based-business-in-saudi-arabia-legal-rules-profitable-ideas/)

### Inferences
- The startup itself, as a SaaS or platform provider, likely needs a CR. If it operates a marketplace, it needs its own business.sa e-store registration. Each merchant needs CR or freelance plus business.sa verification plus a business bank account (also needed for PSP settlement).
- Opportunity: "compliance onboarding" covering CR/freelance guidance, the business.sa verification checklist, mandatory store disclosures (CR number, VAT number, return policy) and auto-generated policy pages.
- Home-kitchen food sellers carry the heaviest municipal and SFDA burden. A product could track permit expiries and health certificates, but should not market itself as making unlicensed sellers legal.

### Gaps
- Current (2026) status of freelance-certificate eligibility for selling goods is unresolved. Lawyer to confirm on freelance.sa and business.sa.
- I did not retrieve the official Productive Families or home-business ("Maktabi/Manzili") licence rules or SFDA home-food rules.
- I did not verify E-Commerce Law penalty amounts (commonly cited as up to SAR 1m, but unconfirmed this session).
- I found no official business.sa verification fee.

## 4. PDPL (personal data), data residency/transfer, marketing consent, CST messaging rules

### Takeaway
The PDPL has been fully enforceable since 14 Sep 2024, and SDAIA committees are issuing decisions, including for marketing messages sent without consent. Direct marketing requires consent and an easy opt-out.

A draft amendment, in consultation 6 Oct–5 Nov 2026, would add:
- default in-Kingdom data storage;
- mandatory controller registration for anyone transferring data abroad;
- 72-hour breach notification regardless of harm;
- stricter marketing-consent evidence.

The draft is not yet in force. If adopted, it takes effect 60 days after gazetting. CST separately regulates bulk SMS: sender-ID registration, opt-in and opt-out, and licensed aggregators.

### Cited Findings
- PDPL issued Sep 2021, amended Mar 2023, in force 14 Sep 2023. The grace period ended 14 Sep 2024, so it has been fully enforceable since then. Violation committees are issuing decisions. — [Clyde & Co, Oct 2026](https://www.clydeco.com/en/insights/2026/10/sdaia-publishes-draft-amendments-to-the-pdpl); [CMS](https://cms-lawnow.com/en/ealerts/2025/09/one-year-anniversary-saudi-personal-data-protection-law)
- SDAIA committees reportedly issued 48 decisions in 2025, including penalties for marketing messages sent without consent. — [digitalprivacyregs (secondary)](https://digitalprivacyregs.com/saudi-arabia)
- Current rule: opt-in consent is required for direct marketing, and sensitive data may not be used for marketing. — [Securiti](https://securiti.ai/saudi-arabia-personal-data-protection-law/)
- 2025 draft (not finalised) proposed removing the "prior interaction" exemption from marketing consent. — [Dentons, May 2025](https://www.dentons.com/en/insights/alerts/2025/may/5/proposed-amendments-to-the-ksas-implementing-regulations-of-the-personal-data-protection-law); [Bird & Bird 2025](https://www.twobirds.com/en/insights/2025/saudi-arabia-public-consultation-on-draft-changes-to-the-data-protection-regulations)
- 2026 draft (consultation 6 Oct–5 Nov 2026 on Istitlaa). Source: [Clyde & Co](https://www.clydeco.com/en/insights/2026/10/sdaia-publishes-draft-amendments-to-the-pdpl); [Bird & Bird 2026](https://www.twobirds.com/en/insights/2026/japan/saudi-arabia-sdaia-returns-with-a-revised-draft-of-changes-to-the-data-protection-regulations); [azizme](https://azizme.com/en/blog/saudi-pdpl-draft-store-data-in-kingdom)
  - Art. 23: controllers must store personal data in KSA, though transfers remain allowed under the law.
  - Art. 24: notify SDAIA within 72h regardless of harm.
  - Art. 28: verify consent when relying on a prior relationship, keep evidence of consent, and give accessible withdrawal.
  - Art. 29: on withdrawal, stop marketing processing and destroy the derived data.
  - Art. 34: mandatory registration if core activities require processing personal data, if sensitive data is processed, or if data is transferred abroad.
  - Art. 25: broader DPIA triggers, including emerging tech and automated decisions.
  - Art. 36: answer SDAIA requests within 20 business days.
  - Privacy notices must be in the language used with data subjects, likely Arabic.
- Current cross-border transfers are governed by PDPL Art. 29 and the Transfer Regulations. — [Clyde & Co](https://www.clydeco.com/en/insights/2026/10/sdaia-publishes-draft-amendments-to-the-pdpl)
- CST bulk SMS rules (CST is the successor to CITC):
  - A2P traffic goes through licensed aggregators.
  - Sender IDs must be pre-registered, with an "AD" suffix for promotional IDs (per a vendor).
  - Promotional messages need explicit opt-in or opt-out. Consent buried in a privacy policy or contract does not count.
  - Promotional messages must include STOP/opt-out text and respect the DND list. URLs must be whitelisted.
  - Sources: [Taqnyat CST compliance guide](https://taqnyat.sa/assets/download/compliance-en.pdf); [STC-hosted CITC anti-spam regulations](https://www.stc.com.sa/content/dam/corporatesite/common/business/pdf/RegulationsforCurbingSPAMMessagesCallspdfEN.pdf); [kftelsms](https://www.kftelsms.com/blog/saudi-arabia-a2p-sms-regulations-sender-id)

### Inferences
- The startup is a processor for merchant customer data, and a controller for its own users. It needs DPAs with merchants, an Arabic privacy notice, consent capture for marketing, withdrawal handling, and a breach process.
- If the 2026 draft is adopted, as early as roughly Q1 2027:
  - Hosting customer data outside KSA (for example, US LLM APIs) triggers controller registration and transfer-compliance work.
  - A KSA-hosted stack (Saudi cloud regions) becomes a selling point.
- Opportunity: give merchants built-in consent logs, opt-out handling across SMS, WhatsApp and email, and DND-aware send windows. Small sellers who blast WhatsApp broadcasts are exactly the profile being fined.
- WhatsApp Business messaging is governed by Meta's opt-in policy plus PDPL consent. I found no CST-specific WhatsApp rule.

### Gaps
- PDPL penalty amounts (commonly cited as up to SAR 5m, doubled for repeat offences) were not verified from a primary source this session.
- The final text and adoption date of the 2026 amendments are unknown.
- I did not retrieve the current official CST SMS regulation text.
- I found no CST rule specific to WhatsApp or OTT commercial messaging.

## 5. AI rules for AI agents talking to consumers for businesses

### Takeaway
Saudi Arabia has no binding AI statute as of Oct 2026. SDAIA's AI Ethics Principles and Generative AI Guidelines for the Public (versions marked 2024/2025) are non-binding, but they set the benchmark: disclose AI involvement, be transparent and explainable, keep human oversight, and govern data. PDPL applies to all personal data the agent processes, including the draft DPIA triggers for automated decisions.

### Cited Findings
- SDAIA GenAI Guidelines for the Public:
  - They apply to all stakeholders "designing, developing, deploying, implementing, using, or being affected by GenAI systems within KSA".
  - Notification of AI-generated content helps users "differentiate between automated and human responses".
  - Source: [SDAIA [PRIMARY]](https://sdaia.gov.sa/en/SDAIA/about/Files/GenerativeAIPublicEN.pdf)
- SDAIA AI Ethics Principles include transparency and explainability toward those directly and indirectly affected. — [SDAIA [PRIMARY]](https://sdaia.gov.sa/en/SDAIA/about/Documents/ai-principles.pdf)
- The guidelines are non-binding and recommend:
  - disclosure of synthetic content;
  - provenance metadata;
  - human-in-the-loop controls;
  - data governance.
  - Source: [regulations.ai](https://regulations.ai/regulations/saudi-arabia-2024-01-generative-ai-guidelines-public)
- Chatbot disclosure comes from principles and guidelines that carry no direct penalties. — [modeer360, Sep 2026](https://modeer360.com/en/blog/ai-disclosure-customers)
- A vendor claims users must be told they are talking to AI and be offered a human. This is not official text. — [gmcsco](https://gmcsco.com/ai-chatbot-compliance-with-sdaia-in-ksa-2026/)
- There is a separate SDAIA GenAI guideline for government use. — [SDAIA](https://sdaia.gov.sa/en/SDAIA/about/Files/GenAIGuidelinesForGovernmentENCompressed.pdf)

### Inferences
- Best practice for the AI agent:
  - Label it as AI, in Arabic and English.
  - Offer a human handoff to the merchant.
  - Log conversations.
  - Do not let the AI make binding offers or refund decisions without merchant-set rules.
  - Treat customer chats as personal data under PDPL.
- Liability for AI misstatements (price, returns) likely falls on the merchant under E-Commerce Law disclosure duties. The startup's contracts should allocate this. Lawyer to confirm.

### Gaps
- I could not confirm the exact wording or whether there is a binding human-handoff requirement. Read the SDAIA PDFs in full.
- I found no sector-specific rule on AI customer service or AI-driven marketing messages.

## 6. Consumer protection: returns, refunds, COD

### Takeaway
Under the E-Commerce Law Implementing Regulations, consumers can cancel and get a full refund within 7 days of receiving goods, if the goods are unused. The consumer pays return costs unless agreed otherwise. There are exclusions such as custom-made goods, software/media and price-volatile goods like gold. Sellers must publish a return and exchange policy. I found no specific COD regulation.

### Cited Findings
- Cancellation right: 7 days from receipt of goods, or from conclusion of a service agreement, for a full refund if not used. The consumer bears return cost unless agreed otherwise. — [Lexology](https://www.lexology.com/library/detail.aspx?g=ca0bc2f5-ff72-4bf8-8d11-0a5d198de6fd); [Kadasa](https://kadasa.com.sa/saudi-arabian-e-commerce-law-a-step-towards-consumer-protection/)
  - Some sources say 7 days from purchase. — [raghdan](https://raghdan.sa/en/news/your-rights-when-shopping-from-online-stores-in-saudi-arabia-2025-delayed-shipping-money-refunds-detecting-fake-stores-and-everything-you-need-to-know/)
- Exclusions: custom-made goods; CDs, DVDs and software; newspapers and books; transport, catering and accommodation; goods priced on fluctuating markets such as gold and silver. Rights for faulty goods are unaffected. — [Lexology](https://www.lexology.com/library/detail.aspx?g=ca0bc2f5-ff72-4bf8-8d11-0a5d198de6fd)
- Sellers must have a return and exchange policy. Consumers have 24 hours to amend order mistakes. — [origami](https://origami.sa/en/blog/saudi-ecommerce-law-2026-maroof-compliance/); [Arab News](https://www.arabnews.com/node/1696931/saudi-arabia)

### Inferences
- A product can auto-generate compliant return and exchange policies, and enforce 7-day windows and refund workflows (through the PSP).
- COD cash collected by couriers is outside the SAMA payment-service question as long as the courier remits to the merchant. If the startup aggregates COD remittances itself, that may be a payment service. Lawyer to confirm.

### Gaps
- I found no official COD-specific rules (fees, remittance timelines).
- Refund timing obligations (days to refund) were not confirmed.
- Late-delivery cancellation rights (often cited as cancellation after 15 days of delay) were not verified.

## Summary table: licences and burdens (synthesis of above)

| Who | Needs | Source section |
|---|---|---|
| Startup (SaaS orchestrator, no fund-holding) | CR. Possibly a Saudi Payments technical permit. PDPL compliance (and SDAIA registration if the draft passes and data goes abroad). Its own VAT/ZATCA. | 2, 4 |
| Startup holding or settling merchant funds | SAMA PI/EMI licence (Micro PI from SAR 1m capital) or Sandbox | 2 |
| Each merchant | CR or freelance document (goods-selling eligibility disputed), business.sa verification, business bank account, PSP merchant account (KYC by PSP), VAT if above SAR 375k, Fatoora Phase 2 if notified (down to SAR 187.5k by 1 Feb 2027), return policy, PDPL marketing consent, CST sender ID for SMS | 1, 3, 4, 6 |
| Home food sellers | Productive Families or Balady home licence, health certificates, Home Delivery Permit (since 1 Jul 2025) | 3 |

Product-absorbable burdens, ranked by near-term urgency:
1. Fatoora Phase 2 e-invoicing for Wave 25 micro-merchants, due 1 Feb 2027.
2. PDPL marketing consent and opt-out evidence, plus possible data localisation from 2027.
3. business.sa verification and compliant store disclosures and return policies.
4. VAT threshold monitoring.
5. CST sender-ID and opt-out handling.
6. AI disclosure and human handoff.
