import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { api, ApiError } from "../../lib/api";
import { useSession } from "../../lib/session";
import { useAsync } from "../../lib/useAsync";
import { IconChevronDown, IconPlus, IconSearch, IconX } from "../../ui/icons";
import { AsyncButton, ConfirmDialog, ErrorState, useToast } from "../../ui/kit";
import { Drawer, useA } from "./ui";
import { useAdminCounts } from "./nav";

// The store's browse tabs as one outline: brand ▸ series ▸ model. Drag to reorder, click a name to rename it,
// the eye shows or hides it, and the strip on top shows the tabs exactly as buyers will see them.
// Every change applies at once and can be undone from the bar at the bottom.

type Base = { labelEn: string; labelAr: string; position: number; visible: boolean };
type Model = Base & { id: string; name: string; seriesId: string; needsReview: boolean };
type Series = Base & { id: string; name: string; brandId: string; needsReview: boolean; models: Model[] };
type Brand = Base & { id: string; name: string; category: string; needsReview: boolean; series: Series[] };
type Category = Base & { key: string; brands: Brand[] };
type Data = { tree: Category[]; usage: Record<string, { products: number; activeListings: number }> };
type Level = "categories" | "brands" | "series" | "models";
type Node = Base & { id: string; name: string; needsReview: boolean };
type Undo = { message: string; run: () => Promise<unknown> };

/**
 * The name sellers type for a new entry, from its short label: "16 Plus" under "iPhone 16" → "iPhone 16 Plus".
 * Learned from a sibling whose name ends with its label, else from the parent's own name.
 */
function fullName(label: string, siblings: Node[], parent?: { name: string; labelEn: string }) {
  for (const s of siblings) {
    if (s.name.length > s.labelEn.length && s.name.toLowerCase().endsWith(s.labelEn.toLowerCase())) return s.name.slice(0, s.name.length - s.labelEn.length) + label;
  }
  if (parent && parent.name.length > parent.labelEn.length && parent.name.toLowerCase().endsWith(parent.labelEn.toLowerCase()))
    return parent.name.slice(0, parent.name.length - parent.labelEn.length) + label;
  return label;
}

const matches = (n: Node, q: string) => [n.labelAr, n.labelEn, n.name].some((s) => s.toLowerCase().includes(q));

export function Catalog() {
  const { ta, locale } = useA();
  const { me } = useSession();
  const canEdit = me?.staffRole === "admin";
  const toast = useToast();
  const { refresh: refreshCounts } = useAdminCounts();
  const { data, error, reload } = useAsync(() => api<Data>("/api/admin/catalog"), []);
  const [catKey, setCatKey] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [reviewOnly, setReviewOnly] = useState(false);
  const [details, setDetails] = useState<{ level: "brands" | "series" | "models"; id: string } | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [focus, setFocus] = useState<{ brand?: string; series?: string }>({});

  const tree = data?.tree ?? [];
  const cat = tree.find((c) => c.key === catKey) ?? tree[0];
  const q = query.trim().toLowerCase();
  const reviewCount = tree.flatMap((c) => c.brands.flatMap((b) => [b, ...b.series, ...b.series.flatMap((s) => s.models)])).filter((n) => n.needsReview).length;
  const label = (n: Base) => (locale === "ar" ? n.labelAr : n.labelEn);
  const other = (n: Base) => (locale === "ar" ? n.labelEn : n.labelAr);
  const listed = (id: string) => data?.usage[id]?.activeListings ?? 0;

  /** Runs a change against the server, refreshes, and offers to undo it. */
  const apply = async (call: () => Promise<unknown>, undoable?: Undo) => {
    try {
      await call();
      await reload();
      refreshCounts();
      if (undoable) setUndo(undoable);
    } catch (e) {
      toast(ta("failed", { m: (e as ApiError).message }));
      await reload();
    }
  };
  const patch = (level: Level, id: string, body: Record<string, unknown>) => api(`/api/admin/catalog/${level}/${id}`, { method: "PATCH", body });

  const toggle = (level: Level, n: Node) =>
    apply(() => patch(level, n.id, { visible: !n.visible }), {
      message: ta(n.visible ? "cat.hiddenMsg" : "cat.shownMsg", { n: label(n) }),
      run: () => patch(level, n.id, { visible: n.visible }),
    });
  const rename = (level: Level, n: Node, labelAr: string, labelEn: string) =>
    apply(() => patch(level, n.id, { labelAr, labelEn }), {
      message: ta("cat.renamedMsg", { n: labelAr }),
      run: () => patch(level, n.id, { labelAr: n.labelAr, labelEn: n.labelEn }),
    });
  const reorder = (level: Level, before: Node[], after: Node[]) => {
    return apply(() => api(`/api/admin/catalog/${level}/order`, { method: "PUT", body: { ids: after.map((x) => x.id) } }), {
      message: ta("cat.movedMsg"),
      run: () => api(`/api/admin/catalog/${level}/order`, { method: "PUT", body: { ids: before.map((x) => x.id) } }),
    });
  };
  const add = async (level: "brands" | "series" | "models", parentId: string, items: { name: string; labelAr: string; labelEn: string }[]) => {
    const created: string[] = [];
    await apply(
      async () => {
        for (const it of items) created.push((await api<{ id: string }>(`/api/admin/catalog/${level}`, { body: { parentId, ...it } })).id);
      },
      { message: ta("cat.addedMsg", { n: items.length }), run: async () => { for (const id of created) await api(`/api/admin/catalog/${level}/${id}`, { method: "DELETE" }); } },
    );
  };

  // What the outline shows: everything, or only what matches the search / needs review, with its parents.
  const show = (n: Node, kids: Node[] = []) => (!q || matches(n, q) || kids.some((k) => matches(k, q))) && (!reviewOnly || n.needsReview || kids.some((k) => k.needsReview));
  const isOpen = (id: string) => !!q || reviewOnly || open.has(id);
  const flip = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  if (error) return <ErrorState error={error} onRetry={reload} />;
  const brand = cat?.brands.find((b) => b.id === focus.brand);
  const series = brand?.series.find((s) => s.id === focus.series);
  const detailNode = details && findNode(tree, details.level, details.id);

  return (
    <div className="admin-page catalog-page">
      <div className="admin-head">
        <h1>{ta("catalog")}</h1>
        {canEdit && cat && <AddBrand onAdd={(labelAr, labelEn) => add("brands", cat.key, [{ name: labelEn, labelEn, labelAr }])} />}
      </div>

      {tree.length > 1 && (
        <div className="cat-cats" role="tablist" aria-label={ta("catalog.categories")}>
          {tree.map((c) => (
            <div key={c.key} className={`cat-cat${c.key === cat?.key ? " on" : ""}${c.visible ? "" : " off"}`}>
              <button role="tab" aria-selected={c.key === cat?.key} onClick={() => { setCatKey(c.key); setFocus({}); }}>
                {label(c)} {!c.visible && <span className="pill">{ta("cat.closed")}</span>}
              </button>
              {canEdit && <EyeButton on={c.visible} label={label(c)} onClick={() => toggle("categories", { ...c, id: c.key, name: c.key, needsReview: false })} closedLabel />}
            </div>
          ))}
        </div>
      )}

      {cat && <StorePreview cat={cat} brand={brand} series={series} label={label} onPick={setFocus} onOpen={(id) => setOpen((s) => new Set(s).add(id))} />}

      <div className="cat-toolbar">
        <label className="cat-search">
          <IconSearch size={18} />
          <span className="sr-only">{ta("search")}</span>
          <input className="input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={ta("cat.searchPh")} dir="auto" />
        </label>
        {reviewCount > 0 && (
          <button className={`chip${reviewOnly ? "" : " review-chip"}`} aria-pressed={reviewOnly} onClick={() => setReviewOnly((v) => !v)}>
            {ta("cat.needsReview")} <span className="nav-badge num">{reviewCount}</span>
          </button>
        )}
      </div>

      <ol className="cat-tree" aria-label={ta("catalog")}>
        {cat?.brands.filter((b) => show(b, [...b.series, ...b.series.flatMap((s) => s.models)])).map((b) => (
          <li key={b.id}>
            <Row
              level="brands" node={b} depth={0} siblings={cat.brands} index={cat.brands.indexOf(b)} canEdit={canEdit && !q && !reviewOnly}
              expanded={isOpen(b.id)} onExpand={() => { flip(b.id); setFocus({ brand: b.id }); }} hasKids
              count={b.series.reduce((n, s) => n + s.models.reduce((m, x) => m + listed(x.id), 0), 0)}
              label={label} other={other} onToggle={toggle} onRename={rename} onReorder={reorder} onDetails={() => setDetails({ level: "brands", id: b.id })}
              onReview={(visible) => apply(() => patch("brands", b.id, visible ? { visible: true } : { reviewed: true }))}
            />
            {isOpen(b.id) && (
              <ol>
                {b.series.filter((s) => show(s, s.models)).map((s) => (
                  <li key={s.id}>
                    <Row
                      level="series" node={s} depth={1} siblings={b.series} index={b.series.indexOf(s)} canEdit={canEdit && !q && !reviewOnly}
                      expanded={isOpen(s.id)} onExpand={() => { flip(s.id); setFocus({ brand: b.id, series: s.id }); }} hasKids
                      count={s.models.reduce((m, x) => m + listed(x.id), 0)}
                      label={label} other={other} onToggle={toggle} onRename={rename} onReorder={reorder} onDetails={() => setDetails({ level: "series", id: s.id })}
                      onReview={(visible) => apply(() => patch("series", s.id, visible ? { visible: true } : { reviewed: true }))}
                    />
                    {isOpen(s.id) && (
                      <ol>
                        {s.models.filter((m) => show(m)).map((m) => (
                          <li key={m.id}>
                            <Row
                              level="models" node={m} depth={2} siblings={s.models} index={s.models.indexOf(m)} canEdit={canEdit && !q && !reviewOnly}
                              count={listed(m.id)} label={label} other={other} onToggle={toggle} onRename={rename} onReorder={reorder}
                              onDetails={() => setDetails({ level: "models", id: m.id })}
                              onReview={(visible) => apply(() => patch("models", m.id, visible ? { visible: true } : { reviewed: true }))}
                            />
                          </li>
                        ))}
                        {canEdit && !q && !reviewOnly && (
                          <li><QuickAdd depth={2} placeholder={ta("cat.addModelsPh")} onAdd={(labels) => add("models", s.id, labels.map((l) => ({ labelAr: l, labelEn: l, name: fullName(l, s.models, s) })))} /></li>
                        )}
                      </ol>
                    )}
                  </li>
                ))}
                {canEdit && !q && !reviewOnly && (
                  <li><QuickAdd depth={1} placeholder={ta("cat.addSeriesPh")} onAdd={(labels) => add("series", b.id, labels.map((l) => ({ labelAr: l, labelEn: l, name: fullName(l, b.series) })))} /></li>
                )}
              </ol>
            )}
          </li>
        ))}
      </ol>
      {cat && cat.brands.length === 0 && <p className="muted">{ta("catalog.emptyBrands")}</p>}
      {(q || reviewOnly) && cat && !cat.brands.some((b) => show(b, [...b.series, ...b.series.flatMap((s) => s.models)])) && <p className="muted">{ta("noResults")}</p>}

      {details && detailNode && cat && (
        <Details
          level={details.level} node={detailNode} cat={cat} canEdit={canEdit} listings={details.level === "models" ? listed(details.id) : 0}
          onClose={() => setDetails(null)}
          onDone={async () => { setDetails(null); await reload(); refreshCounts(); toast(ta("saved")); }}
        />
      )}

      {undo && <UndoBar undo={undo} onDone={() => setUndo(null)} onUndo={async () => { const u = undo; setUndo(null); await apply(u.run); }} />}
    </div>
  );
}

function findNode(tree: Category[], level: "brands" | "series" | "models", id: string): Node | null {
  for (const c of tree)
    for (const b of c.brands) {
      if (level === "brands" && b.id === id) return b;
      for (const s of b.series) {
        if (level === "series" && s.id === id) return s;
        for (const m of s.models) if (level === "models" && m.id === id) return m;
      }
    }
  return null;
}

/** The tabs buyers will see for this category, live. Picking a tab here opens it in the outline below. */
function StorePreview({ cat, brand, series, label, onPick, onOpen }: {
  cat: Category; brand?: Brand; series?: Series; label: (n: Base) => string;
  onPick: (f: { brand?: string; series?: string }) => void; onOpen: (id: string) => void;
}) {
  const { ta } = useA();
  const brands = cat.brands.filter((b) => b.visible);
  const seriesRow = brand?.series.filter((s) => s.visible) ?? [];
  const modelsRow = series?.models.filter((m) => m.visible) ?? [];
  return (
    <section className="cat-preview" aria-label={ta("cat.preview")}>
      <div className="cat-preview-head">
        <span>{ta("cat.preview")}</span>
        {!cat.visible && <span className="pill warn">{ta("cat.closedHint")}</span>}
      </div>
      <div className="cat-preview-row">
        <span className={`tab-like${brand ? "" : " on"}`}>{ta("cat.all")}</span>
        {brands.map((b) => (
          <button key={b.id} className={`tab-like${brand?.id === b.id ? " on" : ""}`} onClick={() => { onPick({ brand: b.id }); onOpen(b.id); }}>{label(b)}</button>
        ))}
      </div>
      {brand && seriesRow.length > 0 && (
        <div className="cat-preview-row">
          <span className="tab-like">{ta("cat.allModels")}</span>
          {seriesRow.map((s) => (
            <button key={s.id} className={`tab-like${series?.id === s.id ? " on" : ""}`} onClick={() => { onPick({ brand: brand.id, series: s.id }); onOpen(brand.id); onOpen(s.id); }}><bdi>{label(s)}</bdi></button>
          ))}
        </div>
      )}
      {series && modelsRow.length > 1 && (
        <div className="cat-preview-row">
          <span className="tab-like">{ta("cat.allOf", { s: label(series) })}</span>
          {modelsRow.map((m) => <span key={m.id} className="tab-like"><bdi>{label(m)}</bdi></span>)}
        </div>
      )}
      {!brand && <p className="tiny muted">{ta("cat.previewHint")}</p>}
    </section>
  );
}

function EyeButton({ on, label, onClick, closedLabel }: { on: boolean; label: string; onClick: () => void; closedLabel?: boolean }) {
  const { ta } = useA();
  const text = on ? ta(closedLabel ? "cat.closeIt" : "cat.hideIt", { n: label }) : ta(closedLabel ? "cat.openIt" : "cat.showIt", { n: label });
  return (
    <button type="button" className={`eye-btn${on ? "" : " off"}`} onClick={onClick} aria-pressed={on} aria-label={text} title={text}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
        {on ? <circle cx="12" cy="12" r="3" /> : <path d="M3 3l18 18" />}
      </svg>
    </button>
  );
}

type RowProps = {
  level: "brands" | "series" | "models"; node: Node; depth: number; siblings: Node[]; index: number; canEdit: boolean;
  expanded?: boolean; onExpand?: () => void; hasKids?: boolean; count: number;
  label: (n: Base) => string; other: (n: Base) => string;
  onToggle: (level: Level, n: Node) => void; onRename: (level: Level, n: Node, ar: string, en: string) => void;
  onReorder: (level: Level, before: Node[], after: Node[]) => void; onDetails: () => void; onReview: (show: boolean) => void;
};

let dragging: { level: string; id: string } | null = null;

function Row(p: RowProps) {
  const { ta } = useA();
  const { node: n } = p;
  const [editing, setEditing] = useState(false);
  const [ar, setAr] = useState(n.labelAr);
  const [en, setEn] = useState(n.labelEn);
  const [drop, setDrop] = useState<"before" | "after" | null>(null);
  const [draggable, setDraggable] = useState(false);
  useEffect(() => { setAr(n.labelAr); setEn(n.labelEn); }, [n.labelAr, n.labelEn]);

  const moveTo = (to: number) => {
    if (to < 0 || to >= p.siblings.length || to === p.index) return;
    const after = [...p.siblings];
    const [item] = after.splice(p.index, 1);
    after.splice(to, 0, item!);
    p.onReorder(p.level, p.siblings, after);
  };
  const save = () => {
    setEditing(false);
    if (ar.trim() && en.trim() && (ar.trim() !== n.labelAr || en.trim() !== n.labelEn)) p.onRename(p.level, n, ar.trim(), en.trim());
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Enter") save();
    if (e.key === "Escape") { setAr(n.labelAr); setEn(n.labelEn); setEditing(false); }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    const from = dragging;
    setDrop(null);
    if (!from || from.level !== p.level || from.id === n.id) return;
    const after = p.siblings.filter((x) => x.id !== from.id);
    const moved = p.siblings.find((x) => x.id === from.id);
    if (!moved) return; // only within the same parent; use Details → Move for other parents
    const at = after.findIndex((x) => x.id === n.id) + (drop === "after" ? 1 : 0);
    after.splice(at, 0, moved);
    p.onReorder(p.level, p.siblings, after);
  };

  return (
    <div
      className={`cat-row depth-${p.depth}${n.visible ? "" : " off"}${n.needsReview ? " review" : ""}${drop ? ` drop-${drop}` : ""}`}
      draggable={p.canEdit && draggable}
      onDragStart={(e) => { dragging = { level: p.level, id: n.id }; e.dataTransfer.effectAllowed = "move"; }}
      onDragEnd={() => { dragging = null; setDraggable(false); setDrop(null); }}
      onDragOver={(e) => {
        if (!dragging || dragging.level !== p.level || !p.siblings.some((x) => x.id === dragging!.id)) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        setDrop(e.clientY < r.top + r.height / 2 ? "before" : "after");
      }}
      onDragLeave={() => setDrop(null)}
      onDrop={onDrop}
    >
      {p.canEdit ? (
        <button
          type="button" className="drag-handle" aria-label={ta("cat.dragHint", { n: p.label(n) })} title={ta("cat.dragHint", { n: p.label(n) })}
          onMouseDown={() => setDraggable(true)} onMouseUp={() => setDraggable(false)}
          onKeyDown={(e) => { if (e.key === "ArrowUp") { e.preventDefault(); moveTo(p.index - 1); } if (e.key === "ArrowDown") { e.preventDefault(); moveTo(p.index + 1); } }}
        >
          <svg width="14" height="20" viewBox="0 0 14 20" aria-hidden><g fill="currentColor">{[4, 10, 16].flatMap((y) => [<circle key={`a${y}`} cx="4" cy={y} r="1.6" />, <circle key={`b${y}`} cx="10" cy={y} r="1.6" />])}</g></svg>
        </button>
      ) : <span className="drag-space" />}

      {p.hasKids ? (
        <button type="button" className={`expander${p.expanded ? " open" : ""}`} onClick={p.onExpand} aria-expanded={p.expanded} aria-label={p.label(n)}>
          <IconChevronDown size={16} />
        </button>
      ) : <span className="expander-space" />}

      {editing ? (
        <span className="cat-edit">
          <input className="input sm" value={ar} onChange={(e) => setAr(e.target.value)} onKeyDown={keys} dir="auto" aria-label={ta("catalog.labelAr")} autoFocus />
          <input className="input sm" value={en} onChange={(e) => setEn(e.target.value)} onKeyDown={keys} dir="ltr" aria-label={ta("catalog.labelEn")} />
          <button type="button" className="btn sm primary" onClick={save}>{ta("save")}</button>
          <button type="button" className="icon-btn sm" onClick={() => { setAr(n.labelAr); setEn(n.labelEn); setEditing(false); }} aria-label={ta("cancel")}><IconX size={16} /></button>
        </span>
      ) : (
        <button type="button" className="cat-label" onClick={() => (p.canEdit ? setEditing(true) : p.onExpand?.())} title={p.canEdit ? ta("cat.clickRename") : undefined}>
          <b dir="auto"><bdi>{p.label(n)}</bdi></b>
          {p.other(n) !== p.label(n) && <span className="muted" dir="auto"><bdi>{p.other(n)}</bdi></span>}
        </button>
      )}

      <span className="cat-meta">
        {n.needsReview && <span className="pill warn">{ta("catalog.new")}</span>}
        {!n.visible && !n.needsReview && <span className="pill">{ta("catalog.hidden")}</span>}
        {p.count > 0 && <span className="small muted num">{ta("catalog.listings", { n: p.count })}</span>}
      </span>

      {n.needsReview && p.canEdit ? (
        <span className="cat-review">
          <button type="button" className="btn sm primary" onClick={() => p.onReview(true)}>{ta("catalog.approve")}</button>
          <button type="button" className="btn sm" onClick={() => p.onReview(false)}>{ta("catalog.keepHidden")}</button>
        </span>
      ) : p.canEdit ? (
        <EyeButton on={n.visible} label={p.label(n)} onClick={() => p.onToggle(p.level, n)} />
      ) : null}
      {p.canEdit && (
        <button type="button" className="btn sm ghost more-btn" onClick={p.onDetails} aria-label={ta("cat.more", { n: p.label(n) })}>
          {ta("cat.moreShort")}
        </button>
      )}
    </div>
  );
}

/** Adds several entries at once: "16e, 16 Plus" → two models, named like their siblings. */
function QuickAdd({ depth, placeholder, onAdd }: { depth: number; placeholder: string; onAdd: (labels: string[]) => Promise<unknown> }) {
  const { ta } = useA();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const labels = text.split(/[,،\n]/).map((s) => s.trim()).filter(Boolean);
  if (!open)
    return (
      <button type="button" className={`cat-add depth-${depth}`} onClick={() => setOpen(true)}>
        <IconPlus size={16} /> {placeholder}
      </button>
    );
  return (
    <form className={`cat-add-form depth-${depth}`} onSubmit={async (e) => { e.preventDefault(); if (!labels.length) return; await onAdd(labels); setText(""); setOpen(false); }}>
      <input className="input sm" value={text} onChange={(e) => setText(e.target.value)} placeholder={ta("cat.addManyPh")} dir="auto" autoFocus onKeyDown={(e) => e.key === "Escape" && setOpen(false)} />
      <button className="btn sm primary" disabled={!labels.length}>{labels.length > 1 ? ta("cat.addN", { n: labels.length }) : ta("catalog.add")}</button>
      <button type="button" className="btn sm ghost" onClick={() => setOpen(false)}>{ta("cancel")}</button>
    </form>
  );
}

function AddBrand({ onAdd }: { onAdd: (labelAr: string, labelEn: string) => Promise<unknown> }) {
  const { ta } = useA();
  const [open, setOpen] = useState(false);
  const [ar, setAr] = useState("");
  const [en, setEn] = useState("");
  if (!open) return <button className="btn sm" onClick={() => setOpen(true)}><IconPlus size={16} /> {ta("cat.addBrand")}</button>;
  return (
    <form className="row wrap" onSubmit={async (e) => { e.preventDefault(); if (!en.trim()) return; await onAdd(ar.trim() || en.trim(), en.trim()); setAr(""); setEn(""); setOpen(false); }}>
      <input className="input sm" value={en} onChange={(e) => setEn(e.target.value)} placeholder={ta("cat.brandEnPh")} dir="ltr" autoFocus aria-label={ta("catalog.labelEn")} />
      <input className="input sm" value={ar} onChange={(e) => setAr(e.target.value)} placeholder={ta("cat.brandArPh")} dir="rtl" aria-label={ta("catalog.labelAr")} />
      <button className="btn sm primary" disabled={!en.trim()}>{ta("catalog.add")}</button>
      <button type="button" className="btn sm ghost" onClick={() => setOpen(false)}>{ta("cancel")}</button>
    </form>
  );
}

/** Less frequent changes: the name sellers type, moving, merging duplicates, deleting. */
function Details({ level, node, cat, canEdit, listings, onClose, onDone }: {
  level: "brands" | "series" | "models"; node: Node; cat: Category; canEdit: boolean; listings: number; onClose: () => void; onDone: () => Promise<void>;
}) {
  const { ta } = useA();
  const toast = useToast();
  const [name, setName] = useState(node.name);
  const [parent, setParent] = useState("");
  const [into, setInto] = useState("");
  const [confirming, setConfirming] = useState(false);
  const parents = useMemo(
    () => (level === "series" ? cat.brands.map((b) => ({ id: b.id, label: b.labelEn })) : level === "models" ? cat.brands.flatMap((b) => b.series.map((s) => ({ id: s.id, label: `${b.labelEn} › ${s.labelEn}` }))) : []),
    [level, cat],
  );
  const twins = level === "models" ? cat.brands.flatMap((b) => b.series.flatMap((s) => s.models.map((m) => ({ id: m.id, label: `${b.labelEn} › ${m.name}` })))).filter((m) => m.id !== node.id) : [];
  const call = async (fn: () => Promise<unknown>) => {
    try { await fn(); await onDone(); } catch (e) { toast(ta("failed", { m: (e as ApiError).message })); }
  };
  const url = `/api/admin/catalog/${level}/${node.id}`;
  return (
    <Drawer open title={node.labelEn || node.name} onClose={onClose}>
      <div className="stack-lg">
        <section className="stack">
          <label className="field">
            <span className="label">{ta("catalog.name")}</span>
            <input className="input" dir="ltr" value={name} onChange={(e) => setName(e.target.value)} disabled={!canEdit} />
            <span className="small muted">{ta(level === "brands" ? "catalog.nameHint.brands" : level === "series" ? "catalog.nameHint.series" : "catalog.nameHint.models")}</span>
          </label>
          {canEdit && <AsyncButton className="btn" disabled={!name.trim() || name.trim() === node.name} onClick={() => call(() => api(url, { method: "PATCH", body: { name: name.trim() } }))}>{ta("save")}</AsyncButton>}
        </section>
        {canEdit && parents.length > 1 && (
          <section className="stack">
            <label className="field">
              <span className="label">{ta(level === "series" ? "cat.moveToBrand" : "cat.moveToSeries")}</span>
              <select className="input" value={parent} onChange={(e) => setParent(e.target.value)}>
                <option value="">—</option>
                {parents.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
              </select>
            </label>
            <AsyncButton className="btn" disabled={!parent} onClick={() => call(() => api(url, { method: "PATCH", body: { parentId: parent } }))}>{ta("cat.move")}</AsyncButton>
          </section>
        )}
        {canEdit && twins.length > 0 && (
          <section className="stack">
            <b>{ta("catalog.merge")}</b>
            <p className="small muted">{ta("catalog.mergeHint")}</p>
            <select className="input" value={into} onChange={(e) => setInto(e.target.value)}>
              <option value="">{ta("catalog.mergePick")}</option>
              {twins.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select>
            <AsyncButton className="btn" disabled={!into} onClick={() => call(() => api(`/api/admin/catalog/models/${node.id}/merge`, { body: { into } }))}>{ta("catalog.mergeDo")}</AsyncButton>
          </section>
        )}
        {canEdit && (
          <section className="stack">
            <button className="btn danger" onClick={() => setConfirming(true)}>{ta("catalog.delete")}</button>
            {level === "models" && listings > 0 && <p className="small muted">{ta("catalog.deleteInUse")}</p>}
          </section>
        )}
      </div>
      <ConfirmDialog
        open={confirming}
        title={ta("cat.deleteTitle", { n: node.labelEn || node.name })}
        body={ta("cat.deleteBody")}
        confirmLabel={ta("catalog.delete")}
        onClose={() => setConfirming(false)}
        onConfirm={() => call(() => api(url, { method: "DELETE" }))}
      />
    </Drawer>
  );
}

function UndoBar({ undo, onUndo, onDone }: { undo: Undo; onUndo: () => void; onDone: () => void }) {
  const { ta } = useA();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    timer.current = setTimeout(onDone, 8000);
    return () => clearTimeout(timer.current);
  }, [undo, onDone]);
  return (
    <div className="undo-bar" role="status">
      <span>{undo.message}</span>
      <button className="btn sm" onClick={onUndo}>{ta("cat.undo")}</button>
    </div>
  );
}

