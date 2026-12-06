import { Failure } from "./context.js";
import type { Session } from "./session.js";

const focused = (s: Session): string | undefined =>
  s.lines().find((l) => l.includes("›"));
/** Move focus down until the focused row mentions the label. */
export async function focusOn(
  s: Session,
  label: string,
  attempts = 40,
): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    if (focused(s)?.includes(label)) return;
    await s.press("down");
  }
  throw new Failure(`Never focused "${label}".\n${s.text()}`);
}
/** Open review and wait for the resolved, frozen plan. */
export async function toReview(s: Session): Promise<void> {
  await s.type("p", "press p (review)");
  await s.waitFor("the resolved review", (x) =>
    /Create applies exactly|FROZEN PLAN/.test(x.text()),
  );
}
export async function pressCreate(s: Session): Promise<void> {
  await focusOn(s, "Create project");
  await s.press("enter");
}
/** The right-hand detail text as flowing prose, for matching wrapped sentences. */
export function prose(s: Session): string {
  return s
    .lines()
    .map((l) =>
      l
        .replace(/[│╭╮╰╯─]/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .join(" ");
}
export async function typeText(s: Session, text: string): Promise<void> {
  for (let i = 0; i < text.length; i += 8) await s.type(text.slice(i, i + 8));
}
