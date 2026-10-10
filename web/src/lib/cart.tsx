import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type CartItem = {
  listingId: string;
  title: string;
  priceCents: number;
  currency: string;
  quantity: number;
  maxQuantity: number;
  fulfillment: "pickup" | "delivery";
  pickupAvailable: boolean;
  deliveryAvailable: boolean;
  coverUrl: string | null;
};

type Cart = {
  items: CartItem[];
  count: number;
  add: (item: CartItem) => void;
  update: (listingId: string, patch: Partial<CartItem>) => void;
  remove: (listingId: string) => void;
  clear: () => void;
};

const KEY = "walashy.cart";
const Ctx = createContext<Cart | null>(null);

function load(): CartItem[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
}

/** The cart lives on the device; prices and stock are always re-checked by the server at checkout. */
export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>(load);
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(items));
    } catch {
      /* storage unavailable: cart lasts for this visit */
    }
  }, [items]);
  const add = useCallback((item: CartItem) => {
    setItems((prev) => {
      const existing = prev.find((i) => i.listingId === item.listingId);
      if (!existing) return [...prev, item];
      return prev.map((i) => (i.listingId === item.listingId ? { ...i, quantity: Math.min(i.maxQuantity, i.quantity + item.quantity) } : i));
    });
  }, []);
  const update = useCallback((id: string, patch: Partial<CartItem>) => setItems((prev) => prev.map((i) => (i.listingId === id ? { ...i, ...patch } : i))), []);
  const remove = useCallback((id: string) => setItems((prev) => prev.filter((i) => i.listingId !== id)), []);
  const clear = useCallback(() => setItems([]), []);
  const value = useMemo(() => ({ items, count: items.reduce((n, i) => n + i.quantity, 0), add, update, remove, clear }), [items, add, update, remove, clear]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCart() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useCart outside provider");
  return v;
}
