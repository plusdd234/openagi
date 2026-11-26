'use strict';
/* 探针：建模工作台内核（js/md-workbench.js）
 * 用法：node tools/probe-md-workbench.js
 *
 * 判据（数据级，不看截图）：
 *  ① 面板注册表：大纲 / 右侧 / 内容浏览器 / 工具架 都有尺寸与显隐描述；
 *     三条分割条真实挂在 DOM 上，方向与面板一致。顶栏命令搜索 / 工作区按钮 /
 *     视口分角读数存在，且窄窗口下不溢出。
 *  ② 分割条拖动改尺寸、双击复位；布局写回 style.flexBasis。
 *  ③ 命令注册表：菜单命令 + 工作台命令同源；runCommand 能真正切面板。
 *  ④ 命令面板：API / Ctrl+Shift+P / 顶栏按钮三种入口、搜索过滤、Esc 关闭。
 *  ⑤ 布局读取：预置 localStorage 后重新加载，尺寸按存档恢复（?nostore=1 只禁写不禁读），
 *     非预设布局启动时工作区标识为「自定义」。
 *  ⑦ 工作区预设：宽视口 / 建模 切换时面板显隐与标识同步。
 */
const { pathToFileURL } = require('url');
const { chromium } = require('playwright-core');
const path = require('path');
const { createRun } = require('./probe-run');

const RUN = createRun('probe-md-workbench');
const ROOT = path.resolve(__dirname, '..');
const URL = pathToFileURL(path.join(ROOT, 'index.html')).href + '?nostore=1';

let fails = 0;
function check(ok, name, extra) {
  console.log((ok ? ' ✅ ' : ' ❌ ') + name + (extra ? ' · ' + extra : ''));
  if (!ok) fails++;
}

(async () => {
  const errors = [];
  const browser = await chromium.launch({ channel: 'msedge' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (e) => errors.push('PAGEERR ' + (e && e.message)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE ' + m.text()); });

  async function boot() {
    await page.waitForFunction(() => !!(window.modelDesk && window.modelDesk.getDocument && window.modelDesk.getDocument()), null, { timeout: 45000 });
    await page.waitForTimeout(500);
  }

  await page.goto(URL, { waitUntil: 'load' });
  await page.waitForTimeout(800);
  await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} window.openDeskApp('modeldesk'); });
  await boot();

  /* ---------- ① 面板注册表 ---------- */
  const reg = await page.evaluate(() => {
    const d = window.modelDesk.layout();
    const gs = Array.prototype.map.call(document.querySelectorAll('.md-wb-gutter'), (g) => ({
      id: g.dataset.mdGutter,
      y: g.classList.contains('md-wb-gutter-y'),
      hidden: !!g.hidden
    }));
    /* 标题栏折叠按钮必须真的落在标题栏里（宽度加按钮后最容易挤出去） */
    const btns = Array.prototype.map.call(document.querySelectorAll('.md-wb-phbtn'), (b) => {
      const br = b.getBoundingClientRect();
      const hr = b.parentElement.getBoundingClientRect();
      return { id: b.dataset.mdPanel, w: br.width, inside: br.width > 0 && br.right <= hr.right + 0.5 && br.left >= hr.left - 0.5 };
    });
    return {
      hasWb: !!window.modelDesk.workbench(),
      panels: d && d.panels,
      commands: d && d.commands,
      gutters: gs,
      btns: btns,
      outlineBasis: document.querySelector('.md-outline').style.flexBasis,
      rightBasis: document.querySelector('.md-right').style.flexBasis
    };
  });
  check(reg.hasWb && reg.panels && reg.panels.outline && reg.panels.right && reg.panels.dock && reg.panels.shelf,
    '①a 面板注册表：大纲 / 右侧 / 内容浏览器 / 工具架 均已登记');
  check(reg.panels.outline.resizable && reg.panels.right.resizable && reg.panels.dock.resizable && !reg.panels.shelf.resizable,
    '①b 可调性正确（shelf 不参与拖拽）');
  check(reg.gutters.length === 3 &&
    reg.gutters.some((g) => g.id === 'outline' && !g.y) &&
    reg.gutters.some((g) => g.id === 'right' && !g.y) &&
    reg.gutters.some((g) => g.id === 'dock' && g.y),
    '①c 三条分割条：大纲 / 右侧为竖向，内容浏览器为横向');
  check(reg.commands >= 30, '①d 命令表非空（' + reg.commands + ' 条，含菜单项）');
  check(reg.btns.length === 2 && reg.btns.every((b) => b.w > 0 && b.inside),
    '①e 标题栏折叠按钮未溢出（' + reg.btns.map((b) => b.id + ':' + Math.round(b.w)).join(' / ') + '）');
  check(/^\d+px$/.test(reg.outlineBasis) && /^\d+px$/.test(reg.rightBasis),
    '①f 启动即应用面板尺寸（' + reg.outlineBasis + ' / ' + reg.rightBasis + '）');

  /* ---------- ① 专业外壳：顶栏命令搜索 / 工作区 / 视口角落读数 ---------- */
  const chrome = await page.evaluate(() => ({
    cmdBtn: !!document.querySelector('.md-cmdsearch'),
    wsBtn: !!document.querySelector('.md-wsbtn'),
    wsName: (document.getElementById('mdWorkspaceName') || {}).textContent || '',
    hudStats: (document.getElementById('mdHudStats') || {}).textContent || '',
    hud: (document.getElementById('mdHud') || {}).textContent || ''
  }));
  check(chrome.cmdBtn && chrome.wsBtn && chrome.wsName === '建模',
    '①g 顶栏常驻命令搜索 + 工作区切换（' + chrome.wsName + '）');
  check(/点/.test(chrome.hudStats) && /面/.test(chrome.hudStats) && /选择/.test(chrome.hud),
    '①h 视口分角读数：左下选择 / 右下网格统计');

  /* 顶栏加了命令搜索与工作区按钮后，窄窗口必须仍留在外壳内 */
  await page.setViewportSize({ width: 1180, height: 800 });
  await page.waitForTimeout(300);
  const narrow = await page.evaluate(() => {
    const app = document.querySelector('.md-app').getBoundingClientRect();
    const mr = document.querySelector('.md-menu-right').getBoundingClientRect();
    const kbd = document.querySelector('.md-cmdsearch kbd');
    return {
      inside: mr.width > 0 && mr.right <= app.right + 0.5 && mr.left >= app.left - 0.5,
      kbd: kbd ? getComputedStyle(kbd).display : 'none'
    };
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
  check(narrow.inside && narrow.kbd === 'none',
    '①i 窄窗口顶栏不溢出、快捷键提示自动收起');

  /* ---------- ② 分割条拖动 / 复位 ---------- */
  const before = await page.evaluate(() => window.modelDesk.layout().panels.outline.size);
  const g = page.locator('.md-wb-gutter[data-md-gutter="outline"]');
  const box = await g.boundingBox();
  if (box) {
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 42, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
  }
  const dragged = await page.evaluate(() => ({
    size: window.modelDesk.layout().panels.outline.size,
    basis: document.querySelector('.md-outline').style.flexBasis
  }));
  check(dragged.size >= before + 24 && dragged.basis === dragged.size + 'px',
    '②a 拖动分割条改变大纲宽度（' + before + ' → ' + dragged.size + '，basis=' + dragged.basis + '）');

  await g.dblclick();
  const reset = await page.evaluate(() => window.modelDesk.layout().panels.outline.size);
  check(reset === 210, '②b 双击分割条复位默认宽度（' + reset + '）');

  /* ---------- ③ 命令注册表执行 ---------- */
  const cmd = await page.evaluate(() => {
    const wb = window.modelDesk.workbench();
    const o = document.querySelector('.md-outline');
    const was = !o.hidden;
    const r1 = wb.runCommand('panel:outline');
    const off = !!o.hidden;
    const r2 = wb.runCommand('panel:outline');
    const on = !o.hidden;
    return { was, off, on, r1: r1.ok, r2: r2.ok, unknown: wb.runCommand('no:such').ok };
  });
  check(cmd.was && cmd.off && cmd.on && cmd.r1 && cmd.r2 && cmd.unknown === false,
    '③ 命令注册表：panel:outline 可反复切换，未知命令安全失败');

  /* ---------- ④ 命令面板 ---------- */
  await page.evaluate(() => window.modelDesk.openCommandPalette('uv'));
  const pal = await page.evaluate(() => {
    const el = document.getElementById('mdPalette');
    const rows = Array.prototype.map.call(document.querySelectorAll('#mdPalList .md-pal-row'), (r) => r.textContent);
    const box = document.querySelector('.md-pal-box').getBoundingClientRect();
    const app = document.querySelector('.md-app').getBoundingClientRect();
    return {
      open: !!el && !el.hidden,
      focused: document.activeElement === document.getElementById('mdPalInput'),
      rows: rows.length,
      first: rows[0] || '',
      input: document.getElementById('mdPalInput') ? document.getElementById('mdPalInput').value : '',
      inside: box.width >= 320 && box.left >= app.left - 0.5 && box.right <= app.right + 0.5 && box.top >= app.top - 0.5
    };
  });
  check(pal.open && pal.focused && pal.input === 'uv' && pal.inside,
    '④a API 打开命令面板、聚焦搜索框、面板在窗口内（预填 uv）');
  check(pal.rows > 0 && pal.rows <= 8 && /UV/.test(pal.first), '④b 搜索过滤生效（' + pal.rows + ' 条，首条 ' + pal.first.slice(0, 24) + '）');
  await page.keyboard.press('Escape');
  const closed = await page.evaluate(() => document.getElementById('mdPalette').hidden);
  check(closed === true, '④c Esc 关闭命令面板');

  await page.evaluate(() => { document.activeElement && document.activeElement.blur && document.activeElement.blur(); });
  await page.keyboard.press('Control+Shift+P');
  const viaKey = await page.evaluate(() => {
    const el = document.getElementById('mdPalette');
    return { open: !!el && !el.hidden, rows: document.querySelectorAll('#mdPalList .md-pal-row').length };
  });
  check(viaKey.open && viaKey.rows > 5, '④d Ctrl+Shift+P 打开命令面板（' + viaKey.rows + ' 条命令）');
  await page.keyboard.press('Escape');

  /* 顶栏常驻的搜索按钮也要能打开同一块面板（专业编辑器的主入口） */
  await page.click('.md-cmdsearch');
  const viaBtn = await page.evaluate(() => {
    const el = document.getElementById('mdPalette');
    return { open: !!el && !el.hidden, rows: document.querySelectorAll('#mdPalList .md-pal-row').length };
  });
  check(viaBtn.open && viaBtn.rows > 5, '④e 点击顶栏「命令」打开命令面板（' + viaBtn.rows + ' 条）');
  await page.keyboard.press('Escape');

  /* ---------- ⑦ 工作区预设 ---------- */
  const ws = await page.evaluate(() => {
    const API = window.modelDesk;
    const snap = () => {
      const p = API.workbench().describe().panels;
      return {
        label: API.getWorkspace(),
        name: (document.getElementById('mdWorkspaceName') || {}).textContent || '',
        outline: p.outline.visible,
        right: p.right.visible,
        shelf: p.shelf.visible,
        dock: p.dock.visible,
        outlineHidden: document.querySelector('.md-outline').hidden,
        shelfHidden: document.querySelector('.md-shelf').hidden
      };
    };
    API.workspace('wide');
    const wide = snap();
    API.workspace('model');
    const model = snap();
    return { wide: wide, model: model };
  });
  check(ws.wide.label === '宽视口' && ws.wide.name === '宽视口' &&
    !ws.wide.outline && !ws.wide.right && ws.wide.shelf && !ws.wide.dock && ws.wide.outlineHidden && !ws.wide.shelfHidden,
    '⑦a 切到「宽视口」：两侧收起、工具架保留、内容浏览器收起');
  check(ws.model.label === '建模' && ws.model.name === '建模' &&
    ws.model.outline && ws.model.right && ws.model.shelf && !ws.model.dock && !ws.model.outlineHidden,
    '⑦b 切回「建模」：两侧与工具架恢复、内容浏览器仍收起');

  /* ---------- ⑤ 布局读取（?nostore=1 只禁写不禁读） ---------- */
  await page.evaluate(() => {
    try {
      localStorage.setItem('openagi_modeldesk_layout_v1', JSON.stringify({
        v: 1,
        panels: {
          /* 大纲设为隐藏：同时验证「隐藏面板恢复」和「注册过程中不冲掉右侧尺寸」 */
          outline: { size: 333, visible: false },
          right: { size: 260, visible: true },
          dock: { size: 222, visible: false },
          shelf: { size: 0, visible: true }
        },
        recent: []
      }));
    } catch (e) {}
  });
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(600);
  await page.evaluate(() => window.openDeskApp('modeldesk'));
  await boot();
  const restored = await page.evaluate(() => ({
    size: window.modelDesk.layout().panels.outline.size,
    basis: document.querySelector('.md-outline').style.flexBasis,
    right: window.modelDesk.layout().panels.right.size,
    outlineHidden: !!document.querySelector('.md-outline').hidden,
    ws: window.modelDesk.getWorkspace(),
    wsName: (document.getElementById('mdWorkspaceName') || {}).textContent || ''
  }));
  check(restored.size === 333 && restored.basis === '333px' && restored.right === 260 && restored.outlineHidden,
    '⑤ 重新加载后恢复布局与显隐（大纲 ' + restored.size + 'px 隐藏 / 右侧 ' + restored.right + 'px）');
  check(restored.ws === '自定义' && restored.wsName === '自定义',
    '⑤b 非预设布局启动时工作区标识为「自定义」（' + restored.wsName + '）');

  check(errors.length === 0, '⑥ 页面零报错', errors.length ? errors[0].slice(0, 180) : '干净');

  await browser.close();
  RUN.finish(fails ? ['fail'] : []);
  process.exit(fails ? 1 : 0);
})().catch((e) => {
  console.error('PROBE FAIL', e);
  process.exit(1);
});
