// Admin-only icons, from the same Lucide set as the store (web/src/ui/icons.tsx), same stroke and size rules.
import {
  Activity,
  ChartColumn,
  CreditCard,
  FolderTree,
  Globe,
  HandCoins,
  LifeBuoy,
  GalleryHorizontal,
  LayoutGrid,
  LogOut,
  Menu,
  Package,
  ReceiptText,
  RefreshCw,
  ScrollText,
  Settings,
  ShieldCheck,
  Smartphone,
  Store,
  Tag,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";

const make = (Icon: LucideIcon) =>
  function AdminIcon({ size = 18, className }: { size?: number; className?: string }) {
    return <Icon size={size} strokeWidth={1.9} className={className} aria-hidden />;
  };

export const NAV_ICONS = {
  dashboard: make(LayoutGrid),
  reports: make(ChartColumn),
  moderation: make(ShieldCheck),
  listings: make(Tag),
  catalog: make(FolderTree),
  banners: make(GalleryHorizontal),
  products: make(Smartphone),
  users: make(Users),
  orders: make(Package),
  offers: make(HandCoins),
  support: make(LifeBuoy),
  payments: make(CreditCard),
  settings: make(Settings),
  audit: make(ScrollText),
  systemHealth: make(Activity),
} as const;

export const AIconGlobe = make(Globe);
export const AIconLogout = make(LogOut);
export const AIconMenu = make(Menu);
export const AIconAccount = make(UserRound);
export const AIconStore = make(Store);
export const AIconRefresh = make(RefreshCw);
export const AIconReceipt = make(ReceiptText);
