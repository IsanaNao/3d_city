// Entry point. The viewer needs WebGL 2; without it, say so instead of
// leaving the page on "preparing" with an error in the console, and skip
// downloading three.js. A start-up failure inside the viewer lands on the
// same notice.
import './style.css';

export function webgl2Available(doc = document) {
  try {
    const canvas = doc.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export function showProblem(title, detail, doc = document) {
  const gate = doc.querySelector('#gate');
  const box = doc.createElement('div');
  const h2 = doc.createElement('h2');
  h2.textContent = title;
  const p = doc.createElement('p');
  p.textContent = detail;
  box.append(h2, p);
  gate.replaceChildren(box);
  gate.hidden = false;
  const stats = doc.querySelector('#stats');
  if (stats) stats.textContent = title;
}

const NO_WEBGL = [
  '这个浏览器打不开三维视图',
  '页面需要 WebGL 2。请换用新版 Chrome、Edge、Firefox 或 Safari；如果已经是新版，检查浏览器设置里的「硬件加速」是否打开，或者更新显卡驱动。',
];

if (typeof window !== 'undefined') {
  if (!webgl2Available()) {
    showProblem(...NO_WEBGL);
  } else {
    import('./main.js').catch((error) => {
      console.error(error);
      if (/WebGL/i.test(String(error?.message))) showProblem(...NO_WEBGL);
      else showProblem('三维视图启动失败', `${error?.message || error}。刷新页面再试一次；如果仍然失败，请把这条信息反馈给维护者。`);
    });
  }
}
