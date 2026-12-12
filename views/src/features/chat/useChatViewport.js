import { useLayoutEffect, useRef } from 'react';

export function useChatViewport(listRef, followLatest, ready) {
  const root = useRef(null);
  useLayoutEffect(() => {
    if (!ready) return;
    const el = root.current;
    if (!el) return;
    // iOS moves the visual viewport when the keyboard opens without resizing the page.
    const viewport = window.visualViewport;
    const resize = () => {
      el.style.height = viewport ? viewport.height + 'px' : '100dvh';
      el.style.top = (viewport?.offsetTop ?? 0) + 'px';
      el.toggleAttribute('data-compact', (viewport?.height ?? window.innerHeight) < 520);
    };
    resize();
    viewport?.addEventListener('resize', resize);
    viewport?.addEventListener('scroll', resize);
    window.addEventListener('resize', resize);
    const observer = window.ResizeObserver && new ResizeObserver(() => {
      const list = listRef.current;
      if (list && followLatest.current) list.scrollTop = list.scrollHeight;
    });
    if (listRef.current) observer?.observe(listRef.current);
    return () => {
      observer?.disconnect();
      viewport?.removeEventListener('resize', resize);
      viewport?.removeEventListener('scroll', resize);
      window.removeEventListener('resize', resize);
    };
  }, [listRef, followLatest, ready]);
  return root;
}
