/*
 * Copyright 2020 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */

import {createLayerFilter} from '../utils/stackingContext';
import {getEventTarget, getParentNode} from '../utils/shadowdom/DOMFunctions';
import {getOwnerDocument, getOwnerWindow} from '../utils/domHelpers';
import {isBoxless, isOpaqueHost, PointerState, trackPointerLayers} from '../utils/pointerLayers';
import {isElement, isHTMLElement, isShadowRoot} from '../utils/typeHelpers';
import {registerOverlayLayers} from '../utils/overlayLayers';

const alwaysVisibleSelector = '[data-live-announcer], [data-react-aria-top-layer]';
const layerSelector = alwaysVisibleSelector + ', [popover], dialog[open]';

interface AriaHideOutsideOptions {
  root?: Element;
  shouldUseInert?: boolean;
}

// Nested overlays may use different hiding mechanisms for the same element.
interface HiddenState {
  count: number;
  previous: string | null;
}
let hiddenStates = {
  inert: new WeakMap<Element, HiddenState>(),
  'aria-hidden': new WeakMap<Element, HiddenState>()
};
type HiddenAttribute = keyof typeof hiddenStates;

interface ObserverWrapper {
  root: Element;
  overlay: Element | null;
  shouldUseInert: boolean;
  inheritsOverlay: boolean;
  hiddenNodes: Map<Element, HiddenAttribute>;
  visibleNodes: Set<Element>;
  refresh: () => void;
  observe: () => void;
  disconnect: () => void;
}
let observerStacks = new WeakMap<Document, ObserverWrapper[]>();
let pointerStates = new WeakMap<Document, PointerState>();

function getParent(node: Node): Node | null {
  if (isShadowRoot(node)) {
    return node.host;
  }
  return (isElement(node) && node.assignedSlot) || getParentNode(node);
}

// Use the same composed path for hiding and for excluding previous overlays,
// even when the application hasn't enabled Shadow DOM support.
function contains(node: Element, element: Element): boolean {
  for (let current: Node | null = element; current; current = getParent(current)) {
    if (current === node) return true;
  }
  return false;
}

function addHiddenNode(nodes: Set<Element>, node: Element) {
  nodes.add(node);
  // VoiceOver on iOS needs the cells hidden as well (https://bugs.webkit.org/show_bug.cgi?id=222623).
  if (node.getAttribute('role') === 'row') {
    for (let child of node.children) {
      nodes.add(child);
    }
  }
}

/**
 * Hides all elements in the DOM outside the given targets from screen readers using aria-hidden,
 * and returns a function to revert these changes. In addition, changes to the DOM are watched
 * and new elements outside the targets are automatically hidden.
 *
 * @param targets - The elements that should remain visible.
 * @param options - The root to hide within and whether to use inert when supported.
 * @returns - A function to restore all hidden elements.
 */
export function ariaHideOutside(targets: Element[], options?: AriaHideOutsideOptions | Element) {
  return hideOutside(targets, isElement(options) ? {root: options} : options);
}

// The positioned popover may be inside a group of targets (e.g. submenus).
export function hideOutsideOverlay(overlay: Element, target = overlay) {
  return hideOutside([target], {shouldUseInert: true}, overlay);
}

function hideOutside(
  targets: Element[],
  opts?: AriaHideOutsideOptions,
  positionedOverlay?: Element
) {
  let doc = getOwnerDocument(opts?.root ?? targets[0]);
  let windowObj = getOwnerWindow(doc);
  let visibleNodes = new Set<Element>(targets);
  let alwaysVisibleNodes = new Set<Element>();
  let layers = new Set<Element>();
  let opaqueHosts = new Set<Element>();
  let pointerState = pointerStates.get(doc);
  if (!pointerState) {
    pointerState = {layers: new Set(), point: null, isPressed: false, isInFrame: false};
    pointerStates.set(doc, pointerState);
  }
  let pointerLayers = pointerState.layers;
  let observerStack = observerStacks.get(doc);
  if (!observerStack) {
    observerStack = [];
    observerStacks.set(doc, observerStack);
  }

  // The active overlay reconciles the previous pass's hidden roots. A nested
  // overlay may itself be inside a branch the parent was hiding.
  let previous = observerStack.at(-1);
  // An aria-hidden-only pass (e.g. a combobox) still belongs to the
  // underlying modal. Keyboard drag sessions request inert independently.
  let inheritsOverlay = !positionedOverlay && !opts?.shouldUseInert;
  let overlay = positionedOverlay ?? (inheritsOverlay ? previous?.overlay : null) ?? null;
  let allowLayers = false;
  let shouldUseInert =
    !!(opts?.shouldUseInert || (overlay && previous?.shouldUseInert)) &&
    'inert' in windowObj.HTMLElement.prototype;
  let root = opts?.root ?? (overlay ? doc.documentElement : doc.body);
  let hiddenNodes =
    overlay &&
    previous?.overlay &&
    previous.root === root &&
    previous.shouldUseInert === shouldUseInert
      ? previous.hiddenNodes
      : new Map<Element, HiddenAttribute>();
  let observed = new Set<Node>();
  let boundary = new Set<Element>();
  let unregister: (() => void) | undefined;
  let pointerTracker: ReturnType<typeof trackPointerLayers> | undefined;

  let show = (node: Element) => {
    let attribute = hiddenNodes.get(node);
    if (!attribute) return;
    hiddenNodes.delete(node);
    let states = hiddenStates[attribute];
    let state = states.get(node)!;
    if (--state.count === 0) {
      states.delete(node);
      if (state.previous != null) {
        node.setAttribute(attribute, state.previous);
      } else {
        node.removeAttribute(attribute);
      }
    }
  };

  let hide = (node: Element) => {
    // A combobox hides siblings inside the modal from assistive technology,
    // but additions outside it must still be inert.
    let inert =
      shouldUseInert &&
      isHTMLElement(node) &&
      (opts?.shouldUseInert || (overlay && !contains(overlay, node) && !contains(node, overlay)));
    let attribute: HiddenAttribute = inert ? 'inert' : 'aria-hidden';
    let previous = hiddenNodes.get(node);
    if (previous === attribute) return;
    if (previous) show(node);

    let states = hiddenStates[attribute];
    let state = states.get(node);
    if (!state) {
      let value = node.getAttribute(attribute);
      if (inert ? value != null : value === 'true') {
        // Take over isolation if the page stops hiding this branch.
        observeCandidate(node, node, false, [...attributeFilter, attribute]);
        return;
      }
      state = {count: 0, previous: value};
      states.set(node, state);
      node.setAttribute(attribute, inert ? '' : 'true');
    }
    state.count++;
    hiddenNodes.set(node, attribute);
  };

  // A previous overlay can't be in front of the one it opened.
  let isInOverlayStack = (node: Element) =>
    observerStack.some(
      entry => entry.overlay && (contains(node, entry.overlay) || contains(entry.overlay, node))
    );

  // Observe only the roots compared with the overlay and their portal wrappers.
  // Changes deeper in the application or the dialog need no style reads.
  let candidates = new WeakMap<Node, {root: Element; childList: boolean; attributes: string[]}>();
  const attributeFilter = [
    'class',
    'style',
    'hidden',
    'open',
    'popover',
    'tabindex',
    'role',
    'contenteditable'
  ];
  let observeCandidate = (
    node: Element | ShadowRoot,
    candidate: Element,
    childList: boolean,
    attributes = attributeFilter
  ) => {
    if (node === candidate && !boundary.has(candidate)) {
      boundary.add(candidate);
      // A late stylesheet inside a closed shadow root may position its host
      // without changing any DOM attributes visible to the page.
      if (
        overlay &&
        !node.firstChild &&
        !node.shadowRoot &&
        (node.localName === 'div' || node.localName.includes('-'))
      ) {
        resizeObserver?.observe(node);
      }
    }
    let previous = candidates.get(node);
    if (
      previous?.root === candidate &&
      previous.childList === childList &&
      previous.attributes === attributes
    )
      return;
    candidates.set(node, {root: candidate, childList, attributes});
    observer.observe(node, {attributeFilter: attributes, childList});
  };

  let walk = (roots: Set<Element>, removed: Iterable<Element>, inserted?: Set<Element>) => {
    let isLayer =
      allowLayers && overlay && roots.size ? createLayerFilter(overlay, observeCandidate) : null;
    let toHide = new Set<Element>();
    let parents = new Set<Node>();
    let shadowRoots = new Map<Element, ShadowRoot>();

    // Only the siblings along the paths to visible nodes need to be considered.
    // Include each enclosing shadow root, since observers don't cross shadow boundaries.
    let markParents = (node: Element) => {
      let parent = getParent(node);
      while (parent && !parents.has(parent) && !observed.has(parent)) {
        parents.add(parent);
        if (isShadowRoot(parent)) {
          shadowRoots.set(parent.host, parent);
          findAlwaysVisible(parent);
        }
        if (parent === root) {
          break;
        }
        parent = getParent(parent);
      }
    };

    let findAlwaysVisible = (node: Element | ShadowRoot) => {
      if (isElement(node) && node.matches(alwaysVisibleSelector)) {
        alwaysVisibleNodes.add(node);
        markParents(node);
        return;
      }
      for (let element of node.querySelectorAll(
        allowLayers ? layerSelector : alwaysVisibleSelector
      )) {
        if (element.matches(alwaysVisibleSelector)) {
          alwaysVisibleNodes.add(element);
        } else if (!element.matches(':is(:popover-open, :modal)')) {
          continue;
        }
        // Native top layers escape their ancestor stacking contexts. Keep
        // their path open while still isolating siblings along the way.
        markParents(element);
      }
    };

    let visitChildren = (parent: Element | ShadowRoot) => {
      let host = isElement(parent) && shadowRoots.has(parent);
      if (isElement(parent)) boundary.delete(parent);
      candidates.delete(parent);
      observed.add(parent);
      observer.observe(parent, {childList: true});
      for (let child of parent.children) {
        // A slot inside a visible target owns its assigned content.
        if (!host || !child.assignedSlot || parents.has(child.assignedSlot)) {
          visit(child);
        }
      }
    };

    let visit = (node: Element) => {
      if (node === doc.head || visibleNodes.has(node) || alwaysVisibleNodes.has(node)) {
        return;
      }

      opaqueHosts.delete(node);
      if (parents.has(node)) {
        visitChildren(node);
        let shadowRoot = shadowRoots.get(node);
        if (shadowRoot) {
          visitChildren(shadowRoot);
        }
      } else if (
        isLayer?.(node) &&
        (!node.hasAttribute('inert') || hiddenStates.inert.has(node)) &&
        (node.getAttribute('aria-hidden') !== 'true' || hiddenStates['aria-hidden'].has(node)) &&
        !isInOverlayStack(node)
      ) {
        pointerLayers.delete(node);
        layers.add(node);
      } else {
        let isOpaque = isLayer && isOpaqueHost(node);
        if (isOpaque) opaqueHosts.add(node);
        // Changing the page or the host shouldn't interrupt someone using it.
        if (isLayer && pointerLayers.has(node)) return;
        pointerLayers.delete(node);
        // Other elements beside body are outside the hiding root.
        if (
          getParent(node) !== doc.documentElement ||
          node === doc.body ||
          (isOpaque && isBoxless(node))
        ) {
          addHiddenNode(toHide, node);
        }
      }
    };

    for (let node of visibleNodes) {
      markParents(node);
    }
    inserted?.forEach(findAlwaysVisible);
    for (let node of roots) {
      if (!candidates.has(node)) findAlwaysVisible(node);
      visit(node);
    }

    // Batch DOM writes after all stacking context reads.
    for (let node of removed) {
      if (toHide.has(node)) continue;
      if (hiddenNodes.has(node) && node.getAttribute('role') === 'row') {
        for (let cell of node.children) {
          if (!toHide.has(cell)) show(cell);
        }
      }
      show(node);
    }
    for (let node of toHide) {
      hide(node);
    }
    if (roots.size && opaqueHosts.size) pointerTracker?.refresh();
  };

  // Keep the keyboard boundary in sync with the one exposed to assistive
  // technology, including when a dialog is replaced inside an open overlay.
  let canUseLayers = () =>
    !!overlay &&
    !overlay.closest('[aria-modal="true"]') &&
    !overlay.querySelector('[aria-modal="true"]');
  let onModalChange = () => {
    if (allowLayers !== canUseLayers()) {
      observerWrapper.disconnect();
      observerWrapper.observe();
    }
  };
  let modalObserver: MutationObserver | undefined;
  let waitingForTarget = false;
  let refresh = () => {
    observer.disconnect();
    modalObserver?.disconnect();
    resizeObserver?.disconnect();
    observed.clear();
    boundary.clear();
    candidates = new WeakMap();
    alwaysVisibleNodes.clear();
    layers.clear();
    opaqueHosts.clear();
    waitingForTarget =
      root.isConnected && targets.length > 0 && !targets.some(node => node.isConnected);
    if (waitingForTarget) {
      // A portal may be detached and reattached under a different parent.
      observer.observe(root, {childList: true, subtree: true});
      return;
    }
    walk(new Set([root]), hiddenNodes.keys());
    if (allowLayers && doc.head)
      observer.observe(doc.head, {childList: true, subtree: true, characterData: true});
    // An overlay may change stacking contexts without being remounted.
    for (let node: Node | null = overlay; node && node !== doc.body; node = getParent(node)) {
      observer.observe(node, {attributeFilter, childList: observed.has(node)});
      // Only the overlay itself needs to watch for a nested dialog.
      modalObserver ??= new windowObj.MutationObserver(onModalChange);
      modalObserver.observe(node, {
        attributeFilter: ['aria-modal'],
        childList: node === overlay,
        subtree: node === overlay
      });
    }
  };

  let update = (changes: MutationRecord[]) => {
    if (waitingForTarget) {
      if (targets.some(node => node.isConnected)) refresh();
      return;
    }
    let added = new Set<Element>();
    let removed = new Set<Element>();
    let inserted: Set<Element> | undefined;
    let recheck = false;
    for (let change of changes) {
      if (
        change.target === doc.head ||
        change.type === 'characterData' ||
        (isElement(change.target) && change.target.localName === 'style')
      ) {
        recheck = true;
        continue;
      }
      let candidate = candidates.get(change.target)?.root;
      if (!candidate && change.type === 'attributes') {
        // A style change on the overlay path can affect every comparison.
        recheck = true;
        continue;
      }
      if (candidate) {
        let parent = getParent(candidate);
        if (
          !boundary.has(candidate) ||
          !candidate.isConnected ||
          !parent ||
          !observed.has(parent)
        ) {
          continue;
        }
        // A portal wrapper may gain a live region or an explicit top layer.
        for (let child of change.addedNodes) {
          if (isElement(child) && child.isConnected) (inserted ??= new Set()).add(child);
        }
        layers.delete(candidate);
        removed.add(candidate);
        added.add(candidate);
        continue;
      }
      for (let node of change.removedNodes) {
        if (!isElement(node)) {
          continue;
        }
        let wasAlwaysVisible = alwaysVisibleNodes.delete(node);
        if (
          observed.has(node) ||
          visibleNodes.has(node) ||
          (wasAlwaysVisible && change.target !== root && change.target !== doc.body)
        ) {
          refresh();
          return;
        }
        layers.delete(node);
        opaqueHosts.delete(node);
        pointerLayers.delete(node);
        boundary.delete(node);
        resizeObserver?.unobserve(node);
        candidates.delete(node);
        addHiddenNode(removed, node);
      }
      for (let node of change.addedNodes) {
        if (isElement(node) && node.isConnected) {
          let parent = getParent(node);
          if (parent && observed.has(parent)) {
            added.add(node);
          }
        }
      }
    }
    if (recheck) {
      for (let node of boundary) {
        added.add(node);
        removed.add(node);
      }
      layers.clear();
    }
    walk(added, removed, inserted);
  };
  let observer = new windowObj.MutationObserver(update);

  let recheckLayers = (roots = boundary) => {
    for (let node of roots) layers.delete(node);
    walk(roots, roots);
  };
  let onStyleChange = () => recheckLayers();
  let resizeObserver =
    overlay && windowObj.ResizeObserver
      ? new windowObj.ResizeObserver(entries => {
          let changed = new Set(
            entries.map(entry => entry.target).filter(node => boundary.has(node))
          );
          if (changed.size) recheckLayers(changed);
        })
      : null;

  let layerEvents = [
    'toggle',
    'transitionend',
    'transitioncancel',
    'animationend',
    'animationcancel'
  ];
  let onLayerChange = (event: Event) => {
    let target = getEventTarget(event);
    if (!isElement(target)) return;
    if (
      event.type === 'toggle' &&
      (target.hasAttribute('popover') || target.localName === 'dialog') &&
      getParent(target) !== doc.body
    ) {
      // A native popover can open inside a previously hidden subtree.
      refresh();
      return;
    }
    let candidate = candidates.get(target)?.root;
    if (candidate && boundary.has(candidate) && candidate.isConnected) {
      recheckLayers(new Set([candidate]));
    } else if (overlay && contains(target, overlay)) {
      recheckLayers();
    }
  };

  let observerWrapper: ObserverWrapper = {
    root,
    get overlay() {
      return overlay;
    },
    get shouldUseInert() {
      return shouldUseInert;
    },
    inheritsOverlay,
    hiddenNodes,
    visibleNodes,
    refresh,
    observe() {
      if (inheritsOverlay) {
        let parent = observerStack.findLast(entry => !entry.inheritsOverlay);
        overlay = parent?.overlay ?? null;
        shouldUseInert = !!(overlay && parent?.shouldUseInert);
      }
      allowLayers = canUseLayers();
      // Reconcile changes made while a nested overlay owned the observer.
      refresh();
      if (allowLayers && overlay) {
        pointerTracker = trackPointerLayers(overlay, {
          state: pointerState,
          hosts: opaqueHosts,
          canUse: host =>
            hiddenNodes.get(host) === 'inert' &&
            hiddenStates.inert.get(host)?.count === 1 &&
            !isInOverlayStack(host),
          show,
          hide
        });
        unregister = registerOverlayLayers(overlay, layers, pointerLayers, () => {
          if (modalObserver?.takeRecords().length) onModalChange();
          let changes = observer.takeRecords();
          if (changes.length) update(changes);
        });
        windowObj.addEventListener('resize', onStyleChange);
        doc.head?.addEventListener('load', onStyleChange, true);
        for (let event of layerEvents) {
          doc.addEventListener(event, onLayerChange, true);
        }
      }
    },
    disconnect() {
      observer.disconnect();
      modalObserver?.disconnect();
      resizeObserver?.disconnect();
      windowObj.removeEventListener('resize', onStyleChange);
      doc.head?.removeEventListener('load', onStyleChange, true);
      for (let event of layerEvents) {
        doc.removeEventListener(event, onLayerChange, true);
      }
      pointerTracker?.disconnect();
      pointerTracker = undefined;
      unregister?.();
      unregister = undefined;
      layers.clear();
    }
  };

  previous?.disconnect();
  // A new overlay may cover what the pointer was using above the previous one.
  if (overlay !== previous?.overlay) pointerLayers.clear();
  observerStack.push(observerWrapper);
  observerWrapper.observe();

  return (): void => {
    observerWrapper.disconnect();
    // Remove this observer from the stack, and start the previous one.
    let index = observerStack.indexOf(observerWrapper);
    if (index >= 0) {
      observerStack.splice(index, 1);
      if (!observerStack.some(entry => entry.hiddenNodes === hiddenNodes)) {
        for (let node of hiddenNodes.keys()) {
          show(node);
        }
      }
      if (!observerStack.length) {
        pointerStates.delete(doc);
      }
      if (index === observerStack.length) {
        observerStack[index - 1]?.observe();
      } else if (!inheritsOverlay && observerStack.at(-1)?.inheritsOverlay) {
        // A ComboBox can outlive the modal whose isolation it inherited.
        let active = observerStack.at(-1)!;
        active.disconnect();
        active.observe();
      }
    }
  };
}

export function keepVisible(element: Element): (() => void) | undefined {
  let stack = observerStacks.get(getOwnerDocument(element));
  let observer = stack?.[stack.length - 1];
  if (observer && !observer.visibleNodes.has(element)) {
    observer.visibleNodes.add(element);
    // Focus can flush the observer before an entering overlay's effect runs.
    for (let node: Node | null = element; node; node = getParent(node)) {
      if (isElement(node) && observer.hiddenNodes.has(node)) {
        observer.refresh();
        break;
      }
    }
    return () => {
      if (observer.visibleNodes.delete(element) && element.isConnected) {
        queueMicrotask(() => {
          if (stack?.at(-1) === observer && !observer.visibleNodes.has(element)) observer.refresh();
        });
      }
    };
  }
}
