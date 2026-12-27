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

import {expect, it, onTestFinished, vi} from 'vitest';
import {Overlay} from '../../src/overlays/Overlay';
import {page, userEvent} from 'vitest/browser';
import React, {ReactNode, useEffect, useRef, useState} from 'react';
import {render} from 'vitest-browser-react';
import {useModalOverlay} from '../../src/overlays/useModalOverlay';
import {useOverlayTriggerState} from 'react-stately/useOverlayTriggerState';

interface ModalProps {
  children: ReactNode;
  isDismissable?: boolean;
  label: string;
  onClose: () => void;
  zIndex: number;
}

function Modal({children, isDismissable = true, label, onClose, zIndex}: ModalProps) {
  let ref = useRef<HTMLDivElement>(null);
  let state = useOverlayTriggerState({isOpen: true, onOpenChange: onClose});
  let {modalProps, underlayProps} = useModalOverlay({isDismissable}, state, ref);

  // Unlike autoFocus, this runs once the focus scopes are set up. useDialog isn't used because it
  // re-focuses the dialog after a delay, which would hide focus being lost to the body.
  useEffect(() => {
    ref.current!.querySelector('input')!.focus();
  }, []);

  return (
    <Overlay shouldContainFocus>
      <div
        {...underlayProps}
        data-testid={`${label} backdrop`}
        style={{position: 'fixed', inset: 0, zIndex}}>
        <div {...modalProps} ref={ref} role="dialog" aria-label={label}>
          {children}
        </div>
      </div>
    </Overlay>
  );
}

interface ExampleProps {
  innerZIndex?: number;
  isDismissable?: boolean;
  isOpen?: boolean;
  onClose?: () => void;
}

function Example({
  innerZIndex = 30,
  isDismissable,
  isOpen = true,
  onClose = () => {}
}: ExampleProps) {
  let [isInnerOpen, setInnerOpen] = useState(false);
  return (
    <>
      <input aria-label="Background" />
      {isOpen && (
        <Modal label="Outer" isDismissable={isDismissable} onClose={onClose} zIndex={10}>
          <input aria-label="First" />
          <button aria-label="Open inner" onClick={() => setInnerOpen(true)} />
          <input aria-label="Last" />
          {isInnerOpen && (
            <Modal label="Inner" onClose={() => setInnerOpen(false)} zIndex={innerZIndex}>
              <input aria-label="Inner input" />
            </Modal>
          )}
        </Modal>
      )}
    </>
  );
}

// Layers are created outside React, like UI injected by another library.
function addLayer(zIndex: number, labels: string[], place: 'append' | 'prepend' = 'append') {
  let layer = document.createElement('div');
  layer.style.cssText = `position: fixed; top: ${zIndex * 4}px; right: 0; z-index: ${zIndex}`;
  layer.append(...createInputs(labels));
  document.body[place](layer);
  onTestFinished(() => layer.remove());
  return layer;
}

function createInputs(labels: string[]) {
  return labels.map(label => {
    let input = document.createElement('input');
    input.setAttribute('aria-label', label);
    return input;
  });
}

function getFocusedLabel() {
  return document.activeElement?.getAttribute('aria-label');
}

// Containment restores focus in an animation frame, so wait for it before asserting nothing moved.
async function waitForFocusToSettle() {
  for (let i = 0; i < 3; i++) {
    await new Promise(resolve => requestAnimationFrame(resolve));
  }
}

it.each(['append', 'prepend'] as const)(
  'cycles focus through a modal and a layer above it in both directions (%s)',
  async place => {
    addLayer(5, ['Below'], place);
    addLayer(20, ['Layer first', 'Layer last'], place);
    await render(<Example />);
    await expect.poll(getFocusedLabel).toBe('First');

    let expected = ['First', 'Last', 'Layer first', 'Layer last', 'Open inner'];
    for (let shift of [false, true]) {
      let visited: Array<string | null | undefined> = [];
      for (let i = 0; i < expected.length * 2; i++) {
        await userEvent.tab({shift});
        visited.push(getFocusedLabel());
      }

      // The second lap repeats the first, so focus never reached the background or left the window.
      let lap = visited.slice(0, expected.length);
      expect([...lap].sort()).toEqual(expected);
      expect(visited.slice(expected.length)).toEqual(lap);
    }
  }
);

it('does not take over Tab inside a closed shadow root above a modal', async () => {
  let layer = addLayer(20, []);
  let root = layer.attachShadow({mode: 'closed'});
  let [first, last] = createInputs(['Shadow first', 'Shadow last']);
  first.style.cssText = 'height: 32px; width: 80px';
  last.style.cssText = 'height: 32px; width: 80px';
  root.append(first, last);
  await render(<Example />);
  await expect.poll(getFocusedLabel).toBe('First');

  // The host is before the dialog in document order. Only native Tab
  // navigation can enter a closed shadow root.
  await userEvent.tab({shift: true});
  expect(root.activeElement).toBe(last);
  await userEvent.tab();
  expect(getFocusedLabel()).toBe('First');

  await userEvent.click(layer, {position: {x: 24, y: 12}});
  await waitForFocusToSettle();
  expect(root.activeElement).toBe(first);

  await userEvent.tab();
  await waitForFocusToSettle();
  expect(root.activeElement).toBe(last);

  await userEvent.tab({shift: true});
  await waitForFocusToSettle();
  expect(root.activeElement).toBe(first);
});

it('allows typing in an iframe above a modal', async () => {
  let layer = addLayer(20, []);
  let iframe = document.createElement('iframe');
  let loaded = new Promise(resolve => iframe.addEventListener('load', resolve, {once: true}));
  iframe.srcdoc =
    '<!doctype html><style>*{margin:0;box-sizing:border-box}input{width:100%;height:100vh}</style><input aria-label="Code">';
  layer.append(iframe);
  await loaded;

  let onClose = vi.fn();
  await render(<Example onClose={onClose} />);
  await expect.poll(getFocusedLabel).toBe('First');

  await userEvent.click(iframe);
  await waitForFocusToSettle();
  expect(document.activeElement).toBe(iframe);

  // Escape belongs to the iframe here, so it should not close the modal.
  await userEvent.keyboard('123{Escape}');
  expect(iframe.contentDocument!.querySelector('input')!.value).toBe('123');
  expect(onClose).not.toHaveBeenCalled();
});

it('wraps Tab from a frame inside a closed shadow root to the dialog', async () => {
  await render(<Example />);
  await expect.poll(getFocusedLabel).toBe('First');
  let host = addLayer(20, []);
  let root = host.attachShadow({mode: 'closed'});
  let frame = document.createElement('iframe');
  let loaded = new Promise(resolve => frame.addEventListener('load', resolve, {once: true}));
  frame.srcdoc = '<input style="width: 200px; height: 100px">';
  root.append(frame);
  await loaded;
  await userEvent.click(host, {position: {x: 40, y: 40}});
  await waitForFocusToSettle();
  expect(document.activeElement).toBe(host);
  await userEvent.tab();
  await expect.poll(getFocusedLabel).toBe('First');
});

it('does not leave focus on a covered control after Tab from a frame in the same closed root', async () => {
  await render(<Example />);
  await expect.poll(getFocusedLabel).toBe('First');
  let host = document.createElement('div');
  let root = host.attachShadow({mode: 'closed'});
  let frame = document.createElement('iframe');
  let loaded = new Promise(resolve => frame.addEventListener('load', resolve, {once: true}));
  frame.srcdoc = '<input style="width: 200px; height: 100px">';
  frame.style.cssText = 'position: fixed; right: 0; bottom: 0; z-index: 20';
  let [covered] = createInputs(['Covered']);
  covered.style.cssText = 'position: fixed; right: 0; bottom: 0; z-index: 1';
  root.append(frame, covered);
  document.body.append(host);
  onTestFinished(() => host.remove());
  await loaded;

  let {left, top} = frame.getBoundingClientRect();
  await userEvent.click(document.documentElement, {
    position: {x: left + 40, y: top + 40},
    force: true
  });
  await waitForFocusToSettle();
  expect(root.activeElement).toBe(frame);
  await userEvent.tab();
  await expect.poll(getFocusedLabel).toBe('First');
  expect(root.activeElement).toBe(null);
});

it('returns focus to the modal when the focused layer above it is removed', async () => {
  let layer = addLayer(20, ['Layer']);
  layer.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      layer.remove();
    }
  });
  let onClose = vi.fn();
  await render(<Example onClose={onClose} />);
  await expect.poll(getFocusedLabel).toBe('First');

  await userEvent.click(page.getByRole('textbox', {name: 'Layer'}));
  await waitForFocusToSettle();
  expect(getFocusedLabel()).toBe('Layer');

  await userEvent.keyboard('{Escape}');
  expect(layer.isConnected).toBe(false);
  expect(onClose).not.toHaveBeenCalled();

  // Without focus in the modal, keyboard users could not dismiss it.
  let dialog = page.getByRole('dialog').element();
  await expect.poll(() => dialog.contains(document.activeElement)).toBe(true);
  await userEvent.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledOnce();
});

it('does not lose focus when the backdrop is pressed from a layer above a modal', async () => {
  addLayer(20, ['Layer']);
  await render(<Example isDismissable={false} />);
  await expect.poll(getFocusedLabel).toBe('First');

  await userEvent.click(page.getByRole('textbox', {name: 'Layer'}));
  await userEvent.click(page.getByTestId('Outer backdrop'));
  await waitForFocusToSettle();

  // Firefox keeps focus where it was. Other browsers move it to the body unless it is restored.
  expect(['First', 'Layer']).toContain(getFocusedLabel());
});

it('updates which layers are available as nested modals open and close', async () => {
  let middle = addLayer(20, ['Middle']);
  let onClose = vi.fn();
  await render(<Example onClose={onClose} />);
  await expect.poll(getFocusedLabel).toBe('First');
  expect(middle.inert).toBe(false);

  // Safari doesn't focus buttons on click, so use the keyboard to have something to restore to.
  await userEvent.tab();
  expect(getFocusedLabel()).toBe('Open inner');
  await userEvent.keyboard('{Enter}');
  await expect.poll(getFocusedLabel).toBe('Inner input');
  await expect.poll(() => middle.inert).toBe(true);

  // Added while the outer modal is not the active one.
  let top = addLayer(40, ['Top']);
  let below = addLayer(5, ['Below']);
  await expect.poll(() => below.inert).toBe(true);
  expect(top.inert).toBe(false);

  await userEvent.keyboard('{Escape}');
  await expect.poll(getFocusedLabel).toBe('Open inner');
  await expect.poll(() => middle.inert).toBe(false);
  expect(top.inert).toBe(false);
  expect(below.inert).toBe(true);

  for (let label of ['Middle', 'Top']) {
    await userEvent.click(page.getByRole('textbox', {name: label}));
    await waitForFocusToSettle();
    expect(getFocusedLabel()).toBe(label);
  }
  expect(onClose).not.toHaveBeenCalled();
});

// usePopover sets a high z-index, so a modal opened from a popover often has a lower one.
it('does not treat a parent overlay as an independent layer above its nested modal', async () => {
  await render(<Example innerZIndex={5} />);
  await expect.poll(getFocusedLabel).toBe('First');
  let outer = page.getByRole('dialog').element();

  await userEvent.tab();
  await userEvent.keyboard('{Enter}');
  await expect.poll(getFocusedLabel).toBe('Inner input');
  await expect.poll(() => outer.closest('[inert]')).not.toBeNull();

  await userEvent.tab();
  expect(getFocusedLabel()).toBe('Inner input');
});

it('leaves focus in a layer when the modal below it closes', async () => {
  addLayer(20, ['Layer']);
  let {rerender} = await render(<Example />);
  await expect.poll(getFocusedLabel).toBe('First');
  await userEvent.click(page.getByRole('textbox', {name: 'Layer'}));

  await rerender(<Example isOpen={false} />);
  await waitForFocusToSettle();
  expect(getFocusedLabel()).toBe('Layer');
  await userEvent.click(page.getByRole('textbox', {name: 'Background'}));
  expect(getFocusedLabel()).toBe('Background');
});

it('restores focus when a layer becomes hidden without being removed', async () => {
  await render(<Example />);
  await expect.poll(getFocusedLabel).toBe('First');
  let layer = addLayer(20, ['Layer']);
  let input = layer.querySelector('input')!;
  await userEvent.click(input);
  await waitForFocusToSettle();
  expect(document.activeElement).toBe(input);
  layer.hidden = true;
  await expect.poll(getFocusedLabel).toBe('First');
});
