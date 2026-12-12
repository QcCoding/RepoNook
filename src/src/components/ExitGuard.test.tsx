import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ExitGuard } from './ExitGuard';

const mocks = vi.hoisted(() => ({ listen: vi.fn(), destroy: vi.fn() }));
vi.mock('../lib/api', () => ({ desktop: true }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ onCloseRequested: mocks.listen, destroy: mocks.destroy }) }));
afterEach(cleanup);

it('cancels native close and waits for a successful save before destroying the window', async () => {
  mocks.listen.mockResolvedValue(vi.fn());
  mocks.destroy.mockResolvedValue(undefined);
  const save = vi.fn(), report = vi.fn(), preventDefault = vi.fn();
  const drafts = [{ label: 'a.txt', save, review: vi.fn() }];
  const ui = render(<ExitGuard drafts={drafts} busy={false} report={report}/>);
  const request = () => act(() => { mocks.listen.mock.calls[0][0]({ preventDefault }); });
  request();
  expect(preventDefault).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText('取消'));
  expect(mocks.destroy).not.toHaveBeenCalled();
  request();
  save.mockImplementation(() => ui.rerender(<ExitGuard drafts={drafts} busy report={report}/>));
  fireEvent.click(screen.getByText('保存并关闭'));
  expect(save).toHaveBeenCalledOnce();
  expect(mocks.destroy).not.toHaveBeenCalled();
  ui.rerender(<ExitGuard drafts={[]} busy={false} report={report}/>);
  await waitFor(() => expect(mocks.destroy).toHaveBeenCalledOnce());
});
