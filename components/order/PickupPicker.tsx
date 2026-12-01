"use client";

import { useEffect, useRef, useState } from "react";
import { WarningCircle, WhatsappLogo } from "@phosphor-icons/react";
import {
  asapUnavailable,
  ASAP,
  defaultPickup,
  formatPickupDay,
  formatPickupHours,
  pickupDayKey,
  PICKUP_RULES,
  TOO_LARGE_MESSAGE,
  type PickupOptions,
} from "@/lib/orders/pickup-window";
import { inputClass, textLink } from "@/lib/ui";
import { buildWhatsAppUrl, GENERAL_MESSAGE } from "@/lib/whatsapp";
import { FormField } from "../FormField";
import { SelectShell } from "./SelectShell";

type Load = { key: string; options: PickupOptions | null; failed: boolean };

/**
 * "¿Cuándo recoges?": ASAP or a day and a 1-hour window. The server builds the options for the chosen point and
 * plate count, and checks the choice again when the order is placed.
 */
export function PickupPicker({
  punto,
  plates,
  value,
  error,
  onChange,
  onOptions,
}: {
  punto: string;
  plates: number;
  value: string;
  error?: string;
  onChange: (value: string) => void;
  onOptions?: (options: PickupOptions | null) => void;
}) {
  const key = punto && plates > 0 ? `${punto}:${plates}` : "";
  const [load, setLoad] = useState<Load>({ key: "", options: null, failed: false });
  // Bumped by "Intentar de nuevo" to fetch the same key again.
  const [attempt, setAttempt] = useState(0);
  const latest = useRef({ value, onChange, onOptions });
  useEffect(() => {
    latest.current = { value, onChange, onOptions };
  });

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    fetch(`/api/pickup-windows?punto=${encodeURIComponent(punto)}&platos=${plates}`, { signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<PickupOptions>) : Promise.reject(new Error())))
      .then((options) => {
        setLoad({ key, options, failed: false });
        latest.current.onOptions?.(options);
        const { value: current, onChange: change } = latest.current;
        const valid = current === ASAP ? options.asap : options.windows.some((window) => window.start === current);
        if (!valid) change(defaultPickup(options));
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setLoad({ key, options: null, failed: true });
        latest.current.onOptions?.(null);
      });
    return () => controller.abort();
  }, [key, punto, plates, attempt]);

  const options = load.key === key ? load.options : null;

  return (
    <fieldset className="flex flex-col gap-5">
      <legend className="mb-5 font-display text-2xl font-extrabold tracking-tight">¿Cuándo recoges?</legend>
      {!key ? (
        <p className="text-[15px] text-muted">
          {plates > 0 ? "Elige un punto de recolección para ver los horarios." : "Agrega platillos para ver los horarios."}
        </p>
      ) : load.key === key && load.failed ? (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p className="text-[15px] font-medium text-danger">No pudimos cargar los horarios.</p>
          <button
            type="button"
            onClick={() => {
              setLoad({ key: "", options: null, failed: false });
              setAttempt((count) => count + 1);
            }}
            className={`${textLink} text-[15px]`}
          >
            Intentar de nuevo
          </button>
        </div>
      ) : !options ? (
        <p className="text-[15px] text-muted" aria-live="polite">
          Cargando horarios…
        </p>
      ) : options.tooLarge ? (
        <div className="flex flex-col gap-2">
          <p data-field="recoger" tabIndex={-1} className="flex items-start gap-2 text-[15px] font-medium text-ink">
            <WarningCircle weight="bold" className="mt-0.5 size-4 shrink-0" aria-hidden />
            {TOO_LARGE_MESSAGE}
          </p>
          <a href={buildWhatsAppUrl(GENERAL_MESSAGE)} target="_blank" rel="noopener noreferrer" className={`${textLink} inline-flex items-center gap-1.5`}>
            <WhatsappLogo weight="bold" className="size-4" aria-hidden />
            Escríbenos por WhatsApp
          </a>
        </div>
      ) : (
        <PickupChoice options={options} value={value} error={error} onChange={onChange} />
      )}
    </fieldset>
  );
}

function PickupChoice({
  options,
  value,
  error,
  onChange,
}: {
  options: PickupOptions;
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  const scheduled = value !== ASAP;
  const days = [...new Set(options.windows.map((window) => pickupDayKey(window.start)))];
  const day = scheduled && value ? pickupDayKey(value) : (days[0] ?? "");
  const dayWindows = options.windows.filter((window) => pickupDayKey(window.start) === day);

  const asapHint = options.asap ? "La cocina lo prepara en cuanto confirmemos tu pago." : asapUnavailable(options);

  return (
    <>
      <div role="radiogroup" aria-label="Cuándo recoges" className="grid grid-cols-2 gap-2">
        {(
          [
            { id: "asap", label: "Lo antes posible", checked: !scheduled, disabled: !options.asap },
            { id: "programar", label: "Programar", checked: scheduled, disabled: options.windows.length === 0 },
          ] as const
        ).map((option) => (
          <label
            key={option.id}
            className={`flex h-12 items-center justify-center rounded-control border px-3 text-center text-[15px] font-semibold transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink ${
              option.disabled
                ? "cursor-not-allowed border-line-strong bg-paper text-muted"
                : option.checked
                  ? "border-ink bg-ink text-cream"
                  : "cursor-pointer border-line-strong bg-paper text-ink hover:border-ink"
            }`}
          >
            <input
              type="radio"
              name="recoger"
              value={option.id}
              checked={option.checked}
              disabled={option.disabled}
              onChange={() => onChange(option.id === "asap" ? ASAP : (options.windows[0]?.start ?? ""))}
              className="sr-only"
            />
            {option.label}
          </label>
        ))}
      </div>
      {(!scheduled || !options.asap) && <p className="text-[13px] text-muted">{asapHint}</p>}

      {scheduled &&
        (options.windows.length === 0 ? (
          <p data-field="recoger" tabIndex={-1} className="text-[15px] font-medium text-danger">
            No hay horarios disponibles en los próximos {PICKUP_RULES.daysAhead} días en este punto. Elige otro punto.
          </p>
        ) : (
          <div className="grid gap-5 sm:grid-cols-2">
            <FormField label="Día">
              {(props) => (
                <SelectShell>
                  <select
                    {...props}
                    value={day}
                    onChange={(event) =>
                      onChange(options.windows.find((window) => pickupDayKey(window.start) === event.target.value)?.start ?? "")
                    }
                    className={`${inputClass(false)} appearance-none pr-10`}
                  >
                    {days.map((key) => {
                      const first = options.windows.find((window) => pickupDayKey(window.start) === key)!;
                      const prefix = key === options.today ? "Hoy, " : key === options.tomorrow ? "Mañana, " : "";
                      return (
                        <option key={key} value={key}>
                          {prefix}
                          {formatPickupDay(first.start)}
                        </option>
                      );
                    })}
                  </select>
                </SelectShell>
              )}
            </FormField>
            <FormField label="Horario" error={error}>
              {(props) => (
                <SelectShell>
                  <select
                    {...props}
                    data-field="recoger"
                    value={value}
                    onChange={(event) => onChange(event.target.value)}
                    className={`${inputClass(!!error)} appearance-none pr-10`}
                  >
                    {dayWindows.map((window) => (
                      <option key={window.start} value={window.start}>
                        {formatPickupHours(window.start, window.end)}
                      </option>
                    ))}
                  </select>
                </SelectShell>
              )}
            </FormField>
          </div>
        ))}
      {!scheduled && error && (
        <p data-field="recoger" tabIndex={-1} className="text-[13px] font-medium text-danger">
          {error}
        </p>
      )}
    </>
  );
}
