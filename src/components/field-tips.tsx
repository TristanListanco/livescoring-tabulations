"use client";

import { useEffect } from "react";

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/**
 * Why a form won't send (a field left empty, too long, not an email, or a field's own check), in the app's tip under
 * the first such field rather than the browser's plain bubble. The browser still checks the fields and stops the form;
 * only the message is ours. Where popovers aren't supported, the browser's bubble stays.
 */
export function FieldTips() {
  useEffect(() => {
    if (!("showPopover" in HTMLElement.prototype)) return;
    const tip = document.createElement("div");
    tip.id = "field-tip";
    tip.className = "field-tip";
    tip.setAttribute("popover", "manual");
    const icon = tip.appendChild(document.createElement("span"));
    icon.className = "field-tip-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "!";
    const text = tip.appendChild(document.createElement("span"));

    let field: Control | null = null;
    let restore = () => {};
    let batch = false;

    // Under the field, or over it when the screen (above a phone's keyboard) has no room below; never off the side.
    const place = () => {
      if (!field) return;
      const r = field.getBoundingClientRect();
      const view = window.visualViewport;
      const top = view?.offsetTop ?? 0;
      const bottom = view ? view.offsetTop + view.height : window.innerHeight;
      const width = document.documentElement.clientWidth;
      const below = r.bottom + 10 + tip.offsetHeight <= bottom || r.top - 10 - tip.offsetHeight < top;
      const left = Math.max(8, Math.min(r.left, width - tip.offsetWidth - 8));
      tip.dataset.side = below ? "below" : "above";
      tip.style.left = `${left}px`;
      tip.style.top = `${below ? r.bottom + 10 : r.top - 10 - tip.offsetHeight}px`;
      tip.style.setProperty("--arrow", `${Math.max(16, Math.min(r.left + 20 - left, tip.offsetWidth - 16))}px`);
    };
    const hide = () => {
      if (!field) return;
      restore();
      field = null;
      tip.remove();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && hide();

    const show = (target: Control) => {
      const wasFocused = document.activeElement === target;
      const before = { describedBy: target.getAttribute("aria-describedby"), invalid: target.getAttribute("aria-invalid") };
      field = target;
      text.textContent = target.validationMessage;
      // Light on the navy screens (a judge's, the sign-in) and in dark mode, navy elsewhere.
      tip.classList.toggle("field-tip-light", !!target.closest(".judge-screen, .bg-prussian, [data-theme='dark']"));
      // Read with the field when focus moves to it; said at once when the field already had focus.
      if (wasFocused) tip.setAttribute("role", "alert");
      else tip.removeAttribute("role");
      target.setAttribute("aria-describedby", [before.describedBy, tip.id].filter(Boolean).join(" "));
      target.setAttribute("aria-invalid", "true");
      // In an open dialog, inside it: everything outside a modal dialog is inert.
      (target.closest("dialog[open]") ?? document.body).append(tip);
      tip.showPopover();
      target.focus();
      place();
      target.addEventListener("input", hide);
      target.addEventListener("blur", hide);
      window.addEventListener("scroll", place, true);
      window.addEventListener("resize", place);
      window.visualViewport?.addEventListener("resize", place);
      window.visualViewport?.addEventListener("scroll", place);
      document.addEventListener("keydown", onKey);
      restore = () => {
        for (const [name, value] of [["aria-describedby", before.describedBy], ["aria-invalid", before.invalid]] as const) {
          if (value === null) target.removeAttribute(name);
          else target.setAttribute(name, value);
        }
        target.removeEventListener("input", hide);
        target.removeEventListener("blur", hide);
        window.removeEventListener("scroll", place, true);
        window.removeEventListener("resize", place);
        window.visualViewport?.removeEventListener("resize", place);
        window.visualViewport?.removeEventListener("scroll", place);
        document.removeEventListener("keydown", onKey);
      };
    };

    // A form that won't send fires `invalid` on each field it stopped at, all in one go: the tip goes to the first.
    const onInvalid = (e: Event) => {
      e.preventDefault();
      if (batch) return;
      batch = true;
      setTimeout(() => (batch = false));
      hide();
      show(e.target as Control);
    };
    document.addEventListener("invalid", onInvalid, true);
    return () => {
      document.removeEventListener("invalid", onInvalid, true);
      hide();
    };
  }, []);
  return null;
}
