import { useEffect } from "react";
import { experimental_useSidebarThreads, type PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import { PLUGIN_ID } from "./protocol.ts";

// The built-in Thread List has no inline count or indentation slot. Keep
// these selectors together so a BB markup change can be checked in one place.
const sidebarSelector = '[data-sidebar="content"]';
const anchorSelector = "a[data-sidebar-thread-id]";
const rowSelector = "[data-sidebar-rename-row]";
const disclosureSelector = "button[data-sidebar-rename-anchor][aria-expanded]";
const indentProperty = "--bb-subsession-indent";
const disclosureAttribute = "data-bb-subsession-disclosure";
const rootIndent = 8;
const indentReduction = 6;

export function registerSubsessionSidebar(app: PluginAppBuilder) {
  let children = new Set<string>();
  let counts = new Map<string, number>();
  let scheduleRefresh: (() => void) | undefined;

  function SidebarThreads() {
    const { threads } = experimental_useSidebarThreads();
    useEffect(() => {
      children = new Set();
      counts = new Map();
      for (const thread of threads) {
        if (thread.originPluginId !== PLUGIN_ID || !thread.parentThreadId || thread.isArchived) continue;
        children.add(thread.id);
        counts.set(thread.parentThreadId, (counts.get(thread.parentThreadId) ?? 0) + 1);
      }
      scheduleRefresh?.();
    }, [threads]);
    return null;
  }

  app.slots.experimental_appOverlay({ id: "sidebar-threads", component: SidebarThreads });
  app.contentScripts.register({
    id: "sidebar-rows",
    mount() {
      const styles = document.createElement("style");
      // Plugin stylesheets are scoped to plugin-rendered DOM. This style lives
      // only with the content script and targets its own marks in the host list.
      styles.textContent = `
        ${sidebarSelector} ${rowSelector}[style*="${indentProperty}"] {
          padding-left: var(${indentProperty}) !important;
        }
        ${sidebarSelector} button[${disclosureAttribute}] {
          /* BB takes the expanded toggle out of the row until hover. Reserve
             its space while the subsession count is visible. */
          position: relative !important;
          width: auto;
          min-width: 24px;
          padding-inline: 3px;
          column-gap: 2px;
          opacity: 1 !important;
          visibility: visible !important;
          pointer-events: auto !important;
        }
        ${sidebarSelector} [data-bb-subsession-count] {
          font-size: 11px;
          font-variant-numeric: tabular-nums;
          line-height: 1;
        }
      `;
      document.head.append(styles);

      const indented = new Set<HTMLElement>();
      const badges = new Map<HTMLButtonElement, { node: HTMLSpanElement; previousDescription: string | null }>();
      let frame: number | undefined;

      function removeBadge(button: HTMLButtonElement) {
        const badge = badges.get(button);
        if (!badge) return;
        badge.node.remove();
        button.removeAttribute(disclosureAttribute);
        if (badge.previousDescription === null) button.removeAttribute("aria-description");
        else button.setAttribute("aria-description", badge.previousDescription);
        badges.delete(button);
      }

      function showCount(button: HTMLButtonElement, count: number) {
        let badge = badges.get(button);
        if (!badge) {
          const node = document.createElement("span");
          node.setAttribute("data-bb-subsession-count", "");
          node.setAttribute("aria-hidden", "true");
          badge = { node, previousDescription: button.getAttribute("aria-description") };
          badges.set(button, badge);
          button.setAttribute(disclosureAttribute, "");
        }
        const value = String(count);
        const description = `${count} ${count === 1 ? "subsession" : "subsessions"}`;
        if (badge.node.textContent !== value) {
          badge.node.textContent = value;
          badge.node.title = description;
          button.setAttribute("aria-description", description);
        }
        if (badge.node.parentElement !== button) button.prepend(badge.node);
      }

      function refresh() {
        frame = undefined;
        const nestedRows = new Set<HTMLElement>();
        const parentButtons = new Set<HTMLButtonElement>();
        const anchors = document.querySelectorAll<HTMLAnchorElement>(`${sidebarSelector} ${anchorSelector}`);
        for (const anchor of Array.from(anchors)) {
          const id = anchor.dataset.sidebarThreadId;
          const row = anchor.closest<HTMLElement>(rowSelector);
          if (!id || !row) continue;

          const paddingLeft = Number.parseFloat(row.style.paddingLeft);
          if (children.has(id) && paddingLeft > rootIndent) {
            const padding = `${paddingLeft - indentReduction}px`;
            if (row.style.getPropertyValue(indentProperty) !== padding) row.style.setProperty(indentProperty, padding);
            nestedRows.add(row);
            indented.add(row);
          }

          const count = counts.get(id);
          const button = count && row.querySelector<HTMLButtonElement>(disclosureSelector);
          if (button) {
            showCount(button, count);
            parentButtons.add(button);
          }
        }
        for (const row of indented) {
          if (nestedRows.has(row)) continue;
          row.style.removeProperty(indentProperty);
          indented.delete(row);
        }
        for (const button of badges.keys()) {
          if (!parentButtons.has(button)) removeBadge(button);
        }
      }

      function schedule() {
        frame ??= requestAnimationFrame(refresh);
      }

      const observer = new MutationObserver((mutations) => {
        const changed = mutations.some(({ type, target, addedNodes, removedNodes }) => {
          if (!(target instanceof Element)) return false;
          if (type === "attributes") return target.matches(`${rowSelector}, ${anchorSelector}`) && target.closest(sidebarSelector);
          if (target.closest(sidebarSelector)) return true;
          return [...Array.from(addedNodes), ...Array.from(removedNodes)].some((node) =>
            node instanceof Element && (node.matches(sidebarSelector) || node.querySelector(sidebarSelector)),
          );
        });
        if (changed) schedule();
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-sidebar-thread-id", "style"] });
      scheduleRefresh = schedule;
      schedule();

      return () => {
        scheduleRefresh = undefined;
        observer.disconnect();
        if (frame !== undefined) cancelAnimationFrame(frame);
        for (const row of indented) row.style.removeProperty(indentProperty);
        for (const button of badges.keys()) removeBadge(button);
        styles.remove();
      };
    },
  });
}
