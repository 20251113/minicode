// 명령 팔레트 (Ctrl+Shift+P, F1): 메뉴의 모든 명령과 편집기 기능을 이름으로 찾아 실행한다.
// Ctrl+P 에서 '>' 를 입력해도 여기로 넘어온다.

interface PaletteItem {
  id: string;
  label: string;
  /** 앞에 붙는 분류 (파일, 편집, 편집기 ...) */
  group: string;
  accel?: string;
  run: () => unknown;
}

const palBox = el('cmd-palette');
const palInput = el<HTMLInputElement>('cp-input');
const palList = el('cp-list');
const RECENT_CMDS_KEY = 'mini-code.recent-commands';
let palAll: PaletteItem[] = [];
let palItems: { item: PaletteItem; idx: number[]; recent: boolean }[] = [];
let palSel = 0;
let palReturnFocus: HTMLElement | null = null;

function recentCommands(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_CMDS_KEY) || '[]');
  } catch {
    return [];
  }
}

/** 팔레트에 보여 줄 명령 모으기 (열 때마다 새로: 편집기 기능은 파일 종류에 따라 달라진다) */
function collectPaletteItems(): PaletteItem[] {
  const out: PaletteItem[] = [];
  const seen = new Set<string>();
  for (const m of MENUS) {
    for (const it of m.items) {
      if (!it.cmd || !it.label || seen.has(it.cmd) || !commands[it.cmd]) continue;
      seen.add(it.cmd);
      const cmd = it.cmd;
      out.push({ id: `cmd:${cmd}`, label: it.label.replace(/\.\.\.$/, ''), group: m.label, accel: it.accel, run: () => commands[cmd]() });
    }
  }
  // 테마는 바로 고를 수 있게
  for (const t of THEMES) {
    out.push({ id: `theme:${t.id}`, label: `색 테마: ${t.label}`, group: '기본 설정', run: () => applyTheme(t) });
  }
  // Monaco 편집기 기능 (주석, 줄 복제, 대소문자 바꾸기 등 수십 가지)
  if (activeTab()) {
    const ed = editor;
    for (const a of ed.getSupportedActions()) {
      if (!a.label || seen.has(a.id)) continue;
      seen.add(a.id);
      out.push({ id: `ed:${a.id}`, label: a.label, group: '편집기', run: () => (ed.focus(), a.run()) });
    }
  }
  return out;
}

function openPalette(initial = '') {
  if (!palBox.hidden) return palInput.focus();
  palReturnFocus = document.activeElement as HTMLElement | null;
  palAll = collectPaletteItems();
  palBox.hidden = false;
  palInput.value = initial;
  palInput.focus();
  updatePalette();
}

function closePalette(restoreFocus = true) {
  palBox.hidden = true;
  if (restoreFocus) (palReturnFocus && document.contains(palReturnFocus) ? palReturnFocus : editor).focus?.();
}

function updatePalette() {
  const q = palInput.value.replace(/^>\s*/, '').trim();
  const recent = recentCommands();
  if (!q) {
    // 최근에 쓴 명령을 먼저
    const rec = recent.map((id) => palAll.find((p) => p.id === id)).filter(Boolean) as PaletteItem[];
    const rest = palAll.filter((p) => !rec.includes(p));
    palItems = [...rec.map((item) => ({ item, idx: [], recent: true })), ...rest.map((item) => ({ item, idx: [], recent: false }))];
  } else {
    palItems = palAll
      .map((item) => {
        const text = `${item.group}: ${item.label}`;
        // 분류를 빼고 이름만으로도 찾을 수 있게 둘 다 시도
        const m1 = fuzzyMatch(q.replace(/\s+/g, ''), item.label.replace(/\s+/g, ' '));
        const m2 = fuzzyMatch(q.replace(/\s+/g, ''), text);
        const off = item.group.length + 2;
        const best = m1 && (!m2 || m1.score + 5 >= m2.score) ? { score: m1.score + 5, idx: m1.idx.map((i) => i + off) } : m2;
        return best && { item, score: best.score + (recent.includes(item.id) ? 3 : 0), idx: best.idx };
      })
      .filter(Boolean)
      .sort((a, b) => b!.score - a!.score)
      .map((x) => ({ item: x!.item, idx: x!.idx, recent: false }));
  }
  palSel = 0;
  renderPalette();
}

function renderPalette() {
  palList.replaceChildren();
  if (!palItems.length) {
    palList.innerHTML = '<div class="qo-empty">일치하는 명령이 없습니다.</div>';
    return;
  }
  // 너무 많으면 앞부분만 그린다
  palItems.slice(0, 150).forEach((it, i) => {
    const row = document.createElement('div');
    row.className = 'qo-item cp-item' + (i === palSel ? ' selected' : '');
    const label = document.createElement('span');
    label.className = 'cp-label';
    const text = `${it.item.group}: ${it.item.label}`;
    const hit = new Set(it.idx);
    for (let k = 0; k < text.length; k++) {
      const ch = document.createElement(hit.has(k) ? 'b' : 'span');
      ch.textContent = text[k];
      if (k < it.item.group.length + 2) ch.classList.add('cp-group');
      label.appendChild(ch);
    }
    row.appendChild(label);
    if (it.recent && i === 0) {
      const tag = document.createElement('span');
      tag.className = 'cp-tag';
      tag.textContent = '최근 사용';
      row.appendChild(tag);
    }
    if (it.item.accel) {
      const k = document.createElement('kbd');
      k.textContent = it.item.accel;
      row.appendChild(k);
    }
    row.onmousedown = (e) => {
      e.preventDefault();
      palSel = i;
      acceptPalette();
    };
    palList.appendChild(row);
  });
  palList.children[palSel]?.scrollIntoView({ block: 'nearest' });
}

function acceptPalette() {
  const it = palItems[palSel];
  if (!it) return;
  const list = [it.item.id, ...recentCommands().filter((id) => id !== it.item.id)].slice(0, 10);
  localStorage.setItem(RECENT_CMDS_KEY, JSON.stringify(list));
  closePalette();
  // 포커스가 돌아온 뒤 실행 (편집기 기능은 포커스가 있어야 동작)
  setTimeout(() => it.item.run(), 0);
}

palInput.addEventListener('input', updatePalette);
palInput.addEventListener('keydown', (e) => {
  const n = Math.min(palItems.length, 150);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!n) return;
    palSel = (palSel + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
    renderPalette();
  } else if (e.key === 'PageDown' || e.key === 'PageUp') {
    e.preventDefault();
    if (!n) return;
    palSel = Math.max(0, Math.min(n - 1, palSel + (e.key === 'PageDown' ? 10 : -10)));
    renderPalette();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    acceptPalette();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closePalette();
  } else if (e.key === 'Backspace' && palInput.value === '>') {
    // '>' 를 지우면 파일로 이동(Ctrl+P)으로 돌아간다
    e.preventDefault();
    closePalette(false);
    if (rootFolder) openQuickOpen();
  }
});
palInput.addEventListener('blur', () => closePalette(false));

// Ctrl+P 에서 '>' 를 입력하면 명령 팔레트로
qoInput.addEventListener('input', () => {
  if (qoInput.value.startsWith('>')) {
    const v = qoInput.value;
    closeQuickOpen();
    openPalette(v);
  }
});

commands['command-palette'] = () => openPalette('>');
shortcutMap.set('true|true|false|KeyP', 'command-palette');
shortcutMap.set('false|false|false|F1', 'command-palette'); // Monaco 기본 팔레트 대신
