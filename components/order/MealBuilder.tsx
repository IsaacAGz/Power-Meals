"use client";

import { useId, useState } from "react";
import { CaretDown, CheckCircle, CircleNotch } from "@phosphor-icons/react";
import { findTemplateFor, resolveMeal } from "@/lib/catalog/pricing";
import {
  portionLabels,
  styleLabels,
  type CartItem,
  type Catalog,
  type MealSelection,
  type MealTemplate,
  type PlateStyle,
  type PortionSize,
  type Salsa,
} from "@/lib/catalog/types";
import { formatCents } from "@/lib/format";
import { buttonPrimary, inputClass, textLink } from "@/lib/ui";
import { FormField } from "../FormField";
import { ChoiceGroup } from "./ChoiceGroup";

type OpenRow = {
  base: string;
  protein: string;
  size: PortionSize | "";
  style: PlateStyle | "";
  salsa: Salsa | "";
};

const emptyRow = (): OpenRow => ({ base: "", protein: "", size: "regular", style: "balanced", salsa: "roja" });

function rowFromTemplate(template: MealTemplate): OpenRow {
  return { protein: template.protein, base: template.base, size: "regular", style: "balanced", salsa: "roja" };
}

function toSelection(row: OpenRow): MealSelection | null {
  if (!row.protein || !row.base || !row.size || !row.style || !row.salsa) return null;
  return { protein: row.protein, base: row.base, size: row.size, style: row.style, salsa: row.salsa };
}

export function MealBuilder({
  catalog,
  initialTemplate,
  onAdd,
}: {
  catalog: Catalog;
  initialTemplate?: string;
  onAdd: (item: CartItem, quantity: number) => Promise<boolean>;
}) {
  const start = catalog.templates.find((template) => template.slug === initialTemplate);
  const [row, setRow] = useState<OpenRow>(() => (start ? rowFromTemplate(start) : emptyRow()));
  const [pending, setPending] = useState(false);
  // The last plate was added; cleared by the next change. The cart itself is in "Tu pedido", further down.
  const [added, setAdded] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [category, setCategory] = useState("todos");
  const templatesId = useId();

  const selection = toSelection(row);
  const meal = selection ? resolveMeal(catalog, selection) : null;
  const base = catalog.bases.find((item) => item.slug === row.base);

  function update(patch: Partial<OpenRow>) {
    setAdded(false);
    setRow((current) => {
      const next = { ...current, ...patch };
      const nextBase = catalog.bases.find((item) => item.slug === next.base);
      if (next.style === "double_carb" && !nextBase?.allowsDoubleCarb) next.style = "balanced";
      return next;
    });
  }

  async function confirm() {
    if (!selection || !meal) return;
    const template = row.style === "balanced" ? findTemplateFor(catalog, row.protein, row.base) : undefined;
    const item: CartItem = template
      ? { kind: "meal", source: "template", template: template.slug, meal: selection }
      : { kind: "meal", source: "builder", meal: selection };
    setPending(true);
    if (await onAdd(item, 1)) {
      setRow(emptyRow());
      setAdded(true);
    }
    setPending(false);
  }

  // Categories with at least one plate, so a chip never opens an empty list.
  const categories = catalog.filters.filter((filter) =>
    catalog.templates.some((template) => template.filters.includes(filter.slug)),
  );
  const shownTemplates =
    category === "todos" ? catalog.templates : catalog.templates.filter((template) => template.filters.includes(category));

  return (
    <div className="flex min-w-0 flex-col gap-8">
      <div className="min-w-0 rounded-frame border border-ink bg-paper p-4 sm:p-5">
        <div className="grid min-w-0 gap-5 sm:grid-cols-2">
          <FormField label="Base">
            {(props) => (
              <div className="relative">
                <select
                  {...props}
                  value={row.base}
                  onChange={(event) => update({ base: event.target.value })}
                  className={`${inputClass(false)} appearance-none pr-10`}
                >
                  <option value="">Elige una base</option>
                  {catalog.bases.map((item) => (
                    <option key={item.slug} value={item.slug}>
                      {item.name}
                    </option>
                  ))}
                </select>
                <CaretDown weight="bold" aria-hidden className="pointer-events-none absolute top-1/2 right-3.5 size-4 -translate-y-1/2" />
              </div>
            )}
          </FormField>
          <FormField label="Proteína">
            {(props) => (
              <div className="relative">
                <select
                  {...props}
                  value={row.protein}
                  onChange={(event) => update({ protein: event.target.value })}
                  className={`${inputClass(false)} appearance-none pr-10`}
                >
                  <option value="">Elige una proteína</option>
                  {catalog.proteins.map((item) => (
                    <option key={item.slug} value={item.slug}>
                      {item.name}
                    </option>
                  ))}
                </select>
                <CaretDown weight="bold" aria-hidden className="pointer-events-none absolute top-1/2 right-3.5 size-4 -translate-y-1/2" />
              </div>
            )}
          </FormField>
        </div>
        <div className="mt-6 grid min-w-0 gap-6 sm:grid-cols-2">
          <ChoiceGroup
            legend="Tamaño"
            value={row.size}
            onChange={(size) => update({ size })}
            className="grid-cols-2"
            options={catalog.portions.map((portion) => ({
              value: portion.size,
              label: portionLabels[portion.size],
              hint: `${portion.proteinGrams} g`,
            }))}
          />
          <ChoiceGroup
            legend="Estilo"
            value={row.style}
            onChange={(style) => update({ style })}
            className="grid-cols-2"
            options={[
              { value: "balanced" as const, label: styleLabels.balanced, hint: base?.includesVeggies ? "con veggies" : undefined },
              {
                value: "double_carb" as const,
                label: styleLabels.double_carb,
                hint: "sin veggies",
                disabled: !base?.allowsDoubleCarb,
              },
            ]}
          />
          <ChoiceGroup
            legend="Salsa"
            value={row.salsa}
            onChange={(salsa) => update({ salsa })}
            className="grid-cols-2"
            options={[
              { value: "roja" as const, label: "Roja" },
              { value: "verde" as const, label: "Verde" },
            ]}
          />
        </div>
        {meal && (
          <p className="mt-5 text-[13px] text-muted">
            {meal.proteinGrams} g {meal.protein.name.toLowerCase()}
            {meal.carbGrams > 0 && ` · ${meal.carbGrams} g ${meal.base.name.toLowerCase()}`}
            {meal.vegGrams > 0 && ` · ${meal.vegGrams} g vegetales`}
            {` · ${meal.salsaNote.toLowerCase()}`}
          </p>
        )}
        <button type="button" onClick={confirm} disabled={!meal || pending} className={`${buttonPrimary} mt-5 w-full sm:w-auto`}>
          {pending && <CircleNotch weight="bold" className="size-5 motion-safe:animate-spin" aria-hidden />}
          Confirmar{meal ? ` · ${formatCents(meal.unitPriceCents)}` : ""}
        </button>
        <p role="status" className="text-sm font-medium empty:hidden">
          {added && (
            <span className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1">
              <CheckCircle weight="bold" className="size-4 shrink-0" aria-hidden />
              Listo, está en tu pedido.
              <a href="#tu-pedido" className={textLink}>
                Ver tu pedido
              </a>
            </span>
          )}
        </p>
      </div>

      <div className="min-w-0">
        <button
          type="button"
          aria-expanded={showTemplates}
          aria-controls={templatesId}
          onClick={() => setShowTemplates((open) => !open)}
          className={`${textLink} inline-flex items-center gap-1.5`}
        >
          {showTemplates ? "Ocultar platillos sugeridos" : "Ver platillos sugeridos"}
          <CaretDown
            weight="bold"
            aria-hidden
            className={`size-3.5 transition-transform motion-reduce:transition-none ${showTemplates ? "rotate-180" : ""}`}
          />
        </button>
        <div id={templatesId} hidden={!showTemplates}>
          {categories.length > 0 && (
            <div role="group" aria-label="Categorías de platillos" className="mt-4 flex flex-wrap gap-1.5">
              {[{ slug: "todos", label: "Todos" }, ...categories].map((filter) => {
                const active = filter.slug === category;
                return (
                  <button
                    key={filter.slug}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setCategory(filter.slug)}
                    className={`h-8 rounded-control border px-3 text-[13px] font-semibold transition-colors duration-200 active:scale-[0.98] ${
                      active ? "border-ink bg-ink text-cream" : "border-line bg-transparent text-muted hover:border-ink hover:text-ink"
                    }`}
                  >
                    {filter.label}
                  </button>
                );
              })}
            </div>
          )}
          <ul className="mt-3 flex min-w-0 flex-wrap gap-2">
            {shownTemplates.map((template) => {
              const preview = resolveMeal(catalog, {
                protein: template.protein,
                base: template.base,
                size: "regular",
                style: "balanced",
                salsa: "roja",
              });
              const selected = row.protein === template.protein && row.base === template.base;
              return (
                <li key={template.slug} className="max-w-full">
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setAdded(false);
                      setRow(rowFromTemplate(template));
                    }}
                    className={`flex h-auto min-h-10 max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-control border px-3 py-2 text-left text-[14px] font-semibold transition-colors ${
                      selected ? "border-ink bg-ink text-cream" : "border-line-strong bg-paper text-ink hover:border-ink"
                    }`}
                  >
                    {template.name}
                    {preview && (
                      <span className={`font-mono text-[12px] ${selected ? "text-cream/70" : "text-muted"}`}>
                        {formatCents(preview.unitPriceCents)}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
