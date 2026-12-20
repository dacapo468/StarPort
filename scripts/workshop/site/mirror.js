'use strict';
const theme = document.getElementById('theme');
const type = document.getElementById('type');
const search = document.getElementById('search');
const rows = [...document.querySelectorAll('li[data-type]')];
theme.value = StarportTheme.theme;
theme.addEventListener('change', () => StarportTheme.set(theme.value));
function update() {
  let count = 0;
  const words = search.value.trim().toLowerCase().split(/\s+/);
  for (const row of rows) {
    const text = row.textContent.toLowerCase();
    row.hidden = !!(type.value && row.dataset.type !== type.value) || words.some(word => !text.includes(word));
    if (!row.hidden) count++;
  }
  document.getElementById('count').textContent = count ? '共 ' + count + ' 项' : '没有匹配的内容';
}
type.addEventListener('change', update);
search.addEventListener('input', update);
