import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Confirmation } from './confirmation';

let effect: () => () => void;
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useEffect: (run: typeof effect) => { effect = run; },
}));

it('shows the client, device and granted permissions with both navigation options', () => {
  const html = renderToStaticMarkup(
    <Confirmation client="Notes" device="Studio PC" permissions={['Read files', 'View your profile']}
      onContinue={vi.fn()} />,
  );
  expect(html).toContain('Notes');
  expect(html).toContain('Studio PC');
  expect(html).toContain('Read files');
  expect(html).toContain('View your profile');
  expect(html).not.toContain('Run commands');
  expect(html).toContain('href="/dashboard"');
  expect(html).toContain('Continue now');
});

it('continues after six seconds and cancels the redirect on unmount', () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  try {
    const onContinue = vi.fn();
    renderToStaticMarkup(<Confirmation client="Notes" device="PC" permissions={[]} onContinue={onContinue} />);
    const cancel = effect();
    vi.advanceTimersByTime(5999);
    expect(onContinue).not.toHaveBeenCalled();
    cancel();
    vi.advanceTimersByTime(1);
    expect(onContinue).not.toHaveBeenCalled();
    effect();
    vi.advanceTimersByTime(6000);
    expect(onContinue).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
