import type { Page } from "@playwright/test";

/**
 * WebKit draws no blur inside something that is partly transparent, so glass that fades in with its parent
 * lets the text behind it through and then snaps to blurred. Glass may only fade by itself.
 */
export const watchGlass = (p: Page, look: "ios" | "mac") => p.addInitScript((platform) => {
  document.addEventListener("DOMContentLoaded", () => (document.documentElement.dataset.platform = platform));
  const found = new Set<string>();
  Object.assign(window, { fadedGlass: found });
  const name = (e: Element) => `${e.tagName.toLowerCase()}.${[...e.classList].join(".")}${e.hasAttribute("data-leaving") ? "[leaving]" : ""}`;
  const check = (e: Event) => {
    const el = e.target as Element;
    const fades = el.getAnimations?.().some((a) => (a.effect as KeyframeEffect).getKeyframes().some((k) => k.opacity !== undefined && Number(k.opacity) < 1) && !(a.effect as KeyframeEffect).pseudoElement);
    if (!fades) return;
    for (const c of el.querySelectorAll("*")) {
      const s = getComputedStyle(c) as CSSStyleDeclaration & { webkitBackdropFilter?: string };
      const blur = s.backdropFilter || s.webkitBackdropFilter;
      if (blur && blur !== "none") found.add(`${name(el)} fades with ${name(c)} inside`);
    }
  };
  for (const type of ["animationstart", "transitionrun"]) document.addEventListener(type, check, true);
}, look);
export const fadedGlass = (p: Page) => p.evaluate(() => [...(window as unknown as { fadedGlass: Set<string> }).fadedGlass]);
