// Couriers sellers use in Saudi Arabia, with the public page where a buyer can follow a parcel.
// {n} is replaced by the tracking number. Where a courier's page can't take the number in its address,
// the buyer gets the tracking page and the number to paste. Check these links when a courier changes its site.
export const CARRIERS = {
  smsa: { name: { en: "SMSA Express", ar: "سمسا" }, url: "https://www.smsaexpress.com/trackingdetails?tracknumbers={n}" },
  aramex: { name: { en: "Aramex", ar: "أرامكس" }, url: "https://www.aramex.com/sa/en/track/results?ShipmentNumber={n}" },
  spl: { name: { en: "Saudi Post (SPL)", ar: "سبل (البريد السعودي)" }, url: "https://splonline.com.sa/en/" },
  jt: { name: { en: "J&T Express", ar: "جي آند تي" }, url: "https://www.jtexpress.sa/" },
  naqel: { name: { en: "Naqel Express", ar: "ناقل إكسبرس" }, url: "https://www.naqelexpress.com/" },
  dhl: { name: { en: "DHL Express", ar: "دي إتش إل" }, url: "https://www.dhl.com/sa-en/home/tracking/tracking-express.html?submit=1&tracking-id={n}" },
  aymakan: { name: { en: "AyMakan", ar: "أي مكان" }, url: "https://aymakan.com.sa/" },
  other: { name: { en: "Other courier", ar: "شركة شحن أخرى" }, url: null },
} as const satisfies Record<string, { name: { en: string; ar: string }; url: string | null }>;

export type Carrier = keyof typeof CARRIERS;
export const CARRIER_KEYS = Object.keys(CARRIERS) as Carrier[];

export function trackingUrl(carrier: string | null, number: string | null): string | null {
  const c = carrier ? CARRIERS[carrier as Carrier] : null;
  if (!c?.url || !number) return null;
  return c.url.replace("{n}", encodeURIComponent(number));
}
