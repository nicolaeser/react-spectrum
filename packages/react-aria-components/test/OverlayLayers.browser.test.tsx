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

import {Button} from '../src/Button';
import {ComboBox} from '../src/ComboBox';
import {Dialog, DialogTrigger} from '../src/Dialog';
import {expect, it, onTestFinished, vi} from 'vitest';
import {Input} from '../src/Input';
import {ListBox, ListBoxItem} from '../src/ListBox';
import {Modal, ModalOverlay} from '../src/Modal';
import {page, userEvent} from 'vitest/browser';
import {Popover} from '../src/Popover';
import React from 'react';
import {render} from 'vitest-browser-react';

async function openOverlay(type: 'Modal' | 'Popover') {
  let dialog = (
    <Dialog aria-label="Settings">
      <input aria-label="Name" />
    </Dialog>
  );

  let {container} = await render(
    <DialogTrigger>
      <Button>Open</Button>
      {type === 'Modal' ? (
        <ModalOverlay
          isDismissable
          data-testid="backdrop"
          style={{position: 'fixed', inset: 0, zIndex: 10}}>
          <Modal>{dialog}</Modal>
        </ModalOverlay>
      ) : (
        <Popover style={{zIndex: 10}}>{dialog}</Popover>
      )}
    </DialogTrigger>
  );

  let trigger = page.getByRole('button', {name: 'Open'});
  await userEvent.click(trigger);
  await expect.element(page.getByRole('dialog')).toHaveFocus();
  await expect.element(container).toHaveAttribute('inert');
  return {trigger, container};
}

function addLayer(zIndex: number, mode?: ShadowRootMode) {
  let host = document.createElement('div');
  host.style.cssText = `position: fixed; top: 16px; right: 16px; z-index: ${zIndex}; display: grid`;
  let root = mode ? host.attachShadow({mode}) : host;
  let input = document.createElement('input');
  root.appendChild(input);
  document.body.appendChild(host);
  onTestFinished(() => host.remove());
  return {host, input};
}

it.each(['Modal', 'Popover'] as const)(
  'allows typing and tabbing in a layer already above a %s without dismissing it',
  async type => {
    let {host, input} = addLayer(20);
    let {trigger, container} = await openOverlay(type);
    expect(host.inert).toBe(false);

    let onClick = vi.fn();
    input.addEventListener('click', onClick);
    await userEvent.click(input);
    expect(onClick).toHaveBeenCalledOnce();
    await userEvent.keyboard('test');
    expect(input.value).toBe('test');
    await expect.element(input).toHaveFocus();
    expect(container.inert).toBe(true);

    let name = page.getByRole('textbox', {name: 'Name'});
    await userEvent.tab({shift: true});
    await expect.element(name).toHaveFocus();
    await userEvent.tab();
    await expect.element(input).toHaveFocus();
    await userEvent.tab();
    await userEvent.keyboard('{Escape}');
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    await expect.element(trigger).toHaveFocus();
    expect(container.inert).toBe(false);
  }
);

it.each(['open', 'closed'] as const)(
  'allows input in a new %s shadow root above a modal and still dismisses on backdrop click',
  async mode => {
    await openOverlay('Modal');
    let {host, input} = addLayer(20, mode);
    let {host: background} = addLayer(5);
    await expect.element(background).toHaveAttribute('inert');
    expect(host.inert).toBe(false);

    // Click through the host's center so the browser hit-tests the input even in a closed root.
    await userEvent.click(host);
    await userEvent.keyboard('test{Escape}');
    expect(input.value).toBe('test');
    await expect.element(page.getByRole('dialog')).toBeInTheDocument();

    await userEvent.click(page.getByTestId('backdrop'));
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    expect(background.inert).toBe(false);
  }
);

it.each(['Modal', 'Popover'] as const)(
  'allows an inline autofill button to open a separate suggestion above a %s',
  async type => {
    let {container} = await openOverlay(type);
    let input = page.getByRole('textbox').element() as HTMLInputElement;
    input.style.width = '220px';
    input.style.height = '36px';
    await userEvent.click(input);
    let {right, bottom, top} = input.getBoundingClientRect();

    // Both controls appear over the form but live in independent, unmarked portals.
    function addButton(label: string, y: number) {
      let host = document.createElement('div');
      host.style.cssText = `position: fixed; top: ${y}px; left: ${right - 36}px; z-index: 2147483647; display: grid`;
      let button = document.createElement('button');
      button.textContent = label;
      host.attachShadow({mode: 'closed'}).append(button);
      document.body.append(host);
      onTestFinished(() => host.remove());
      let rect = host.getBoundingClientRect();
      expect(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)).toBe(
        host
      );
      return {host, button};
    }

    let badge = addButton('…', top);
    let showSuggestions = vi.fn();
    badge.button.addEventListener('click', showSuggestions);
    await userEvent.click(badge.host);
    expect(showSuggestions).toHaveBeenCalledOnce();

    let suggestion = addButton('Fill', bottom);
    let onInput = vi.fn();
    input.addEventListener('input', onInput);
    suggestion.button.addEventListener('click', () => {
      input.value = '314159';
      input.dispatchEvent(new Event('input', {bubbles: true}));
      suggestion.host.remove();
      badge.host.remove();
      input.focus();
    });
    await userEvent.click(suggestion.host);
    expect(onInput).toHaveBeenCalledOnce();
    expect(input.value).toBe('314159');
    await expect.element(input).toHaveFocus();
    expect(container.inert).toBe(true);
    await expect.element(page.getByRole('dialog')).toBeInTheDocument();
  }
);

// The host has no box or styles, so nothing outside the closed root reveals the position of the inputs.
function addOpaqueHost(...zIndexes: number[]) {
  let host = document.createElement('div');
  let root = host.attachShadow({mode: 'closed'});
  root.addEventListener('keydown', e => e.stopPropagation());
  let inputs = zIndexes.map(zIndex => {
    let input = document.createElement('input');
    input.style.cssText = `position: fixed; right: 0; bottom: 0; width: 80px; height: 30px; z-index: ${zIndex}`;
    root.append(input);
    return input;
  });
  document.body.append(host);
  onTestFinished(() => host.remove());
  return {host, inputs};
}

// Away from the dialog, where only the browser's hit test can find the inputs.
let overHost = () => ({position: {x: innerWidth - 40, y: innerHeight - 15}, force: true});

it.each(['Modal', 'Popover'] as const)(
  'allows the pointer to use fixed content of an unpositioned closed shadow root above a %s',
  async type => {
    await openOverlay(type);
    let name = page.getByRole('textbox', {name: 'Name'});
    await userEvent.click(name);

    let {
      host,
      inputs: [input, covered]
    } = addOpaqueHost(200000, 1);
    let onFocus = vi.fn();
    covered.style.pointerEvents = 'none';
    covered.addEventListener('focus', onFocus);
    await expect.poll(() => host.inert).toBe(true);

    // The browser can't tell us which controls Tab would reach, so it never enters the host.
    await userEvent.tab();
    await userEvent.tab({shift: true});
    expect(document.activeElement).not.toBe(host);

    await userEvent.click(document.documentElement, overHost());
    await userEvent.keyboard('test');
    expect(input.value).toBe('test');
    expect(document.activeElement).toBe(host);
    await expect.element(page.getByRole('dialog')).toBeInTheDocument();

    // Checking the paint order must not trigger another check.
    let onMutation = vi.fn();
    let observer = new MutationObserver(onMutation);
    observer.observe(document, {subtree: true, childList: true, attributes: true});
    await new Promise(resolve => setTimeout(resolve, 100));
    observer.disconnect();
    expect(onMutation).not.toHaveBeenCalled();

    await userEvent.tab();
    await expect.element(name).toHaveFocus();
    await userEvent.tab({shift: true});
    expect(host.inert).toBe(true);
    expect(onFocus).not.toHaveBeenCalled();
  }
);

it('keeps an unpositioned closed shadow root inert if its content is behind the modal', async () => {
  await openOverlay('Modal');
  let {
    host,
    inputs: [input]
  } = addOpaqueHost(5);
  let onClick = vi.fn();
  input.addEventListener('click', onClick);
  await expect.poll(() => host.inert).toBe(true);
  await userEvent.click(document.documentElement, overHost());
  await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
  expect(onClick).not.toHaveBeenCalled();
  expect(host.inert).toBe(false);
});

it('follows the paint order under the pointer between a popover and its backdrop', async () => {
  await openOverlay('Popover');
  let {
    host,
    inputs: [input]
  } = addOpaqueHost(5);
  let {position} = overHost();
  let hover = (x: number) =>
    userEvent.hover(document.documentElement, {position: {x, y: position.y}, force: true});
  await hover(position.x);
  expect(host.inert).toBe(true);

  input.style.zIndex = '200000';
  await hover(position.x + 5);
  expect(host.inert).toBe(false);

  // Using one part of the host doesn't make the parts behind the popover available.
  input.style.zIndex = '5';
  await hover(position.x);
  expect(host.inert).toBe(true);
});

it('keeps the modal background inert and foreground accessible while a ComboBox is open', async () => {
  let {host, input} = addLayer(20);
  let {container} = await render(
    <ModalOverlay isOpen style={{position: 'fixed', inset: 0, zIndex: 10}}>
      <Modal>
        <Dialog aria-label="Settings">
          <ComboBox menuTrigger="focus" aria-label="Color">
            <Input />
            <Button>Colors</Button>
            <Popover>
              <ListBox>
                <ListBoxItem>Blue</ListBoxItem>
              </ListBox>
            </Popover>
          </ComboBox>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
  await userEvent.click(page.getByRole('combobox'));
  await expect.element(page.getByRole('listbox')).toBeInTheDocument();
  let {host: background} = addLayer(5);
  await expect.element(background).toHaveAttribute('inert');
  expect(container.inert).toBe(true);
  expect(host.inert).toBe(false);
  expect(host.hasAttribute('aria-hidden')).toBe(false);
  await userEvent.click(input);
  await userEvent.keyboard('blue');
  expect(input.value).toBe('blue');
  await expect.element(page.getByRole('dialog')).toBeInTheDocument();
});
