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

import {act} from 'react';
import {ariaHideOutside, hideOutsideOverlay, keepVisible} from '../../src/overlays/ariaHideOutside';
import {expect, it, onTestFinished} from 'vitest';
import {userEvent} from 'vitest/browser';

function layer(style: string, parent: ParentNode = document.body) {
  let element = document.createElement('div');
  element.style.cssText = style;
  parent.append(element);
  onTestFinished(() => element.remove());
  return element;
}

it('releases modal inertness if an aria-hidden-only pass outlives the modal', async () => {
  let background = layer('');
  let modal = layer('');
  let input = layer('', modal);
  let close = hideOutsideOverlay(modal);
  let popup = layer('');
  onTestFinished(ariaHideOutside([input, popup]));
  expect(background.inert).toBe(true);

  close();
  let added = layer('');
  await Promise.resolve();
  for (let node of [background, added]) {
    expect(node.inert).toBe(false);
    expect(node.getAttribute('aria-hidden')).toBe('true');
  }
  expect(popup.inert).toBe(false);
});

it('isolates siblings when an entering overlay uses a previously hidden portal', async () => {
  let modal = layer('');
  let portal = layer('');
  let sibling = layer('', portal);
  let popup = layer('', portal);
  onTestFinished(hideOutsideOverlay(modal));
  expect(portal.inert).toBe(true);
  let release = keepVisible(popup)!;
  expect(portal.inert).toBe(false);
  expect(popup.inert).toBe(false);
  expect(sibling.inert).toBe(true);
  release();
  await expect.poll(() => portal.inert).toBe(true);
});

it('keeps slotted controls available and isolates the host under a nested modal', async () => {
  let host = layer('position: fixed; z-index: 20');
  let root = host.attachShadow({mode: 'open'});
  let modal = layer('', root);
  modal.append(document.createElement('slot'));
  let button = document.createElement('button');
  host.append(button);
  let background = layer('', root);
  onTestFinished(hideOutsideOverlay(modal));
  expect(background.inert).toBe(true);
  act(() => button.focus());
  expect(document.activeElement).toBe(button);

  let nested = layer('position: fixed; z-index: 10');
  let close = hideOutsideOverlay(nested);
  expect(host.inert).toBe(true);
  close();
  expect(host.inert).toBe(false);
  let added = layer('', host);
  await Promise.resolve();
  expect(added.inert).toBe(false);
});

it('compares paint order at the first differing stacking contexts', async () => {
  let earlier = layer('position: fixed; z-index: 10');
  let underlay = layer('position: fixed; z-index: 10');
  let modal = layer('position: relative; z-index: 100', underlay);
  let later = layer('position: fixed; z-index: 10');
  let below = layer('position: relative; z-index: 9');
  layer('position: fixed; z-index: 1000', below);
  let floated = layer('float: right; z-index: 1000');
  let hidden = layer('position: fixed; z-index: 20');
  hidden.inert = true;
  let restore = hideOutsideOverlay(modal);
  onTestFinished(() => {
    restore();
    expect(later.inert).toBe(false);
    expect(hidden.inert).toBe(true);
  });

  expect(earlier.inert).toBe(true);
  expect(later.inert).toBe(false);
  expect(below.inert).toBe(true);
  expect(floated.inert).toBe(true);
  expect(hidden.inert).toBe(true);

  // The starting styles of a fade-in should not permanently hide the layer.
  let entering = layer('position: fixed; z-index: 11; opacity: 0; visibility: hidden');
  await Promise.resolve();
  entering.style.opacity = '1';
  entering.style.visibility = 'visible';
  expect(entering.inert).toBe(false);

  // Repeat with the same element on the other side of the modal.
  document.body.prepend(later);
  await expect.poll(() => later.inert).toBe(true);
});

it('keeps a native popover above a modal even with a lower z-index', async () => {
  let modal = layer('position: fixed; z-index: 10');
  let restore = hideOutsideOverlay(modal);
  onTestFinished(restore);
  let popover = layer('position: fixed; z-index: -1');
  popover.popover = 'manual';
  popover.showPopover();
  await Promise.resolve();
  expect(popover.inert).toBe(false);
});

it('updates a portal as its content and stacking context change', async () => {
  let portal = layer('');
  let modal = layer('position: fixed; z-index: 10');
  let restore = hideOutsideOverlay(modal);
  onTestFinished(restore);
  expect(portal.inert).toBe(true);

  let child = layer('position: fixed; z-index: 20', portal);
  await expect.poll(() => portal.inert).toBe(false);
  child.style.zIndex = '1';
  await expect.poll(() => portal.inert).toBe(true);
  child.style.zIndex = '20';
  await expect.poll(() => portal.inert).toBe(false);

  // The transform creates a stacking context below the modal.
  portal.style.transform = 'translate3d(0, 0, 0)';
  await expect.poll(() => portal.inert).toBe(true);
});

it('rechecks layers when the underlay changes and leaves content outside body alone', async () => {
  let underlay = layer('position: fixed; z-index: 5');
  let modal = layer('', underlay);
  let panel = layer('position: fixed; z-index: 10');
  let outside = layer('', document.documentElement);
  outside.append('Content');
  // Nothing shows whether an empty host belongs to the page, so it waits for the pointer.
  let host = layer('', document.documentElement);
  host.attachShadow({mode: 'closed'});
  let restore = hideOutsideOverlay(modal);
  onTestFinished(restore);

  expect(panel.inert).toBe(false);
  underlay.style.zIndex = '20';
  await expect.poll(() => panel.inert).toBe(true);
  expect(outside.inert).toBe(false);
  expect(host.inert).toBe(true);
  expect(document.head.inert).toBe(false);
  restore();
  expect(host.inert).toBe(false);
});

it('keeps siblings of a native popover isolated inside a lower stacking context', async () => {
  let app = layer('position: relative; z-index: 1');
  let background = layer('', app);
  let popover = layer('', app);
  popover.popover = 'manual';
  let modal = layer('position: fixed; z-index: 10');
  let restore = hideOutsideOverlay(modal);
  onTestFinished(restore);
  expect(app.inert).toBe(true);
  popover.showPopover();
  await expect.poll(() => app.inert).toBe(false);
  expect(popover.inert).toBe(false);
  expect(background.inert).toBe(true);
  popover.hidePopover();
  await expect.poll(() => app.inert).toBe(true);
});

it('rechecks an animated portal wrapper when it stops creating a stacking context', async () => {
  let portal = layer('opacity: 0; transition: opacity 50ms');
  layer('position: fixed; z-index: 20', portal);
  let modal = layer('position: fixed; z-index: 10');
  let restore = hideOutsideOverlay(modal);
  onTestFinished(restore);
  expect(portal.inert).toBe(true);
  portal.style.opacity = '1';
  await expect.poll(() => portal.inert).toBe(false);
});

it('keeps in-flow content and concealed panels out of the tab order', async () => {
  let modal = layer('position: fixed; z-index: 10');
  let sticky = layer('position: sticky; z-index: 20; top: 0');
  let faded = layer('position: fixed; z-index: 20; opacity: 0; pointer-events: none');
  let drawer = layer('position: fixed; z-index: 20; top: 0; left: 0; transform: translateX(-100%)');
  for (let node of [sticky, faded, drawer]) {
    node.append(document.createElement('button'));
  }
  onTestFinished(hideOutsideOverlay(modal));
  for (let node of [sticky, faded, drawer]) {
    expect(node.inert).toBe(true);
    act(() => node.querySelector('button')!.focus());
    expect(document.activeElement).not.toBe(node.firstChild);
  }
  drawer.style.transform = 'none';
  await expect.poll(() => drawer.inert).toBe(false);
  drawer.style.transform = 'translateX(-100%)';
  await expect.poll(() => drawer.inert).toBe(true);
});

it('does not exempt foreground content from an ordinary hiding pass', () => {
  let modal = layer('position: fixed; z-index: 10');
  let panel = layer('position: fixed; z-index: 20');
  let restore = ariaHideOutside([modal], {shouldUseInert: true});
  expect(panel.inert).toBe(true);
  restore();
  expect(panel.inert).toBe(false);
});

it('distinguishes a floating action from page navigation and a full-window workspace', () => {
  let modal = layer('position: fixed; z-index: 10');
  let workspace = layer('position: fixed; inset: 0; z-index: 20');
  workspace.setAttribute('role', 'region');
  workspace.append(document.createElement('button'));
  let sidebar = document.createElement('aside');
  sidebar.style.cssText = 'position: fixed; top: 0; z-index: 20';
  let link = document.createElement('a');
  link.href = '#account';
  sidebar.append(link);
  let panel = sidebar.cloneNode(false) as HTMLElement;
  panel.append(document.createElement('button'));
  document.body.append(sidebar, panel);
  onTestFinished(() => {
    sidebar.remove();
    panel.remove();
  });
  onTestFinished(hideOutsideOverlay(modal));
  expect(workspace.inert).toBe(true);
  expect(sidebar.inert).toBe(true);
  expect(panel.inert).toBe(false);
});

it('respects an explicit aria-modal boundary', () => {
  let modal = layer('position: fixed; z-index: 10');
  let dialog = layer('', modal);
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  let panel = layer('position: fixed; z-index: 20');
  let toast = layer('');
  toast.dataset.reactAriaTopLayer = '';
  onTestFinished(hideOutsideOverlay(modal));
  expect(panel.inert).toBe(true);
  expect(toast.inert).toBe(false);
});

it('updates isolation when a dialog changes its aria-modal boundary', async () => {
  let modal = layer('position: fixed; z-index: 10');
  let dialog = layer('', modal);
  dialog.setAttribute('role', 'dialog');
  let panel = layer('position: fixed; z-index: 20');
  let button = document.createElement('button');
  panel.append(button);
  onTestFinished(hideOutsideOverlay(modal));
  expect(panel.inert).toBe(false);

  dialog.setAttribute('aria-modal', 'true');
  await Promise.resolve();
  act(() => button.focus());
  expect(document.activeElement).not.toBe(button);
  expect(panel.inert).toBe(true);

  dialog.setAttribute('aria-modal', 'false');
  await Promise.resolve();
  act(() => button.focus());
  expect(document.activeElement).toBe(button);

  let replacement = document.createElement('div');
  replacement.setAttribute('role', 'dialog');
  replacement.setAttribute('aria-modal', 'true');
  dialog.replaceWith(replacement);
  await Promise.resolve();
  expect(panel.inert).toBe(true);
  replacement.remove();
  await Promise.resolve();
  expect(panel.inert).toBe(false);
});

it('restores cells along with a row when the layer rises above the dialog', async () => {
  let modal = layer('position: fixed; z-index: 10');
  let row = layer('position: fixed; z-index: 5');
  row.setAttribute('role', 'row');
  let cell = layer('', row);
  onTestFinished(hideOutsideOverlay(modal));
  expect(row.inert).toBe(true);
  expect(cell.inert).toBe(true);
  modal.style.zIndex = '1';
  await expect.poll(() => row.inert).toBe(false);
  expect(cell.inert).toBe(false);
});

it.each([true, false])(
  'keeps overlapping non-modal hiding requests independent (inert %s)',
  shouldUseInert => {
    let root = layer('');
    let first = layer('', root);
    let second = layer('', root);
    let attribute = shouldUseInert ? 'inert' : 'aria-hidden';
    let restore = ariaHideOutside([first], {root, shouldUseInert});
    onTestFinished(ariaHideOutside([first, second], {root, shouldUseInert}));
    expect(second.hasAttribute(attribute)).toBe(true);
    restore();
    expect(second.hasAttribute(attribute)).toBe(false);
  }
);

it('rechecks a layer when its stylesheet is added, updated or removed', async () => {
  let modal = layer('position: fixed; z-index: 10');
  let panel = layer('');
  panel.className = 'floating-panel';
  let restore = hideOutsideOverlay(modal);
  onTestFinished(restore);
  expect(panel.inert).toBe(true);

  let style = document.createElement('style');
  onTestFinished(() => style.remove());
  style.textContent = '.floating-panel {position: fixed; z-index: 20}';
  document.head.append(style);
  await expect.poll(() => panel.inert).toBe(false);
  style.textContent = '.floating-panel {position: fixed; z-index: 5}';
  await expect.poll(() => panel.inert).toBe(true);
  style.textContent = '.floating-panel {position: fixed; z-index: 20}';
  await expect.poll(() => panel.inert).toBe(false);
  style.remove();
  await expect.poll(() => panel.inert).toBe(true);
});

it('recognizes a shadow host positioned by a late stylesheet in its closed root', async () => {
  let modal = layer('position: fixed; z-index: 10');
  onTestFinished(hideOutsideOverlay(modal));
  let host = document.createElement('x-panel');
  let root = host.attachShadow({mode: 'closed'});
  root.append(document.createElement('button'));
  document.body.append(host);
  onTestFinished(() => host.remove());
  await expect.poll(() => host.inert).toBe(true);

  let sheet = new CSSStyleSheet();
  sheet.replaceSync(':host {position: fixed; z-index: 20; top: 0; right: 0}');
  root.adoptedStyleSheets = [sheet];
  await expect.poll(() => host.inert).toBe(false);
  root.adoptedStyleSheets = [];
  await expect.poll(() => host.inert).toBe(true);
});

it('only recognizes an in-flow stacking context as a layer if it has no box', () => {
  let anchor = layer('position: relative; width: 0; height: 0; z-index: 20');
  anchor.append(document.createElement('button'));
  let content = layer('position: relative; z-index: 20');
  content.append(document.createElement('button'));
  let behind = layer('position: relative; width: 0; height: 0; z-index: 1');
  let overlay = layer('position: fixed; z-index: 10');
  onTestFinished(hideOutsideOverlay(overlay));
  expect(anchor.inert).toBe(false);
  expect(content.inert).toBe(true);
  expect(behind.inert).toBe(true);
});

let hover = (x: number, y: number) =>
  userEvent.hover(document.documentElement, {position: {x, y}, force: true});

it('keeps a closed host available to the pointer until another overlay covers it', async () => {
  let modal = layer('position: fixed; z-index: 10');
  onTestFinished(hideOutsideOverlay(modal));
  let popover = layer('position: fixed; z-index: 20');
  let close = hideOutsideOverlay(popover);
  let host = layer('');
  host.attachShadow({mode: 'closed'}).innerHTML =
    '<div style="position: fixed; inset: 0; z-index: 30"></div>';
  await Promise.resolve();
  expect(host.inert).toBe(true);
  await hover(50, 50);
  expect(host.inert).toBe(false);

  close();
  expect(host.inert).toBe(false);

  let nested = layer('position: fixed; z-index: 40');
  close = hideOutsideOverlay(nested);
  expect(host.inert).toBe(true);
  await hover(60, 60);
  expect(host.inert).toBe(true);
  close();
});

it('does not mistake page content next to an empty container for a closed host', async () => {
  let page = layer('');
  layer('', page);
  layer('position: fixed; inset: 0; z-index: 20', page).append(document.createElement('nav'));
  let modal = layer('position: fixed; z-index: 10');
  onTestFinished(hideOutsideOverlay(modal));
  await hover(50, 50);
  expect(page.inert).toBe(true);
});

it('respects stacking contexts retained by a filled animation', async () => {
  let portal = layer('');
  let child = layer(
    'position: fixed; top: 0; left: 0; width: 80px; height: 80px; z-index: 20',
    portal
  );
  let modal = layer('position: fixed; inset: 0; z-index: 10');
  let animation = portal.animate({opacity: [0, 1]}, {duration: 1, fill: 'forwards'});
  await animation.finished;
  expect(document.elementFromPoint(10, 10)).toBe(modal);
  onTestFinished(hideOutsideOverlay(modal));
  expect(portal.inert).toBe(true);

  animation.cancel();
  portal.style.opacity = '1';
  await expect.poll(() => portal.inert).toBe(false);
  expect(document.elementFromPoint(10, 10)).toBe(child);
});

it('isolates a notification portal if ordinary page content is added', async () => {
  let modal = layer('position: fixed; z-index: 10');
  let portal = layer('');
  portal.setAttribute('role', 'region');
  portal.tabIndex = -1;
  for (let i = 0; i < 6; i++) {
    layer('position: fixed; z-index: 20', portal).append(document.createElement('button'));
  }
  onTestFinished(hideOutsideOverlay(modal));
  expect(portal.inert).toBe(false);
  portal.append(document.createElement('button'));
  await expect.poll(() => portal.inert).toBe(true);
});
