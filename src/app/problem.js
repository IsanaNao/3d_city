// The notice over the view when the city cannot be shown: no WebGL, a
// failed start-up, or data compiled by older code.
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
