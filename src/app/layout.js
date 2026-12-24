// Small-screen layout. The CSS places the credit under the title and the
// building card above the panel; their heights change as the title wraps
// and the panel folds, so they are measured here and handed over as CSS
// variables. On phones the panel starts folded to the clock, leaving the
// city in view; the fold button opens it.
export function createLayout(doc = document, win = window) {
  const root = doc.documentElement;
  const title = doc.querySelector('#title');
  const panel = doc.querySelector('#panel');
  const fold = doc.querySelector('#fold');
  const small = win.matchMedia('(max-width: 720px)');

  const measure = () => {
    root.style.setProperty('--title-h', `${Math.ceil(title.getBoundingClientRect().height)}px`);
    root.style.setProperty('--panel-h', `${Math.ceil(panel.getBoundingClientRect().height)}px`);
  };

  const setFolded = (folded) => {
    panel.classList.toggle('folded', folded);
    fold.setAttribute('aria-expanded', String(!folded));
    fold.textContent = folded ? '展开' : '收起';
    measure();
  };

  const applyScreen = () => {
    fold.hidden = !small.matches;
    setFolded(small.matches);
  };

  fold.addEventListener('click', () => setFolded(!panel.classList.contains('folded')));
  small.addEventListener('change', applyScreen);
  if (typeof win.ResizeObserver === 'function') {
    const observer = new win.ResizeObserver(measure);
    observer.observe(title);
    observer.observe(panel);
  } else {
    win.addEventListener('resize', measure);
  }
  applyScreen();
  return { measure, setFolded };
}
