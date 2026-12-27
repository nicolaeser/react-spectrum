import {
  fireEvent,
  installMouseEvent,
  installPointerEvent,
  render
} from '@react-spectrum/test-utils-internal';
import {mergeProps} from '../../src/utils/mergeProps';
import React, {useRef} from 'react';
import {useInteractOutside} from '../../src/interactions/useInteractOutside';
import {useModalOverlay} from '../../src/overlays/useModalOverlay';
import {useOverlay} from '../../src/overlays/useOverlay';
import {useOverlayTriggerState} from 'react-stately/useOverlayTriggerState';

function Example(props) {
  let ref = useRef();
  let state = useOverlayTriggerState(props);
  let {modalProps, underlayProps} = useModalOverlay(props, state, ref);
  let modal = (
    <div ref={ref} {...modalProps} style={props.style} data-testid={props['data-testid'] || 'test'}>
      {props.children}
    </div>
  );
  return props.withoutUnderlay ? (
    modal
  ) : (
    <div {...mergeProps(underlayProps, props.underlayProps || {})}>{modal}</div>
  );
}

describe('useModalOverlay', function () {
  it('only exposes layers above the active modal as nested modals open and close', function () {
    function Test({outer, inner}) {
      return (
        <>
          <button style={{position: 'fixed', zIndex: 5}}>Background</button>
          <button style={{position: 'fixed', zIndex: 20}}>Suggestion</button>
          {outer && <Example isOpen withoutUnderlay style={{position: 'fixed', zIndex: 10}} />}
          {inner && <Example isOpen withoutUnderlay style={{position: 'fixed', zIndex: 30}} />}
        </>
      );
    }

    let {getByRole, queryByRole, rerender} = render(<Test outer />);
    expect(getByRole('button')).toHaveTextContent('Suggestion');

    rerender(<Test outer inner />);
    expect(queryByRole('button')).toBeNull();

    rerender(<Test outer />);
    expect(getByRole('button')).toHaveTextContent('Suggestion');

    rerender(<Test />);
    expect(getByRole('button', {name: 'Background'})).toBeInTheDocument();

    // Mount both together, then remove the lower modal first.
    rerender(<Test outer inner />);
    expect(queryByRole('button')).toBeNull();
    rerender(<Test inner />);
    expect(queryByRole('button')).toBeNull();
    rerender(<Test />);
    expect(getByRole('button', {name: 'Suggestion'})).toBeInTheDocument();
  });

  describe.each`
    type                | prepare                | actions
    ${'Mouse Events'}   | ${installMouseEvent}   | ${[el => fireEvent.mouseDown(el, {button: 0}), el => fireEvent.mouseUp(el, {button: 0})]}
    ${'Pointer Events'} | ${installPointerEvent} | ${[el => fireEvent.pointerDown(el, {button: 0, pointerId: 1}), el => fireEvent.pointerUp(el, {button: 0, pointerId: 1})]}
    ${'Touch Events'}   | ${() => {}}            | ${[el => fireEvent.touchStart(el, {changedTouches: [{identifier: 1}]}), el => fireEvent.touchEnd(el, {changedTouches: [{identifier: 1}]})]}
  `('$type', ({actions: [pressStart, pressEnd], prepare}) => {
    prepare();

    it('lets an outside listener observe a foreground press without dismissing nested overlays', function () {
      let outside = jest.fn();
      let close = jest.fn();
      let filter = jest.fn(() => true);
      function Editor() {
        let editor = useRef();
        let dropdown = useRef();
        useInteractOutside({ref: editor, onInteractOutside: outside});
        let {overlayProps} = useOverlay(
          {
            isOpen: true,
            isDismissable: true,
            shouldCloseOnInteractOutside: filter,
            onClose: close
          },
          dropdown
        );
        return (
          <div ref={editor}>
            <Example isOpen withoutUnderlay style={{position: 'fixed', zIndex: 10}}>
              <div {...overlayProps} ref={dropdown}>
                Dropdown
              </div>
              <button>Content</button>
            </Example>
          </div>
        );
      }

      let {getByText} = render(
        <>
          <Editor />
          <button style={{position: 'fixed', zIndex: 20}}>Suggestion</button>
        </>
      );
      let suggestion = getByText('Suggestion');
      pressStart(suggestion);
      pressEnd(suggestion);
      fireEvent.click(suggestion);
      expect(outside).toHaveBeenCalledTimes(1);
      expect(filter).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();

      let content = getByText('Content');
      pressStart(content);
      pressEnd(content);
      fireEvent.click(content);
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('allows interaction above a modal without an underlay and still dismisses outside', function () {
      let onOpenChange = jest.fn();
      let onClick = jest.fn();
      let {getByRole} = render(
        <>
          <Example isOpen isDismissable withoutUnderlay onOpenChange={onOpenChange} />
          <div style={{position: 'fixed', zIndex: 10}}>
            <button onClick={onClick}>Suggestion</button>
          </div>
        </>
      );

      let suggestion = getByRole('button');
      pressStart(suggestion);
      pressEnd(suggestion);
      fireEvent.click(suggestion);
      expect(onClick).toHaveBeenCalledTimes(1);
      expect(onOpenChange).not.toHaveBeenCalled();

      pressStart(document.body);
      pressEnd(document.body);
      fireEvent.click(document.body);
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it('should hide the overlay when clicking outside if shouldCloseOnInteractOutside returns true', function () {
      let onOpenChange = jest.fn();
      render(
        <Example
          isOpen
          onOpenChange={onOpenChange}
          isDismissable
          shouldCloseOnInteractOutside={target => target === document.body}
        />
      );
      pressStart(document.body);
      pressEnd(document.body);
      fireEvent.click(document.body);
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it('should not hide the overlay when clicking outside if shouldCloseOnInteractOutside returns false', function () {
      let onOpenChange = jest.fn();
      render(
        <Example
          isOpen
          onOpenChange={onOpenChange}
          isDismissable
          shouldCloseOnInteractOutside={target => target !== document.body}
        />
      );
      pressStart(document.body);
      pressEnd(document.body);
      fireEvent.click(document.body);
      expect(onOpenChange).not.toHaveBeenCalled();
    });
  });
});
