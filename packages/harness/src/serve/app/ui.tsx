// The parts every page of gaka serve is made of (docs/plans/web-ui-refresh.md, P4). How they look
// is in ../style.ts.
import type { ComponentChildren, JSX, TargetedEvent } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

/**
 * A page has one main action at most. "danger" is for what cannot be taken back (D7).
 */
type Kind = "main" | "danger";

const buttonClass = (kind: Kind | undefined) => (kind === undefined ? "button" : `button ${kind}`);

type ButtonProps = Omit<JSX.IntrinsicElements["button"], "class"> & { kind?: Kind };

export function Button({ kind, type = "button", ...rest }: ButtonProps) {
  return <button type={type} class={buttonClass(kind)} {...rest} />;
}

/** A link that looks like a button: it leads to a page or a file. */
export function ButtonLink({
  kind,
  ...rest
}: {
  kind?: Kind;
  href: string;
  children: ComponentChildren;
  download?: boolean;
}) {
  return <a class={buttonClass(kind)} {...rest} />;
}

/** A field with its name above it. */
export function Field({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is among the children.
    <label class="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

/** A box to tick, or one choice of several (with the `name` they share), with its name after it. */
export function Check(props: {
  checked: boolean;
  onChange: (e: TargetedEvent<HTMLInputElement>) => void;
  disabled?: boolean;
  /** The group this is one choice of. */
  name?: string;
  children: ComponentChildren;
}) {
  const { children, name, disabled = false, ...rest } = props;
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the box is inside, either kind.
    <label class="check">
      {name === undefined ? (
        <input type="checkbox" disabled={disabled} {...rest} />
      ) : (
        <input type="radio" name={name} disabled={disabled} {...rest} />
      )}
      <span>{children}</span>
    </label>
  );
}

/** How a run stands, in words; the color only repeats them. */
export function Badge({ tone, children }: { tone?: "busy" | "bad"; children: ComponentChildren }) {
  return <span class={tone === undefined ? "badge" : `badge ${tone}`}>{children}</span>;
}

/** Width to height of a picture, or of the place for one that is not there. */
export const ratioOf = (size: { width: number; height: number } | null): number =>
  size === null ? 4 / 3 : size.width / size.height;

/** How wide a picture in a .wall can be, for the browser to choose a file (../style.ts). */
export const wallSizes = (ratio: number, most = 18): string =>
  `(max-width: 40rem) 100vw, ${(ratio * most).toFixed(1)}rem`;

export function Loading() {
  return (
    <p class="notice" role="status">
      読み込んでいます
    </p>
  );
}

export function Failed({ children }: { children: ComponentChildren }) {
  return (
    <p class="notice bad" role="alert">
      {children}
    </p>
  );
}

/** What had the focus when the person went to another page; undefined once the page has its heading. */
let left: { focus: Element | null } | undefined;

/** Called when the address changes: the next heading that appears takes the focus. */
export function leavePage(): void {
  left = { focus: document.activeElement };
}

/**
 * The heading of a page. After a move from another page it takes the focus, so that the keyboard and
 * a screen reader go on from there, unless the person has already gone on to something else.
 */
export function Title({ id, children }: { id: string; children: ComponentChildren }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (left === undefined) return;
    const now = document.activeElement;
    if (now === left.focus || now === null || now === document.body) {
      // The page decides where it is scrolled to (route.ts).
      ref.current?.focus({ preventScroll: true });
    }
    left = undefined;
  }, []);
  return (
    <h1 id={id} ref={ref} tabIndex={-1}>
      {children}
    </h1>
  );
}
