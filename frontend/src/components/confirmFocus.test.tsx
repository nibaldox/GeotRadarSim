/**
 * Hooks de foco de las confirmaciones en línea (`confirmFocus.ts`): al abrir el foco va a confirmar, Escape cancela
 * solo si la confirmación se ve, y al cerrar el foco vuelve al botón de origen (o a un respaldo) solo si se perdió.
 * Solo datos sintéticos.
 */
import { useCallback, useRef, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as periodBar from "./PlanPeriodBar";
import { SECTION_HEADER, isShown, useConfirmKeys, useReturnFocus } from "./confirmFocus";

afterEach(cleanup);
const active = (): Element | null => document.activeElement;
const button = (name: string): HTMLElement => screen.getByRole("button", { name });

interface HarnessProps {
  busy?: boolean;
  fallback?: string;
  /** Si es `false`, el botón de origen no se monta (queda solo el respaldo). */
  withOpener?: boolean;
}
/** Una confirmación mínima con el cableado de los dos hooks; «Confirmar» y «Cancelar» cierran marcando el retorno. */
function Harness({ busy = false, fallback, withOpener = true }: HarnessProps) {
  const [open, setOpen] = useState(false);
  const openerRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const markReturn = useReturnFocus(open, openerRef, busy, fallback);
  const close = useCallback(() => {
    markReturn();
    setOpen(false);
  }, [markReturn]);
  useConfirmKeys(open, confirmRef, close);
  return (
    <>
      <section data-section="planning"><div className="plan-head" tabIndex={-1}>Encabezado</div></section>
      <section data-section="otro"><button type="button" className="otro-head">Otro encabezado</button></section>
      {withOpener && (
        <button type="button" ref={openerRef} disabled={busy} onClick={() => setOpen(true)}>Origen</button>
      )}
      <button type="button">Otro control</button>
      {open && (
        <div role="group" aria-label="Confirmación">
          <button type="button" ref={confirmRef} onClick={close}>Confirmar</button>
          <button type="button" onClick={close}>Cancelar</button>
        </div>
      )}
    </>
  );
}

describe("confirmFocus · módulo propio", () => {
  it("PlanPeriodBar reexporta los mismos hooks y el selector, sin copias", () => {
    expect(periodBar.useConfirmKeys).toBe(useConfirmKeys);
    expect(periodBar.useReturnFocus).toBe(useReturnFocus);
    expect(periodBar.SECTION_HEADER).toBe(SECTION_HEADER);
    expect(SECTION_HEADER).toBe('[data-section="planning"] .plan-head');
  });

  it("isShown: conectado y fuera de [hidden] e [inert]", () => {
    const { container } = render(
      <div>
        <button type="button">a la vista</button>
        <div hidden><button type="button">oculto</button></div>
        <div {...{ inert: true }}><button type="button">inerte</button></div>
      </div>,
    );
    const [shown, hidden, inert] = Array.from(container.querySelectorAll<HTMLElement>("button"));
    expect(isShown(shown!)).toBe(true);
    expect(isShown(hidden!)).toBe(false);
    expect(isShown(inert!)).toBe(false);
    expect(isShown(null)).toBe(false);
    cleanup();
    expect(isShown(shown!)).toBe(false);
  });
});

describe("confirmFocus · useConfirmKeys", () => {
  it("al abrir, el foco va a «Confirmar»; Escape cancela y devuelve el foco al origen", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(button("Origen"));
    expect(active()).toBe(button("Confirmar"));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "Confirmación" })).toBeNull();
    expect(active()).toBe(button("Origen"));
  });

  it("Escape detiene su propagación solo cuando cancela; otras teclas siguen su camino", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const seen: string[] = [];
    const onKey = (event: KeyboardEvent): void => { seen.push(event.key); };
    window.addEventListener("keydown", onKey);
    await user.click(button("Origen"));
    await user.keyboard("a{Escape}");
    window.removeEventListener("keydown", onKey);
    expect(seen).toEqual(["a"]);
  });
});

describe("confirmFocus · useReturnFocus", () => {
  it("confirmar con Enter devuelve el foco al origen", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(button("Origen"));
    await user.keyboard("{Enter}");
    expect(active()).toBe(button("Origen"));
  });

  it("no le quita el foco a otro control que el usuario ya eligió", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(button("Origen"));
    await user.click(button("Cancelar"));
    expect(active()).toBe(button("Origen"));
    await user.click(button("Origen"));
    act(() => button("Otro control").focus());
    await user.keyboard("{Escape}");
    expect(active()).toBe(button("Otro control"));
  });

  it("si el origen ya no existe, el foco va al encabezado de la sección del plan", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Harness />);
    await user.click(button("Origen"));
    rerender(<Harness withOpener={false} />);
    await user.keyboard("{Enter}");
    expect(active()).toBe(document.querySelector(SECTION_HEADER));
  });

  it("con un selector de respaldo propio, el foco va a ese elemento", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Harness fallback='[data-section="otro"] .otro-head' />);
    await user.click(button("Origen"));
    rerender(<Harness fallback='[data-section="otro"] .otro-head' withOpener={false} />);
    await user.keyboard("{Enter}");
    expect(active()).toBe(button("Otro encabezado"));
  });

  it("espera a que `busy` termine antes de devolver el foco", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Harness />);
    await user.click(button("Origen"));
    rerender(<Harness busy />);
    expect(active()).toBe(button("Confirmar"));
    await user.keyboard("{Enter}");
    expect(active()).not.toBe(button("Origen"));
    rerender(<Harness busy={false} />);
    expect(active()).toBe(button("Origen"));
  });
});

/** Una confirmación que vive en un hijo que el padre puede desmontar al confirmar (como «Usar otro terreno»). */
function Unmounting({ markBeforeUnmount }: { markBeforeUnmount: boolean }) {
  const [shown, setShown] = useState(true);
  return (
    <>
      <section data-section="planning"><div className="plan-head" tabIndex={-1}>Encabezado</div></section>
      {shown && <Child onGone={() => setShown(false)} mark={markBeforeUnmount} />}
    </>
  );
}
function Child({ onGone, mark }: { onGone: () => void; mark: boolean }) {
  const openerRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const markReturn = useReturnFocus(open, openerRef);
  useConfirmKeys(open, confirmRef, () => setOpen(false));
  return open ? (
    <button type="button" ref={confirmRef} onClick={() => { if (mark) markReturn(); setOpen(false); onGone(); }}>
      Confirmar y salir
    </button>
  ) : <button type="button" ref={openerRef} onClick={() => setOpen(true)}>Abrir</button>;
}

describe("confirmFocus · el componente se desmonta al confirmar", () => {
  it("con el retorno marcado, el foco va al encabezado del plan en lugar de caer a <body>", async () => {
    const user = userEvent.setup();
    render(<Unmounting markBeforeUnmount />);
    await user.click(button("Abrir"));
    expect(active()).toBe(button("Confirmar y salir"));
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("button", { name: "Confirmar y salir" })).toBeNull();
    expect(active()).toBe(document.querySelector(SECTION_HEADER));
  });

  it("sin marcar el retorno, no mueve el foco", async () => {
    const user = userEvent.setup();
    render(<Unmounting markBeforeUnmount={false} />);
    await user.click(button("Abrir"));
    await user.keyboard("{Enter}");
    expect(active()).toBe(document.body);
  });
});

describe("confirmFocus · botón de confirmar deshabilitado", () => {
  function Disabled() {
    const confirmRef = useRef<HTMLButtonElement>(null);
    const cancelRef = useRef<HTMLButtonElement>(null);
    useConfirmKeys(true, confirmRef, () => undefined, cancelRef);
    return (
      <>
        <button type="button" ref={confirmRef} disabled>Continuar</button>
        <button type="button" ref={cancelRef}>Cancelar</button>
      </>
    );
  }

  it("el foco va a «Cancelar» cuando el de confirmar no puede recibirlo", () => {
    render(<Disabled />);
    expect(active()).toBe(button("Cancelar"));
  });
});
