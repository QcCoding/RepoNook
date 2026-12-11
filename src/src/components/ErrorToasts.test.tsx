import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Dialog } from './Dialog';
import { ErrorToastProvider, useErrorToast } from './ErrorToasts';

function Dialogs() {
  const notify = useErrorToast();
  return <>
    <Dialog title="设置" onClose={() => {}}><input aria-label="外层输入" /></Dialog>
    <Dialog title="确认设置" onClose={() => {}}>
      <input aria-label="当前输入" defaultValue="草稿" />
      <button onClick={() => notify('读取失败')}>读取</button>
      <button onClick={() => notify('保存失败')}>保存</button>
    </Dialog>
  </>;
}

afterEach(() => vi.useRealTimers());

it('keeps notifications above the dialog tree and dismisses each on its own schedule', () => {
  vi.useFakeTimers();
  render(<ErrorToastProvider><Dialogs /></ErrorToastProvider>);
  const input = screen.getByRole('textbox', { name: '当前输入' });
  fireEvent.click(screen.getByRole('button', { name: '读取' }));
  act(() => vi.advanceTimersByTime(3000));
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  const stack = screen.getByRole('region', { name: '错误通知' });
  expect(stack.parentElement).toBe(document.body);
  expect(within(stack).getAllByRole('alert')).toHaveLength(2);
  expect(document.activeElement).toBe(input);
  expect(screen.getAllByRole('dialog')).toHaveLength(2);

  act(() => vi.advanceTimersByTime(1999));
  expect(stack.querySelector('[data-closing="true"]')).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(stack.querySelector('[data-closing="true"]')?.textContent).toContain('读取失败');
  act(() => vi.advanceTimersByTime(180));
  expect(within(stack).getAllByRole('alert')).toHaveLength(1);
  expect(within(stack).getByRole('alert').textContent).toBe('保存失败');
  fireEvent.click(within(stack).getByRole('button', { name: '关闭错误' }));
  expect(stack.querySelector('[data-closing="true"]')).toBeTruthy();
  act(() => vi.advanceTimersByTime(180));
  expect(within(stack).queryByRole('alert')).toBeNull();
  expect(document.activeElement).toBe(input);
});
