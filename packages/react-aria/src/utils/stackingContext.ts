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

import {getOwnerWindow} from './domHelpers';
import {getParentElement} from './shadowdom/DOMFunctions';
import {isShadowRoot} from './typeHelpers';

function getParent(element: Element): Element | null {
  let parent = element.assignedSlot || getParentElement(element);
  if (!parent) {
    let root = element.getRootNode();
    if (isShadowRoot(root)) return root.host;
  }
  return parent;
}

function getPath(element: Element): Element[] {
  let path: Element[] = [];
  for (let node: Element | null = element; node; node = getParent(node)) {
    path.push(node);
  }
  return path.reverse();
}

const effects = [
  'transform',
  'translate',
  'scale',
  'rotate',
  'perspective',
  'filter',
  'backdropFilter',
  'clipPath',
  'maskImage',
  'offsetPath',
  'viewTransitionName'
] as const;

function animates(element: Element, properties: string[], onlyRunning = false): boolean {
  return !!element.getAnimations?.().some(animation => {
    let effect = animation.effect as KeyframeEffect | null;
    return (
      (!onlyRunning || animation.playState === 'running') &&
      !effect?.pseudoElement &&
      effect?.getKeyframes().some(frame => properties.some(property => property in frame))
    );
  });
}

// A rendered element without content in the normal flow. It may still overflow visibly.
function isBoxless(element: Element): boolean {
  let {width, height} = element.getBoundingClientRect();
  return (!width || !height) && element.getClientRects().length > 0;
}

const stackingProperties = ['opacity', ...effects];

function createsStackingContext(element: Element, style: CSSStyleDeclaration): boolean {
  return (
    parseFloat(style.opacity) < 1 ||
    style.isolation === 'isolate' ||
    style.transformStyle === 'preserve-3d' ||
    (!!style.mixBlendMode && style.mixBlendMode !== 'normal') ||
    /layout|paint|strict|content/.test(style.contain) ||
    style.contentVisibility === 'auto' ||
    /(?:^|,\s*)(?:-webkit-)?(position|transform|translate|scale|rotate|perspective|filter|backdrop-filter|opacity|clip-path|mask|mask-image|mix-blend-mode|isolation|contain|offset-path|view-transition-name|transform-style)(?:,|$)/.test(
      style.willChange
    ) ||
    effects.some(property => style[property] && style[property] !== 'none') ||
    // A filled animation can retain its stacking context even at opacity 1.
    animates(element, stackingProperties)
  );
}

/** Tests independent foreground layers at the hiding boundary for a single walk or mutation batch. */
export function createLayerFilter(
  overlay: Element,
  observe?: (node: Element | ShadowRoot, root: Element, childList: boolean) => void
): (candidate: Element) => boolean {
  let ownerWindow = getOwnerWindow(overlay);
  let styles = new Map<Element, CSSStyleDeclaration>();
  function getStyle(element: Element) {
    let style = styles.get(element);
    if (!style) {
      style = ownerWindow.getComputedStyle(element);
      styles.set(element, style);
    }
    return style;
  }

  function hasFlexOrGridParent(element: Element) {
    let parent = getParent(element);
    while (parent && getStyle(parent).display === 'contents') {
      parent = getParent(parent);
    }
    return parent && /flex|grid/.test(getStyle(parent).display);
  }

  // Out-of-flow children of flex and grid containers paint as if their order were zero.
  function getOrder(element: Element) {
    let style = getStyle(element);
    return style.position === 'absolute' || style.position === 'fixed' ? 0 : Number(style.order);
  }

  let {fullscreenElement} = overlay.ownerDocument;
  function mayBeTopLayer(element: Element) {
    return element.localName === 'dialog' || element.hasAttribute('popover') || fullscreenElement;
  }

  function getLayer(element: Element, isOverlay = false): number | null {
    if (mayBeTopLayer(element) && element.matches(':is(:modal, :popover-open, :fullscreen)')) {
      return Infinity;
    }

    let style = getStyle(element);
    // A closed popover may autofocus before the toggle event is delivered.
    if (element.hasAttribute('popover') && style.display === 'none') return Infinity;
    let zIndex = parseInt(style.zIndex, 10);
    if (style.position === 'fixed' || style.position === 'sticky') return zIndex || 0;

    // A z-index on an ordinary in-flow box or a float has no effect.
    if (
      !Number.isNaN(zIndex) &&
      (style.position === 'absolute' ||
        style.position === 'relative' ||
        hasFlexOrGridParent(element))
    ) {
      return zIndex;
    }
    // Engines differ on whether will-change: position makes z-index
    // effective on a static box. Use the higher bound for the overlay.
    if (isOverlay && zIndex > 0 && /(?:^|,\s*)position(?:,|$)/.test(style.willChange)) {
      return zIndex;
    }
    return null;
  }

  // Only the outermost stacking context on each side of the fork participates in
  // their common context. A native top layer escapes all ancestor contexts.
  function getLevel(path: Element[], start: number, level: number | null = null) {
    let end = level == null ? path.length - 1 : path.length - 2;
    for (let i = end; i >= start && level !== Infinity; i--) {
      let style = getStyle(path[i]);
      if (style.display !== 'contents') {
        let layer = getLayer(path[i], path === base);
        if (layer != null || createsStackingContext(path[i], style)) {
          level = layer ?? 0;
        } else if (level == null && style.position !== 'static') {
          level = 0;
        }
      }
    }
    // In-flow content paints after negative integer z-indices and before level zero.
    return level ?? -0.5;
  }

  let base = getPath(overlay);
  let levels: number[] = [];

  // A positioned box can still be a page landmark or a full-window app shell.
  function isIndependent(element: Element, style: CSSStyleDeclaration, sidebar: boolean) {
    if (
      element.matches(
        'header, nav, main, footer, [role=application], [role=banner], [role=navigation], [role=main], [role=contentinfo]'
      ) ||
      (sidebar && element.querySelector('a[href], [role=link]'))
    ) {
      return false;
    }

    let {top, left, right, bottom, width, height} = element.getBoundingClientRect();
    let {innerWidth, innerHeight} = ownerWindow;
    if (
      top <= 0 &&
      left <= 0 &&
      right >= innerWidth &&
      bottom >= innerHeight &&
      element.matches('div:not([role]), section:not([role]), [role=region]') &&
      !element.shadowRoot
    ) {
      return false;
    }

    // Offscreen panels can still receive keyboard focus, but an entering
    // layer may start offscreen before its first visible frame.
    if (
      width &&
      height &&
      (right <= 0 || bottom <= 0 || left >= innerWidth || top >= innerHeight)
    ) {
      return animates(element, ['transform', 'translate', 'left', 'top', 'right', 'bottom'], true);
    }

    // A zero-size host can have visible, overflowing children.
    if (
      (!width && /^(hidden|clip)$/.test(style.overflowX)) ||
      (!height && /^(hidden|clip)$/.test(style.overflowY))
    ) {
      return animates(element, ['width', 'height', 'maxWidth', 'maxHeight'], true);
    }
    return true;
  }

  // Limit look-through to small, otherwise empty portal wrappers. In
  // particular, never traverse an application tree in search of layers.
  let remaining: number;
  let isAbove = (candidate: Element, root: Element, depth = 0): boolean => {
    if (
      !candidate.isConnected ||
      candidate.ownerDocument !== overlay.ownerDocument ||
      /^(script|style|template|noscript|link|meta|base|title)$/.test(candidate.localName)
    ) {
      return false;
    }

    // A portal may be inserted before its entry styles or content are applied.
    if (candidate.hasAttribute('hidden')) {
      observe?.(candidate, root, false);
      return false;
    }
    let style = getStyle(candidate);
    let {display, position} = style;
    let container = candidate.shadowRoot ?? candidate;
    let isContents = display === 'contents';
    let isOutOfFlow = !isContents && (position === 'fixed' || position === 'absolute');
    // Look through a single-purpose portal wrapper, never into a mixed
    // branch where preserving the wrapper would also expose background UI.
    let wrapper =
      depth < 3 &&
      container.childNodes.length <= remaining &&
      (candidate.shadowRoot ||
        candidate.localName === 'div' ||
        candidate.localName.includes('-') ||
        isContents ||
        (candidate.localName === 'section' &&
          candidate.matches('[aria-live], [aria-label], [aria-labelledby]'))) &&
      (!candidate.hasAttribute('tabindex') || candidate.getAttribute('tabindex') === '-1') &&
      (!candidate.hasAttribute('role') || candidate.getAttribute('role') === 'region') &&
      !candidate.hasAttribute('contenteditable');

    if (mayBeTopLayer(candidate) && getLayer(candidate) === Infinity) {
      observe?.(candidate, root, false);
      return paintsAbove(candidate, Infinity);
    }

    // Most siblings are ordinary page content. Computed properties are costly
    // to read on a wide page, so settle those before reading any others.
    if (display === 'none' || (!wrapper && !isOutOfFlow)) {
      observe?.(candidate, root, false);
      return false;
    }

    let isConcealed = () =>
      style.contentVisibility === 'hidden' ||
      (!isContents &&
        style.opacity === '0' &&
        style.visibility !== 'hidden' &&
        !animates(candidate, ['opacity'], true));

    // In-flow page content (e.g. sticky navigation or a grid item) can establish
    // a stacking context without being an independent overlay. An anchor without
    // a box has no content in the flow, so its whole context can be compared.
    if (isOutOfFlow || (!isContents && position === 'relative' && isBoxless(candidate))) {
      let layer = getLayer(candidate);
      if (layer != null || createsStackingContext(candidate, style)) {
        let sidebar = candidate.matches('aside, [role=complementary]');
        observe?.(candidate, root, sidebar);
        return (
          !isConcealed() &&
          paintsAbove(candidate, layer ?? 0) &&
          isIndependent(candidate, style, sidebar)
        );
      }
    }

    observe?.(candidate, root, wrapper && !candidate.shadowRoot);
    if (!wrapper) return false;
    remaining -= container.childNodes.length;
    if (candidate.shadowRoot) observe?.(candidate.shadowRoot, root, true);
    let found = false;
    for (let child of container.childNodes) {
      if (child.nodeType === 3 && child.nodeValue?.trim()) return false;
      if (child.nodeType === 1 && !/^(style|script|template)$/.test((child as Element).localName)) {
        if (!isAbove(child as Element, root, depth + 1)) return false;
        found = true;
      }
    }
    return found && !isConcealed();
  };

  function paintsAbove(candidate: Element, layer: number) {
    let path = getPath(candidate);
    let i = 0;
    while (i < path.length && path[i] === base[i]) i++;
    if (!i || !path[i] || !base[i]) return false;

    let level = getLevel(path, i, layer);
    let overlayLevel = (levels[i] ??= getLevel(base, i));
    if (level !== overlayLevel) return level > overlayLevel;

    // The order of distinct native top layers isn't exposed in the DOM.
    if (level === Infinity) return false;
    if (hasFlexOrGridParent(path[i])) {
      // display: contents doesn't generate a flex or grid item. Descendants
      // whose contexts escape an item can be ordered differently by engines.
      let a = i;
      let b = i;
      while (a + 1 < path.length && getStyle(path[a]).display === 'contents') a++;
      while (b + 1 < base.length && getStyle(base[b]).display === 'contents') b++;
      // Don't expose a background item if order and DOM order disagree.
      if (getOrder(path[a]) < getOrder(base[b])) return false;
    }
    let position = base[i].compareDocumentPosition(path[i]);
    return (
      !(position & ownerWindow.Node.DOCUMENT_POSITION_DISCONNECTED) &&
      !!(position & ownerWindow.Node.DOCUMENT_POSITION_FOLLOWING)
    );
  }

  return candidate => {
    remaining = 16;
    return isAbove(candidate, candidate);
  };
}
