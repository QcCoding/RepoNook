import { act } from '@testing-library/react';
import { EditorView } from '@codemirror/view';

// jsdom has no layout engine. CodeMirror measures the caret after keyboard input.
if (!Range.prototype.getClientRects) {
  Object.defineProperties(Range.prototype, {
    getClientRects: { value: () => [] },
    getBoundingClientRect: { value: () => new DOMRect() },
  });
}

export function editorView(element: HTMLElement) {
  return EditorView.findFromDOM(element.closest<HTMLElement>('.cm-editor')!)!;
}

export function changeText(element: HTMLElement, insert: string) {
  const view = editorView(element);
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert }, userEvent: 'input' }));
}

export function selectText(element: HTMLElement, anchor: number, head = anchor) {
  act(() => editorView(element).dispatch({ selection: { anchor, head } }));
}