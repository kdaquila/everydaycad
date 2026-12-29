import { act, fireEvent } from "@testing-library/react";

/**
 * A click into a field, with what Chrome does to its selection. The test page does neither:
 * - A field that doesn't have the keyboard yet gets it after `mousedown`, with the selection that it
 *   was left with. What `mousedown` made of that is lost.
 * - A selection that is pressed on goes away, but only after `click`.
 */
export function clickAsInChrome(field: HTMLInputElement) {
  const { selectionStart, selectionEnd } = field;
  fireEvent.mouseDown(field);
  if (document.activeElement !== field) {
    act(() => field.focus());
    field.setSelectionRange(selectionStart, selectionEnd);
  }
  const isPressedOn = field.selectionStart !== field.selectionEnd;
  fireEvent.mouseUp(field);
  fireEvent.click(field);
  if (isPressedOn) field.setSelectionRange(field.value.length, field.value.length);
}
