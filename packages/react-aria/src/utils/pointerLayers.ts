/*
 * Copyright 2026 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */

import {getActiveElement, getEventTarget, nodeContains} from './shadowdom/DOMFunctions';
import {getOwnerWindow} from './domHelpers';

// Bounds the work per pointer move if a page leaves many unused containers behind.
const MAX_HOSTS = 32;

/** Shared by all of the overlays in a document, since a nested one can close while a host is in use. */
export interface PointerState {
  /** Hosts that are only available to the pointer. */
  layers: Set<Element>;
  /** Where the pointer rests, until the keyboard is used to navigate. */
  point: {x: number; y: number} | null;
  isPressed: boolean;
  /**
   * Whether focus is in an iframe, where this document can't see Tab. If it returns from there to
   * a host without a press, it may have reached a control that is behind the overlay.
   */
  isInFrame: boolean;
}

interface PointerLayersOptions {
  state: PointerState;
  /** Opaque hosts that aren't otherwise known to be in front of the overlay. */
  hosts: Set<Element>;
  /** Whether nothing but the current overlay keeps the pointer from using the host. */
  canUse: (host: Element) => boolean;
  show: (host: Element) => void;
  hide: (host: Element) => void;
}

/** Whether an element shows no content of its own, like an unused container or a closed shadow host. */
export function isOpaqueHost(element: Element, depth = 0): boolean {
  return (
    depth < 3 &&
    (element.localName === 'div' || element.localName.includes('-')) &&
    !element.shadowRoot &&
    element.childNodes.length <= 16 &&
    !element.matches('[tabindex], [role], [contenteditable]') &&
    Array.from(element.childNodes).every(node =>
      node.nodeType === 1
        ? /^(style|script|template)$/.test((node as Element).localName) ||
          isOpaqueHost(node as Element, depth + 1)
        : node.nodeType !== 3 || !node.nodeValue?.trim()
    )
  );
}

/** Whether an element has no content in the normal flow. It may still overflow visibly. */
export function isBoxless(element: Element): boolean {
  let {width, height} = element.getBoundingClientRect();
  return !width || !height;
}

// Asks the browser whether the host paints above the overlay at a point, by
// momentarily placing a box at the overlay's own level in the paint order.
function isAboveOverlay(host: Element, overlay: Element, x: number, y: number): boolean {
  if (!overlay.isConnected) return false;
  let doc = overlay.ownerDocument;
  let probe = doc.createElement('div');
  let {zIndex} = getOwnerWindow(doc).getComputedStyle(overlay);
  for (let [property, value] of [
    ['all', 'initial'],
    ['position', 'fixed'],
    ['inset', '-100vmax'],
    ['z-index', zIndex],
    ['pointer-events', 'auto']
  ]) {
    probe.style.setProperty(property, value, 'important');
  }
  if (overlay.matches(':is(:modal, :popover-open, :fullscreen)')) {
    overlay.append(probe);
  } else {
    overlay.after(probe);
  }

  let root = probe.getRootNode() as Document | ShadowRoot;
  // An ancestor of the overlay could clip the probe, which proves nothing.
  let isValid = root.elementsFromPoint(x, y).includes(probe);
  let hit = doc.elementFromPoint(x, y);
  probe.remove();
  return isValid && nodeContains(host, hit);
}

/**
 * A closed shadow root hides whether its content is part of the page or above the overlay, and
 * could contain both. Such a host stays inert unless the pointer is over something in it that the
 * browser paints above the overlay. It never becomes available to sequential focus navigation or
 * assistive technology, since those could reach the parts that are covered.
 */
export function trackPointerLayers(overlay: Element, options: PointerLayersOptions) {
  let {state, hosts, canUse, show, hide} = options;
  let {layers} = state;
  let doc = overlay.ownerDocument;
  let windowObj = getOwnerWindow(doc);
  let frame: number | undefined;

  let conceal = (keep: (host: Element) => boolean) => {
    for (let host of layers) {
      if (!keep(host)) {
        layers.delete(host);
        if (host.isConnected) hide(host);
      }
    }
  };
  let hasFocus = (host: Element) => nodeContains(host, getActiveElement(doc));

  // Returns whether a host that was inert is now available at the given point.
  let sample = (x: number, y: number): boolean => {
    let hidden = Array.from(hosts)
      .slice(-MAX_HOSTS)
      .filter(host => !layers.has(host) && canUse(host) && isOpaqueHost(host) && isBoxless(host));
    // Inert elements are transparent to hit testing.
    let inert = hidden.filter(host => host.hasAttribute('inert'));
    inert.forEach(host => host.removeAttribute('inert'));
    let hit = doc.elementFromPoint(x, y);
    let target = [...layers, ...hidden].find(host => nodeContains(host, hit));
    let isAbove = !!target && isAboveOverlay(target, overlay, x, y);
    inert.forEach(host => (host !== target || !isAbove) && host.setAttribute('inert', ''));

    let isNew = isAbove && !layers.has(target!);
    if (isNew) {
      show(target!);
      layers.add(target!);
    }
    // Hovering elsewhere shouldn't interrupt typing, but pressing elsewhere ends it. A host can't
    // stay available while the pointer is over a part of it that is behind the overlay.
    conceal(host => (host === target ? isAbove : hasFocus(host) && (!state.isPressed || isAbove)));
    return isNew;
  };

  let setPoint = (e: PointerEvent) => {
    // A finger doesn't rest anywhere once it is lifted.
    state.point = e.pointerType === 'touch' ? null : {x: e.clientX, y: e.clientY};
  };

  let onPointerMove = (e: PointerEvent) => {
    setPoint(e);
    state.isPressed = e.buttons !== 0;
    // Moves are dispatched once per frame. Sample all of them, since a press may follow directly.
    // Don't interrupt a drag, or do any work on pages without such a host.
    if (!state.isPressed && (hosts.size || layers.size)) sample(e.clientX, e.clientY);
  };

  let onPointerDown = (e: PointerEvent) => {
    setPoint(e);
    state.isPressed = true;
    state.isInFrame = false;
    if ((hosts.size || layers.size) && sample(e.clientX, e.clientY)) {
      // Touch has no hover, so this event was sent to whatever the host covers.
      // The browser finds the target again for the click that follows a tap.
      e.stopPropagation();
    }
  };

  let onPointerUp = (e: PointerEvent) => {
    // A native drag cancels the pointer while the mouse button is still down.
    if (e.type === 'pointerup' || e.pointerType !== 'mouse') state.isPressed = false;
  };

  let onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Tab') {
      // A resting pointer doesn't count again until it moves.
      state.point = null;
      // Focus containment moves focus out of the host.
      conceal(hasFocus);
    }
  };

  let onWindowBlur = () => {
    state.isInFrame = true;
    // Afterwards, the document only still has focus if it moved to a frame and not to another window.
    windowObj.setTimeout(() => {
      state.isInFrame = state.isInFrame && doc.hasFocus();
    });
  };
  let onFocusIn = (e: FocusEvent) => {
    let target = getEventTarget(e) as Element;
    if (state.isInFrame && [...layers].some(host => nodeContains(host, target))) {
      state.point = null;
      conceal(host => !nodeContains(host, target));
    }
    state.isInFrame = false;
  };

  let refresh = () => {
    if (!isSupported || !state.point || frame != null) return;
    frame = windowObj.requestAnimationFrame(() => {
      frame = undefined;
      if (state.point && !state.isPressed) sample(state.point.x, state.point.y);
    });
  };

  let isSupported = typeof doc.elementFromPoint === 'function';
  if (isSupported) {
    windowObj.addEventListener('pointermove', onPointerMove, {capture: true, passive: true});
    windowObj.addEventListener('pointerdown', onPointerDown, true);
    windowObj.addEventListener('pointerup', onPointerUp, true);
    windowObj.addEventListener('pointercancel', onPointerUp, true);
    windowObj.addEventListener('keydown', onKeyDown, true);
    windowObj.addEventListener('blur', onWindowBlur);
    windowObj.addEventListener('focusin', onFocusIn, true);
    if (hosts.size) refresh();
  }

  return {
    /** Checks hosts that may have appeared under a resting pointer. */
    refresh,
    disconnect() {
      windowObj.removeEventListener('pointermove', onPointerMove, true);
      windowObj.removeEventListener('pointerdown', onPointerDown, true);
      windowObj.removeEventListener('pointerup', onPointerUp, true);
      windowObj.removeEventListener('pointercancel', onPointerUp, true);
      windowObj.removeEventListener('keydown', onKeyDown, true);
      windowObj.removeEventListener('blur', onWindowBlur);
      windowObj.removeEventListener('focusin', onFocusIn, true);
      if (frame != null) windowObj.cancelAnimationFrame(frame);
      frame = undefined;
      hosts.clear();
    }
  };
}
