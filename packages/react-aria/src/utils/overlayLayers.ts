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

import {nodeContains} from './shadowdom/DOMFunctions';

interface OverlayLayers {
  overlay: Element;
  layers: Set<Element>;
  pointerLayers: Set<Element>;
  flush: () => void;
}

// Share the foreground roots from the active hiding pass with focus and outside
// interaction handlers. Only the topmost observer in each document is active.
let overlays = new WeakMap<Document, OverlayLayers>();

export function registerOverlayLayers(
  overlay: Element,
  layers: Set<Element>,
  pointerLayers: Set<Element>,
  flush: () => void
): () => void {
  let doc = overlay.ownerDocument;
  overlays.set(doc, {overlay, layers, pointerLayers, flush});
  return () => {
    overlays.delete(doc);
  };
}

function getActiveOverlay(doc: Document, scope?: Element[] | null): OverlayLayers | undefined {
  let active = overlays.get(doc);
  if (!active) return;

  // A containing focus scope may wrap the overlay or be nested within it.
  if (
    scope &&
    !scope.some(node => nodeContains(node, active.overlay) || nodeContains(active.overlay, node))
  ) {
    return;
  }

  // A layer may receive focus in the same task that inserted it.
  active.flush();
  return active;
}

function isInLayers(element: Element, layers: Set<Element> | undefined): boolean {
  if (layers) {
    for (let layer of layers) {
      if (nodeContains(layer, element)) return true;
    }
  }
  return false;
}

/** Returns the foreground roots that take part in sequential focus navigation. */
export function getOverlayLayers(
  doc: Document,
  scope?: Element[] | null
): Set<Element> | undefined {
  let layers = getActiveOverlay(doc, scope)?.layers;
  if (layers?.size) return layers;
}

/** Whether the element is in the foreground, for the keyboard or only for the pointer. */
export function isInOverlayLayer(element: Element, scope?: Element[] | null): boolean {
  let active = getActiveOverlay(element.ownerDocument, scope);
  return isInLayers(element, active?.layers) || isInLayers(element, active?.pointerLayers);
}

/** Whether the element is in a layer that is only available to the pointer. */
export function isInPointerLayer(element: Element, scope?: Element[] | null): boolean {
  return isInLayers(element, getActiveOverlay(element.ownerDocument, scope)?.pointerLayers);
}
