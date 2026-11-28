/* 发束绑定 App —— 导入头发网格，生成共享骨链 + 逐顶点蒙皮权重，导出带骨骼 GLB / 权重 JSON。
 *
 * 所有逻辑包在 IIFE 内；对外的调试入口只挂在窗口 body 上（body.__hrDebug），不污染 window。
 */
(function () {
  'use strict';

  var BODY_HTML = [
    '<div class="hr-app">',
    '  <aside class="hr-side">',
    '    <div class="hr-head">',
    '      <div class="hr-title">发束绑定</div>',
    '      <div class="hr-sub">头发网格 → 骨链 → 蒙皮权重 → 带骨骼 GLB</div>',
    '    </div>',
    '    <div class="hr-drop" id="hrDrop">',
    '      <input type="file" id="hrFile" accept=".glb,.gltf,model/gltf-binary,model/gltf+json" hidden>',
    '      <div class="hr-drop-icon">',
    '        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4"/><path d="m7.5 8.5 4.5-4.5 4.5 4.5"/><path d="M4.5 15v3.5c0 .8.7 1.5 1.5 1.5h12c.8 0 1.5-.7 1.5-1.5V15"/></svg>',
    '      </div>',
    '      <div class="hr-drop-t">拖入头发 GLB</div>',
    '      <div class="hr-drop-s">或 <button type="button" class="hr-link" id="hrPick">选择文件</button> · <button type="button" class="hr-link" id="hrLib">从资产库导入</button></div>',
    '    </div>',
    '    <div class="hr-sec hr-flow">',
    '      <div class="hr-sec-h hr-flow-h"><span>流程 · 分步执行</span><button type="button" class="hr-btn hr-sm" id="hrUndo" disabled>返回上一步</button></div>',
    '      <div class="hr-stepcard" id="hrCard1">',
    '        <div class="hr-step" id="hrStep1"><em>1</em><span>头发就位</span><b id="hrS1t">待确认</b><button type="button" class="hr-btn hr-sm" id="hrDoPlace" disabled>确认位置</button></div>',
    '        <div class="hr-params">',
    '          <div class="hr-ph">位置与头模</div>',
    '          <label class="hr-row"><span>上下</span><input type="range" id="hrPosY" min="-100" max="100" step="1" value="0" disabled><b id="hrPosYv">0 mm</b></label>',
    '          <label class="hr-row"><span>左右</span><input type="range" id="hrPosX" min="-100" max="100" step="1" value="0" disabled><b id="hrPosXv">0 mm</b></label>',
    '          <label class="hr-row"><span>前后</span><input type="range" id="hrPosZ" min="-100" max="100" step="1" value="0" disabled><b id="hrPosZv">0 mm</b></label>',
    '          <label class="hr-row"><span>缩放</span><input type="range" id="hrPosScale" min="30" max="200" step="1" value="100" disabled><b id="hrPosScaleV">100%</b></label>',
    '          <label class="hr-check"><input type="checkbox" id="hrHead" checked> 流明头模 · 发根约束</label>',
    '          <label class="hr-check"><input type="checkbox" id="hrScalp" checked> 显示头壳 / 头皮范围</label>',
    '          <div class="hr-note" id="hrPosTag">摆好后点「确认位置」，把位移 / 旋转 / 缩放烘进几何</div>',
    '          <div class="hr-note" id="hrHeadTag">头发套上头模，链根吸附头皮；发梢不会落在头壳内</div>',
    '        </div>',
    '      </div>',
    '      <div class="hr-stepcard" id="hrCard2">',
    '        <div class="hr-step" id="hrStep2"><em>2</em><span>头发点云</span><b id="hrS2t">待点云</b><button type="button" class="hr-btn hr-sm" id="hrDoCloud" disabled>点云化</button></div>',
    '        <div class="hr-params">',
    '          <div class="hr-ph">采样</div>',
    '          <label class="hr-row"><span>点云密度</span><input type="range" id="hrCloudMax" min="1000" max="12000" step="500" value="6000"><b id="hrCloudMaxV">6000 点</b></label>',
    '          <label class="hr-check"><input type="checkbox" id="hrShowCloud" checked> 显示发束点云</label>',
    '          <div class="hr-note">按三角形面积均匀撒点；密度越高，发梢与骨链拟合越细，也越慢。</div>',
    '        </div>',
    '      </div>',
    '      <div class="hr-stepcard" id="hrCard3">',
    '        <div class="hr-step" id="hrStep3"><em>3</em><span>发梢识别</span><b id="hrS3t">待识别</b><button type="button" class="hr-btn hr-sm" id="hrDoTips" disabled>识别发梢</button></div>',
    '        <div class="hr-params">',
    '          <div class="hr-ph">锥形多阶段过滤</div>',
    '          <label class="hr-row"><span>去重半径</span><input type="range" id="hrTipR" min="0" max="20" step="1" value="0"><b id="hrTipRV">自动</b></label>',
    '          <label class="hr-check"><input type="checkbox" id="hrShowTips" checked> 显示发梢</label>',
    '          <div class="hr-note">碎片 → 短茎 → 无回溯 → 非极值 → 接缝 → 双尺度锥形；头模开着时再剔除落在头壳内的梢。</div>',
    '        </div>',
    '      </div>',
    '      <div class="hr-stepcard" id="hrCard4">',
    '        <div class="hr-step" id="hrStep4"><em>4</em><span>生成骨链</span><b id="hrS4t">待生成</b><button type="button" class="hr-btn hr-sm" id="hrDoChains" disabled>生成骨链</button></div>',
    '        <div class="hr-params">',
    '          <div class="hr-ph">链来源与密度</div>',
    '          <label class="hr-check"><input type="checkbox" id="hrDiff" checked> 扩散链（HairDeck）</label>',
    '          <label class="hr-row"><span>几何链</span><select id="hrGeoChain" class="hr-sel"><option value="geodesic">测地反推（发梢）</option><option value="mean">卡片簇均值</option></select><b></b></label>',
    '          <label class="hr-check"><input type="checkbox" id="hrAutoK" checked> 自动链数（发束 ÷ 5）</label>',
    '          <label class="hr-row"><span>链数</span><input type="range" id="hrK" min="4" max="48" step="1" value="24" disabled><b id="hrKv">自动</b></label>',
    '          <label class="hr-row"><span>关节间距</span><input type="range" id="hrSpacing" min="15" max="50" step="1" value="30"><b id="hrSpacingV">30 mm</b></label>',
    '        </div>',
    '      </div>',
    '      <div class="hr-stepcard" id="hrCard5">',
    '        <div class="hr-step" id="hrStep5"><em>5</em><span>骨链清理</span><b id="hrS5t">待清理</b><button type="button" class="hr-btn hr-sm" id="hrDoPrune" disabled>清理骨链</button></div>',
    '        <div class="hr-params">',
    '          <div class="hr-ph">发梢有效约束段</div>',
    '          <label class="hr-row"><span>最少有效段</span><input type="range" id="hrMinSegs" min="1" max="6" step="1" value="2"><b id="hrMinSegsV">2 段</b></label>',
    '          <div class="hr-note">从发梢沿网格测地推进：发丝段的前沿是窄环，进入发帽 / 头壳后摊成片状。扩宽前的段数 = 有效约束段，低于阈值的链默认剔除。</div>',
    '        </div>',
    '      </div>',
    '      <div class="hr-stepcard" id="hrCard6">',
    '        <div class="hr-step" id="hrStep6"><em>6</em><span>生成骨骼</span><b id="hrS6t">待生成</b><button type="button" class="hr-btn hr-sm" id="hrDoMesh" disabled>生成骨骼</button></div>',
    '        <div class="hr-params">',
    '          <div class="hr-ph">蒙皮阈值（以脸宽 W 为基准）</div>',
    '          <label class="hr-row"><span>脸宽</span><input type="range" id="hrW" min="10" max="20" step="0.5" value="14"><b id="hrWv">14 cm</b></label>',
    '          <label class="hr-row"><span>绑定阈值</span><input type="range" id="hrAssign" min="0.2" max="0.8" step="0.05" value="0.4"><b id="hrAssignV">0.40 W</b></label>',
    '          <label class="hr-row"><span>根部过渡</span><input type="range" id="hrRamp" min="0.02" max="0.3" step="0.01" value="0.05"><b id="hrRampV">0.05 W</b></label>',
    '          <div class="hr-note">每个发片只用自己那条链，距离按卡片内的表面测地计算。</div>',
    '        </div>',
    '      </div>',
    '      <div class="hr-stepcard" id="hrCard7">',
    '        <div class="hr-step" id="hrStep7"><em>7</em><span>权重拓扑清理</span><b id="hrS7t">待清理</b><button type="button" class="hr-btn hr-sm" id="hrDoClean" disabled>清理权重</button></div>',
    '        <div class="hr-params">',
    '          <div class="hr-ph">按网格边归并权重区</div>',
    '          <label class="hr-row"><span>权重阈值</span><input type="range" id="hrCleanEps" min="0.005" max="0.1" step="0.005" value="0.02"><b id="hrCleanEpsV">2.0%</b></label>',
    '          <div class="hr-note">同一根骨的权重必须落在连续的一片网格上；散成多片时只保留离骨线段平均距离最近的一片，其余清零后重新归一化，避免权重跨拓扑。</div>',
    '        </div>',
    '      </div>',
    '      <div class="hr-stepcard" id="hrCard8">',
    '        <div class="hr-step" id="hrStep8"><em>8</em><span>权重混合</span><b id="hrS8t">待混合</b><button type="button" class="hr-btn hr-sm" id="hrDoBlend" disabled>权重混合</button></div>',
    '        <div class="hr-params">',
    '          <div class="hr-ph">表面测地扩散</div>',
    '          <label class="hr-row"><span>混合轮数</span><input type="range" id="hrBlendIter" min="2" max="20" step="1" value="8"><b id="hrBlendIterV">8 轮</b></label>',
    '          <label class="hr-row"><span>混合强度</span><input type="range" id="hrBlendStr" min="0.1" max="0.9" step="0.05" value="0.55"><b id="hrBlendStrV">0.55</b></label>',
    '          <label class="hr-row"><span>影响上限</span><input type="range" id="hrMaxInf" min="2" max="4" step="1" value="4"><b id="hrMaxInfV">4</b></label>',
    '          <div class="hr-note">沿网格边做拉普拉斯测地扩散，保证整张网格都写进已知骨骼并归一化。</div>',
    '        </div>',
    '      </div>',
    '      <div class="hr-note">按 1→8 手动执行；上游参数变了，后面的步骤会重新变成待执行。</div>',
    '    </div>',
    '    <div class="hr-actions">',
    '      <button type="button" class="hr-btn hr-primary" id="hrRun" disabled>一键全流程</button>',
    '      <button type="button" class="hr-btn" id="hrClear" disabled>清空</button>',
    '    </div>',
    '    <div class="hr-sec hr-statsec" id="hrStatSec" hidden>',
    '      <div class="hr-sec-h">结果</div>',
    '      <div class="hr-stats" id="hrStats"></div>',
    '    </div>',
    '    <div class="hr-sec">',
    '      <div class="hr-sec-h">导出</div>',
    '      <div class="hr-actions">',
    '        <button type="button" class="hr-btn" id="hrGlb" disabled>带骨骼 GLB</button>',
    '        <button type="button" class="hr-btn" id="hrJson" disabled>权重 JSON</button>',
    '      </div>',
    '    </div>',
    '  </aside>',
    '  <main class="hr-view">',
    '    <div class="hr-canvas" id="hrCanvas"></div>',
    '    <div class="hr-tools">',
    '      <label class="hr-check"><input type="checkbox" id="hrBones" checked> 骨骼</label>',
    '      <label class="hr-check"><input type="checkbox" id="hrHeat"> 权重热图</label>',
    '      <span class="hr-gizmo">',
    '        <button type="button" class="hr-btn hr-sm on" id="hrGizmoMove" data-mode="translate">移动</button>',
    '        <button type="button" class="hr-btn hr-sm" id="hrGizmoRotate" data-mode="rotate">旋转</button>',
    '        <button type="button" class="hr-btn hr-sm" id="hrGizmoScale" data-mode="scale">缩放</button>',
    '      </span>',
    '      <button type="button" class="hr-btn hr-sm" id="hrPose">演示姿态</button>',
    '      <span class="hr-file" id="hrFileTag"></span>',
    '    </div>',
    '    <div class="hr-empty" id="hrEmpty">',
    '      <div class="hr-empty-t">还没有头发网格</div>',
    '      <div class="hr-empty-s">支持 .glb / .gltf，导入后自动生成骨链与权重</div>',
    '    </div>',
    '    <div class="hr-bonepanel" id="hrBonePanel" hidden>',
    '      <div class="hr-bonehead">',
    '        <b>骨骼层级</b>',
    '        <span id="hrBoneSummary"></span>',
    '        <button type="button" class="hr-bonex" id="hrBoneClear" title="取消选中" hidden>×</button>',
    '      </div>',
    '      <div class="hr-bonelist" id="hrBoneList"></div>',
    '      <div class="hr-bonetip" id="hrBoneTip">点选骨骼查看对应权重</div>',
    '    </div>',
    '    <div class="hr-status" id="hrStatus" data-kind="idle">等待导入</div>',
    '  </main>',
    '  <div class="hr-modal" id="hrLibModal" hidden>',
    '    <div class="hr-modal-card">',
    '      <div class="hr-modal-head">',
    '        <b>模型库</b>',
    '        <span class="hr-lib-count" id="hrLibCount"></span>',
    '        <button type="button" class="hr-modal-x" id="hrLibClose" aria-label="关闭">×</button>',
    '      </div>',
    '      <div class="hr-lib-list" id="hrLibList"></div>',
    '      <div class="hr-modal-foot">只列出 .glb / .gltf；读取后自动生成骨链与权重。</div>',
    '    </div>',
    '  </div>',
    '</div>'
  ].join('');

  function $(sel, root) { return (root || document).querySelector(sel); }

  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function fmtSize(n) {
    n = Number(n) || 0;
    if (!n) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function fmtDate(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    return (d.getMonth() + 1) + '-' + (d.getDate() < 10 ? '0' : '') + d.getDate();
  }

  /* 资产库读回来的是 dataURL（electron/asset-store.js 的 read），
     这里转回 ArrayBuffer 交给 GLTFLoader.parse；不走 fetch，file:// 下也稳。 */
  function dataUrlToBuffer(url) {
    var s = String(url || '');
    var i = s.indexOf(',');
    if (i < 0) throw new Error('资产内容为空');
    var head = s.slice(0, i), body = s.slice(i + 1);
    if (!/;base64/i.test(head)) {
      var txt = decodeURIComponent(body);
      var raw = new Uint8Array(txt.length);
      for (var k = 0; k < txt.length; k++) raw[k] = txt.charCodeAt(k) & 0xff;
      return raw.buffer;
    }
    var bin = atob(body);
    var u8 = new Uint8Array(bin.length);
    for (var j = 0; j < bin.length; j++) u8[j] = bin.charCodeAt(j);
    return u8.buffer;
  }

  function downloadBlob(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name || 'download.bin';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  function mount(body, win) {
    if (!body) return;
    if (body.dataset.ready === '1') {
      if (S.resize) S.resize();
      return;
    }
    body.dataset.ready = '1';
    body.innerHTML = BODY_HTML;

    var E = {
      body: body,
      win: win,
      drop: $('#hrDrop', body),
      file: $('#hrFile', body),
      pick: $('#hrPick', body),
      lib: $('#hrLib', body),
      libModal: $('#hrLibModal', body),
      libList: $('#hrLibList', body),
      libCount: $('#hrLibCount', body),
      libClose: $('#hrLibClose', body),
      diff: $('#hrDiff', body),
      head: $('#hrHead', body),
      headTag: $('#hrHeadTag', body),
      scalp: $('#hrScalp', body),
      gizmoMove: $('#hrGizmoMove', body),
      gizmoRotate: $('#hrGizmoRotate', body),
      gizmoScale: $('#hrGizmoScale', body),
      posX: $('#hrPosX', body),
      posY: $('#hrPosY', body),
      posZ: $('#hrPosZ', body),
      posScale: $('#hrPosScale', body),
      posXv: $('#hrPosXv', body),
      posYv: $('#hrPosYv', body),
      posZv: $('#hrPosZv', body),
      posScaleV: $('#hrPosScaleV', body),
      autoK: $('#hrAutoK', body),
      geoChain: $('#hrGeoChain', body),
      cloudMax: $('#hrCloudMax', body),
      cloudMaxV: $('#hrCloudMaxV', body),
      tipR: $('#hrTipR', body),
      tipRV: $('#hrTipRV', body),
      blendIter: $('#hrBlendIter', body),
      blendIterV: $('#hrBlendIterV', body),
      blendStr: $('#hrBlendStr', body),
      blendStrV: $('#hrBlendStrV', body),
      maxInf: $('#hrMaxInf', body),
      maxInfV: $('#hrMaxInfV', body),
      k: $('#hrK', body),
      kv: $('#hrKv', body),
      spacing: $('#hrSpacing', body),
      spacingV: $('#hrSpacingV', body),
      faceW: $('#hrW', body),
      faceWV: $('#hrWv', body),
      assign: $('#hrAssign', body),
      assignV: $('#hrAssignV', body),
      ramp: $('#hrRamp', body),
      rampV: $('#hrRampV', body),
      run: $('#hrRun', body),
      undo: $('#hrUndo', body),
      clear: $('#hrClear', body),
      doPlace: $('#hrDoPlace', body),
      doCloud: $('#hrDoCloud', body),
      showCloud: $('#hrShowCloud', body),
      doTips: $('#hrDoTips', body),
      showTips: $('#hrShowTips', body),
      doChains: $('#hrDoChains', body),
      doPrune: $('#hrDoPrune', body),
      minSegs: $('#hrMinSegs', body),
      minSegsV: $('#hrMinSegsV', body),
      doMesh: $('#hrDoMesh', body),
      doClean: $('#hrDoClean', body),
      cleanEps: $('#hrCleanEps', body),
      cleanEpsV: $('#hrCleanEpsV', body),
      doBlend: $('#hrDoBlend', body),
      s1t: $('#hrS1t', body),
      s2t: $('#hrS2t', body),
      s3t: $('#hrS3t', body),
      s4t: $('#hrS4t', body),
      s5t: $('#hrS5t', body),
      s6t: $('#hrS6t', body),
      s7t: $('#hrS7t', body),
      s8t: $('#hrS8t', body),
      step1: $('#hrStep1', body),
      step2: $('#hrStep2', body),
      step3: $('#hrStep3', body),
      step4: $('#hrStep4', body),
      step5: $('#hrStep5', body),
      step6: $('#hrStep6', body),
      step7: $('#hrStep7', body),
      step8: $('#hrStep8', body),
      card1: $('#hrCard1', body),
      card2: $('#hrCard2', body),
      card3: $('#hrCard3', body),
      card4: $('#hrCard4', body),
      card5: $('#hrCard5', body),
      card6: $('#hrCard6', body),
      card7: $('#hrCard7', body),
      card8: $('#hrCard8', body),
      glb: $('#hrGlb', body),
      json: $('#hrJson', body),
      statSec: $('#hrStatSec', body),
      stats: $('#hrStats', body),
      canvas: $('#hrCanvas', body),
      bones: $('#hrBones', body),
      heat: $('#hrHeat', body),
      pose: $('#hrPose', body),
      empty: $('#hrEmpty', body),
      status: $('#hrStatus', body),
      fileTag: $('#hrFileTag', body),
      bonePanel: $('#hrBonePanel', body),
      boneList: $('#hrBoneList', body),
      boneSummary: $('#hrBoneSummary', body),
      boneClear: $('#hrBoneClear', body),
      boneTip: $('#hrBoneTip', body)
    };

    var S = {
      sources: [],
      fileName: '',
      libRows: [],
      rig: null,
      renderer: null,
      scene: null,
      camera: null,
      controls: null,
      helper: null,
      bbox: null,
      spring: null,
      head: null,
      headLoading: null,
      headError: '',
      headFit: null,
      scalp: null,
      cloud: null,
      cloudVis: null,
      tips: null,
      tipStats: null,
      tipsVis: null,
      tipsHeadCut: 0,
      chainVis: null,
      rescueVis: null,
      coverage: null,
      chainAir: null,
      chainFix: null,
      chainOut: null,
      outVis: null,
      tipCov: null,
      geoChain: '',
      hairGroup: null,
      hairContent: null,
      previewRoot: null,
      hairCenter: null,
      scalpVis: null,
      shellVis: null,
      gizmo: null,
      gizmoMode: 'translate',
      faceWUser: false,
      diffError: '',
      engineInfo: null,
      flow: { place: false, cloud: false, tips: false, chains: false, prune: false, mesh: false, clean: false, wb: false },
      blend: null,
      preBlend: null,
      clean: null,
      preClean: null,
      chains: null,
      chainsRaw: null,
      prune: null,
      chainSource: '',
      poseOn: false,
      poseT: 0,
      action: 0,
      actionT: 0,
      lastTime: 0,
      busy: false,
      selBoneJoint: -1,
      selBoneName: '',
      boneHeat: null,
      resize: null,
      E: E
    };

    function setStatus(text, kind) {
      E.status.textContent = text;
      E.status.dataset.kind = kind || 'idle';
    }

    /* ---------------- 3D 视图 ---------------- */
    var THREE = window.THREE;
    if (!THREE) { setStatus('缺少 three.js，无法启动视图', 'err'); return; }

    S.scene = new THREE.Scene();
    S.camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
    S.camera.position.set(0, 0.95, 0.6);
    S.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    S.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    S.renderer.setClearColor(0x000000, 0);
    E.canvas.appendChild(S.renderer.domElement);

    S.scene.add(new THREE.HemisphereLight(0xffffff, 0xd8dee8, 1.05));
    var key = new THREE.DirectionalLight(0xffffff, 1.1);
    key.position.set(1.6, 2.4, 2.2);
    S.scene.add(key);
    var fill = new THREE.DirectionalLight(0xffffff, 0.35);
    fill.position.set(-2, 0.6, -2.2);
    S.scene.add(fill);

    /* 头发整体挂在这个组下：移动 / 旋转 / 缩放只改组的变换，绑定结果内部坐标不变；
       点「生成绑定」时再烘进几何，让链根约束按新位置重新吸附头皮。
       hairContent 偏移 −C：让组的原点落在头发包围盒中心，缩放 / 旋转都绕它转。 */
    S.hairGroup = new THREE.Group();
    S.hairGroup.name = 'HairPlacement';
    S.scene.add(S.hairGroup);
    S.hairContent = new THREE.Group();
    S.hairContent.name = 'HairContent';
    S.hairGroup.add(S.hairContent);
    /* 还没生成蒙皮网格时，直接显示源网格，保证第 1、2 步能看着摆位置 */
    S.previewRoot = new THREE.Group();
    S.previewRoot.name = 'HairPreview';
    S.hairContent.add(S.previewRoot);

    if (THREE.OrbitControls) {
      S.controls = new THREE.OrbitControls(S.camera, S.renderer.domElement);
      S.controls.enableDamping = true;
      S.controls.dampingFactor = 0.08;
      S.controls.rotateSpeed = 0.8;
      S.controls.target.set(0, 0.92, 0);
    }

    /* 移动 / 旋转 / 缩放坐标轴：复用 js/model-transform-gizmo.js（与建模 App 同一套） */
    if (window.ModelTransformGizmo) {
      S.gizmo = new window.ModelTransformGizmo({
        scene: S.scene,
        camera: S.camera,
        canvas: S.renderer.domElement,
        controls: S.controls,
        onStart: function () { if (S.controls) S.controls.enabled = false; },
        onChange: function () { syncFromGizmo(); },
        onEnd: function () {
          syncFromGizmo();
          if (S.controls) S.controls.enabled = true;
        }
      });
      S.gizmo.setTarget(null);
    }
    setGizmoMode('translate');

    S.resize = function () {
      var w = E.canvas.clientWidth || 640;
      var h = E.canvas.clientHeight || 420;
      S.renderer.setSize(w, h, false);
      S.camera.aspect = w / Math.max(1, h);
      S.camera.updateProjectionMatrix();
    };
    S.resize();
    if (window.ResizeObserver) new ResizeObserver(function () { S.resize(); }).observe(E.canvas);
    else window.addEventListener('resize', S.resize);

    /* 头部动作：turn / nod / jump / sway，时长与 HairDeck 的 MOTIONS 对齐。 */
    var ACTIONS = ['turn', 'nod', 'jump', 'sway'];
    var ACTION_LEN = { turn: 1.3, nod: 1.0, jump: 0.9, sway: 1.5 };
    var AXIS_Y = new THREE.Vector3(0, 1, 0);
    var AXIS_X = new THREE.Vector3(1, 0, 0);

    function headMotion(name, t, q, T) {
      var ang, x;
      if (name === 'turn') {
        x = clamp(t / 0.35, 0, 1);
        q.setFromAxisAngle(AXIS_Y, 50 * Math.PI / 180 * x * x * (3 - 2 * x));
      } else if (name === 'nod') {
        ang = t < 0.5 ? 25 * Math.PI / 180 * Math.sin(Math.PI * t / 0.5) : 0;
        q.setFromAxisAngle(AXIS_X, ang);
      } else if (name === 'jump') {
        if (t < 0.6) T[1] = 0.15 * 4 * (t / 0.6) * (1 - t / 0.6);
      } else if (name === 'sway') {
        if (t < 4 / 3) T[0] = 0.06 * Math.sin(2 * Math.PI * 1.5 * t);
      }
    }

    function tick(now) {
      requestAnimationFrame(tick);
      var dt = Math.min(0.05, (now - (S.lastTime || now)) / 1000);
      S.lastTime = now;
      if (S.poseOn && S.rig && S.spring) {
        S.poseT += dt;
        S.actionT += dt;
        var name = ACTIONS[S.action];
        if (S.actionT > ACTION_LEN[name]) {
          S.actionT = 0;
          S.action = (S.action + 1) % ACTIONS.length;
          name = ACTIONS[S.action];
        }
        var q = new THREE.Quaternion(), T = [0, 0, 0];
        headMotion(name, S.actionT, q, T);
        S.spring.step(Math.min(dt, 1 / 30), q, T);
      }
      if (S.controls) S.controls.update();
      if (S.gizmo) S.gizmo.update();
      S.renderer.render(S.scene, S.camera);
    }
    requestAnimationFrame(tick);

    /* ---------------- 参数与统计 ---------------- */
    function readOptions() {
      return {
        chainCount: E.autoK.checked ? 0 : parseInt(E.k.value, 10),
        jointSpacing: parseInt(E.spacing.value, 10) / 1000,
        faceWidth: parseFloat(E.faceW.value) / 100,
        assignFactor: parseFloat(E.assign.value),
        rampFactor: parseFloat(E.ramp.value),
        geoChain: E.geoChain ? E.geoChain.value : 'geodesic',
        tipRadius: parseFloat(E.tipR.value) / 1000,
        maxInfluences: 4,
        minSegs: parseInt(E.minSegs.value, 10) || 2,
        weightEps: parseFloat(E.cleanEps.value) || 0.02
      };
    }

    function syncLabels() {
      E.spacingV.textContent = E.spacing.value + ' mm';
      E.faceWV.textContent = E.faceW.value + ' cm';
      E.assignV.textContent = parseFloat(E.assign.value).toFixed(2) + ' W';
      E.rampV.textContent = parseFloat(E.ramp.value).toFixed(2) + ' W';
      E.k.disabled = E.autoK.checked;
      E.kv.textContent = E.autoK.checked ? '自动' : E.k.value;
      E.cloudMaxV.textContent = E.cloudMax.value + ' 点';
      E.tipRV.textContent = parseFloat(E.tipR.value) > 0 ? E.tipR.value + ' mm' : '自动';
      E.blendIterV.textContent = E.blendIter.value + ' 轮';
      E.blendStrV.textContent = parseFloat(E.blendStr.value).toFixed(2);
      E.maxInfV.textContent = E.maxInf.value;
      E.minSegsV.textContent = E.minSegs.value + ' 段';
      E.cleanEpsV.textContent = (parseFloat(E.cleanEps.value) * 100).toFixed(1) + '%';
    }

    function addStat(label, value) {
      var row = document.createElement('div');
      row.className = 'hr-stat';
      var a = document.createElement('span'); a.textContent = label;
      var b = document.createElement('b'); b.textContent = value;
      row.appendChild(a); row.appendChild(b);
      E.stats.appendChild(row);
    }

    function updateStats() {
      var st = S.rig.stats;
      E.stats.textContent = '';
      E.statSec.hidden = false;
      addStat('发束', st.cards + ' / ' + st.components);
      addStat('链来源', st.chainSource === 'diffusion' ? '扩散 · HairDeck' : '几何拟合');
      addStat('头模', st.scalpSnap ? '流明 · 吸附 ' + st.scalpSnap + ' 条链根' : '未启用');
      addStat('骨链', String(st.chains));
      addStat('骨骼', String(st.bones));
      addStat('绑定', st.boundCards + ' / ' + st.cards);
      if (st.smallComponents) addStat('小碎块', st.smallComponents + ' · ' + st.inheritedVerts + ' 顶点已继承');
      addStat('顶点', st.vertices + ' · ' + st.triangles + ' 面');
      addStat('单点影响', '≤ ' + st.maxInfluences);
      addStat('权重和', +st.weightSum[0].toFixed(3) + '–' + +st.weightSum[1].toFixed(3));
      addStat('耗时', st.ms + ' ms');
      if (st.bindDist) {
        addStat('绑定距离', Math.round(st.bindDist.min * 1000) + ' / ' +
          Math.round(st.bindDist.median * 1000) + ' / ' + Math.round(st.bindDist.max * 1000) + ' mm');
      }
    }

    /* ---------------- 热图 / 骨骼显示 ---------------- */
    function applyHeat(on) {
      if (!S.rig) return;
      S.rig.meshes.forEach(function (mesh, mi) {
        var geo = mesh.geometry;
        if (on) {
          var nv = geo.attributes.position.count;
          var j = S.rig.skin[mi].joints, w = S.rig.skin[mi].weights;
          var col = new Float32Array(nv * 3);
          for (var v = 0; v < nv; v++) {
            var cw = 0;
            for (var s = 0; s < 4; s++) if (j[v * 4 + s] !== 0) cw += w[v * 4 + s];
            cw = clamp(cw, 0, 1);
            /* 蓝（随头）→ 橙红（随链） */
            col[v * 3] = 0.28 + cw * 0.66;
            col[v * 3 + 1] = 0.49 - cw * 0.20;
            col[v * 3 + 2] = 0.90 - cw * 0.58;
          }
          geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
          if (!mesh.userData.hrOrigMat) mesh.userData.hrOrigMat = mesh.material;
          mesh.material = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
        } else if (mesh.userData.hrOrigMat) {
          if (mesh.material && mesh.material !== mesh.userData.hrOrigMat) mesh.material.dispose();
          mesh.material = mesh.userData.hrOrigMat;
        }
      });
    }

    function rebuildHelper() {
      if (S.helper) {
        S.scene.remove(S.helper);
        if (S.helper.geometry) S.helper.geometry.dispose();
        if (S.helper.material) S.helper.material.dispose();
        S.helper = null;
      }
      if (!S.rig) return;
      S.helper = new THREE.SkeletonHelper(S.rig.root);
      S.helper.material.linewidth = 1;
      S.helper.visible = E.bones.checked;
      S.scene.add(S.helper);
    }

    /* ---------------- 骨骼层级 / 单骨权重 ----------------
     * 第 6 步生成骨骼后，右侧列出 Head_Hair → 每条链 → 每段骨的层级。
     * 点选某根骨：按该骨在 skin.joints / skin.weights 里的权重给顶点上色（红=权重高），
     * 把「这根骨到底带动了哪些顶点」直接画在网格上。 */
    function boneRows() {
      if (!S.rig || !S.rig.skeleton) return [];
      var bones = S.rig.skeleton.bones;
      var set = new Set(bones);
      var rows = [];
      for (var i = 0; i < bones.length; i++) {
        var b = bones[i], depth = 0, p = b.parent;
        while (p && set.has(p)) { depth++; p = p.parent; }
        rows.push({ joint: i, name: b.name || ('bone' + i), depth: depth });
      }
      return rows;
    }

    function boneLabel(name) {
      var m = /^HairChain(\d+)_(\d+)$/.exec(String(name || ''));
      if (m) return '链 ' + m[1] + ' · 段 ' + m[2];
      if (name === 'Head_Hair') return 'Head_Hair（头骨）';
      return String(name || '');
    }

    function updateBoneTip() {
      if (!E.boneTip) return;
      if (S.selBoneJoint < 0) { E.boneTip.textContent = '点选骨骼查看对应权重'; return; }
      var h = S.boneHeat;
      if (h && h.joint === S.selBoneJoint) {
        E.boneTip.textContent = boneLabel(S.selBoneName) + ' · 影响 ' + h.affected + ' 顶点 · 平均权重 ' +
          h.avg.toFixed(2) + ' / 最大 ' + h.max.toFixed(2);
      } else {
        E.boneTip.textContent = boneLabel(S.selBoneName);
      }
    }

    /* 选中骨：给每根骨的顶点权重上色；返回统计给状态栏 / 探针 */
    function applyBoneHeat(joint) {
      if (!S.rig) return null;
      var affected = 0, sum = 0, max = 0, total = 0;
      S.rig.meshes.forEach(function (mesh, mi) {
        var geo = mesh.geometry;
        var nv = geo.attributes.position.count;
        var j = S.rig.skin[mi].joints, w = S.rig.skin[mi].weights;
        var col = new Float32Array(nv * 3);
        for (var v = 0; v < nv; v++) {
          var bw = 0;
          for (var s = 0; s < 4; s++) if (j[v * 4 + s] === joint) bw += w[v * 4 + s];
          bw = clamp(bw, 0, 1);
          total++;
          if (bw > 1e-4) { affected++; sum += bw; if (bw > max) max = bw; }
          var t = Math.sqrt(bw);
          col[v * 3] = 0.16 + t * 0.84;
          col[v * 3 + 1] = 0.19 + t * 0.34;
          col[v * 3 + 2] = 0.24 - t * 0.10;
        }
        geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
        if (!mesh.userData.hrOrigMat) mesh.userData.hrOrigMat = mesh.material;
        mesh.material = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
      });
      S.boneHeat = {
        joint: joint, affected: affected, total: total,
        avg: affected ? sum / affected : 0, max: max
      };
      updateBoneTip();
      return S.boneHeat;
    }

    function refreshBoneTree() {
      if (!E.bonePanel) return;
      if (!S.rig) {
        E.bonePanel.hidden = true;
        E.boneList.innerHTML = '';
        E.boneClear.hidden = true;
        return;
      }
      var rows = boneRows();
      E.bonePanel.hidden = false;
      E.boneSummary.textContent = (S.rig.chainBones ? S.rig.chainBones.length + ' 链 · ' : '') + rows.length + ' 骨';
      E.boneList.innerHTML = rows.map(function (r) {
        return '<div class="hr-bonerow' + (r.joint === S.selBoneJoint ? ' on' : '') +
          '" data-joint="' + r.joint + '" data-name="' + esc(r.name) +
          '" style="padding-left:' + (10 + r.depth * 14) + 'px"><i></i><em>' +
          esc(boneLabel(r.name)) + '</em></div>';
      }).join('');
      E.boneClear.hidden = S.selBoneJoint < 0;
      if (S.selBoneJoint >= 0) applyBoneHeat(S.selBoneJoint);
      else updateBoneTip();
    }

    function selectBone(joint, name) {
      if (S.selBoneJoint === joint) { clearBoneSel(); return; }
      S.selBoneJoint = joint;
      S.selBoneName = name || '';
      Array.prototype.forEach.call(E.boneList.querySelectorAll('.hr-bonerow'), function (r) {
        r.classList.toggle('on', Number(r.getAttribute('data-joint')) === joint);
      });
      E.boneClear.hidden = false;
      applyBoneHeat(joint);
      setStatus('骨骼 ' + boneLabel(name) + '：越红表示该骨权重越高');
    }

    function clearBoneSel() {
      S.selBoneJoint = -1;
      S.selBoneName = '';
      S.boneHeat = null;
      if (E.boneList) {
        Array.prototype.forEach.call(E.boneList.querySelectorAll('.hr-bonerow.on'), function (r) {
          r.classList.remove('on');
        });
      }
      if (E.boneClear) E.boneClear.hidden = true;
      updateBoneTip();
      applyHeat(E.heat.checked);
    }

    function fitCamera(box) {
      var center = new THREE.Vector3();
      var size = new THREE.Vector3();
      box.getCenter(center);
      box.getSize(size);
      var radius = Math.max(size.length(), 0.02);
      if (S.controls) {
        S.controls.target.copy(center);
        S.controls.update();
      }
      S.camera.position.set(center.x + radius * 0.25, center.y + radius * 0.18, center.z + radius * 1.5);
      S.camera.near = radius / 200;
      S.camera.far = radius * 40;
      S.camera.updateProjectionMatrix();
      S.camera.lookAt(center);
      if (S.controls) S.controls.update();
    }

    /* ---------------- 头模（流明） ----------------
     * 只借流明的头做两件事：
     *   ① 参考：把头发套到头模上，检查发际线 / 覆盖范围是否合理；
     *   ② 约束：把头皮上半部分顶点交给内核，链根吸附到最近的头皮点。
     * 头发坐标一律不动（导出的骨架仍落在原资产坐标），动的是头模：按发片宽度缩放、
     * 发顶对齐、左右前后居中。流明头由 js/md-lumen-bridge.js 提供，读不到就静默退回无头模。 */
    function headNote(text) { if (E.headTag) E.headTag.textContent = text; }

    function sourcesBox() {
      var box = new THREE.Box3();
      S.sources.forEach(function (s) {
        s.geometry.computeBoundingBox();
        box.union(s.geometry.boundingBox);
      });
      return box;
    }

    /* 未生成网格时的源模型预览（共享几何：第 1 步烘焙后自动跟着变） */
    function clearPreview() {
      if (!S.previewRoot) return;
      while (S.previewRoot.children.length) S.previewRoot.remove(S.previewRoot.children[0]);
    }

    function showPreview() {
      if (!S.previewRoot) return;
      clearPreview();
      S.sources.forEach(function (s) {
        var m = new THREE.Mesh(s.geometry, s.material);
        m.frustumCulled = false;
        S.previewRoot.add(m);
      });
      S.previewRoot.visible = true;
    }

    /* ---------------- 头发位置（移动 / 缩放） ----------------
     * 预览只改 S.hairGroup 的变换（以头发包围盒中心为缩放中心）；
     * 点「生成绑定」时 bakePlacement() 把变换烘进源几何，再按烘好的坐标生成链并做头皮吸附，
     * 这样位置、缩放、发根约束三者口径一致，导出也跟画面一致。 */
    function placement() {
      return {
        x: (parseFloat(E.posX.value) || 0) / 1000,
        y: (parseFloat(E.posY.value) || 0) / 1000,
        z: (parseFloat(E.posZ.value) || 0) / 1000,
        s: clamp((parseFloat(E.posScale.value) || 100) / 100, 0.3, 2)
      };
    }

    function syncPosLabels() {
      E.posXv.textContent = E.posX.value + ' mm';
      E.posYv.textContent = E.posY.value + ' mm';
      E.posZv.textContent = E.posZ.value + ' mm';
      E.posScaleV.textContent = E.posScale.value + '%';
    }

    function setPosEnabled(on) {
      [E.posX, E.posY, E.posZ, E.posScale].forEach(function (el) { el.disabled = !on; });
    }

    function applyPlacement() {
      if (!S.hairGroup) return;
      var p = placement();
      var c = S.hairCenter || { x: 0, y: 0, z: 0 };
      /* 只改滑杆负责的两项：平移与等比缩放；旋转由坐标轴控制，这里不覆盖 */
      S.hairGroup.position.set(c.x + p.x, c.y + p.y, c.z + p.z);
      S.hairGroup.scale.setScalar(p.s);
    }

    /* 组的原点 = 头发包围盒中心；内容反向偏移，保证初始世界坐标不变 */
    function setPivot(center) {
      S.hairCenter = new THREE.Vector3(center.x, center.y, center.z);
      if (S.hairContent) S.hairContent.position.copy(S.hairCenter).negate();
      if (S.hairGroup) {
        S.hairGroup.position.copy(S.hairCenter);
        S.hairGroup.quaternion.identity();
        S.hairGroup.scale.set(1, 1, 1);
      }
    }

    function resetPlacement() {
      E.posX.value = '0'; E.posY.value = '0'; E.posZ.value = '0'; E.posScale.value = '100';
      syncPosLabels();
      if (!S.hairGroup) return;
      var c = S.hairCenter || { x: 0, y: 0, z: 0 };
      S.hairGroup.position.set(c.x, c.y, c.z);
      S.hairGroup.quaternion.identity();
      S.hairGroup.scale.set(1, 1, 1);
    }

    /* 坐标轴拖完 → 把组的平移 / 缩放回写到滑杆（旋转没有滑杆，保留在组上） */
    function syncFromGizmo() {
      if (!S.hairGroup || !S.hairCenter) return;
      var c = S.hairCenter, g = S.hairGroup;
      E.posX.value = String(clamp(Math.round((g.position.x - c.x) * 1000), -100, 100));
      E.posY.value = String(clamp(Math.round((g.position.y - c.y) * 1000), -100, 100));
      E.posZ.value = String(clamp(Math.round((g.position.z - c.z) * 1000), -100, 100));
      var s = (g.scale.x + g.scale.y + g.scale.z) / 3;
      E.posScale.value = String(clamp(Math.round(s * 100), 30, 200));
      syncPosLabels();
    }

    function setGizmoMode(mode) {
      S.gizmoMode = mode;
      if (S.gizmo) S.gizmo.setMode(mode);
      [[E.gizmoMove, 'translate'], [E.gizmoRotate, 'rotate'], [E.gizmoScale, 'scale']]
        .forEach(function (it) { if (it[0]) it[0].classList.toggle('on', it[1] === mode); });
    }

    function matrixMoved(m) {
      var e = m.elements, id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
      for (var i = 0; i < 16; i++) if (Math.abs(e[i] - id[i]) > 1e-6) return true;
      return false;
    }

    /* 把当前组的变换（平移 / 旋转 / 缩放）烘进源几何，再把枢轴移到新包围盒中心；
       返回是否真的动了。 */
    function bakePlacement() {
      if (!S.sources.length || !S.hairGroup) return false;
      var c = S.hairCenter || new THREE.Vector3();
      S.hairGroup.updateMatrix();
      var m = S.hairGroup.matrix.clone()
        .multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
      if (!matrixMoved(m)) return false;
      S.sources.forEach(function (s) { if (s.geometry) s.geometry.applyMatrix4(m); });
      S.bbox = sourcesBox();
      var c2 = new THREE.Vector3();
      S.bbox.getCenter(c2);
      setPivot(c2);
      resetPlacement();
      return true;
    }

    /* ---------------- 头皮范围 / 头壳可视化 ----------------
     * 链根吸附实际用的就是 S.scalp.points 这撮点；头壳（头模表面围出的体积）是
     * 第 3 步剔除发梢的范围。两者都画出来，用户才知道"能吸附到哪、梢不会长到哪"。 */
    var _shellRay = new THREE.Raycaster();
    var SHELL_DIRS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

    function headMeshOf() {
      if (!S.head || !S.head.group) return null;
      var mesh = null;
      S.head.group.traverse(function (o) {
        if (!mesh && o.isMesh && o.name !== 'HairHeadShell') mesh = o;
      });
      return mesh;
    }

    /* 头壳内外判定：从头模表面向外打 6 条轴向射线，闭壳奇偶投票。
     * 头模底部有开口（脖子）时单方向会误判，所以要求 ≥4 个方向都判"内"。
     * 落在表面 2 mm 内的点也算在内（发梢贴在头壳上同样不要）。 */
    function insideHeadShell(p) {
      if (!E.head.checked || !S.head || !S.head.group || !S.head.group.visible) return false;
      if (!p || !isFinite(p[0]) || !isFinite(p[1]) || !isFinite(p[2])) return false;
      var mesh = headMeshOf();
      if (!mesh) return false;
      S.head.group.updateMatrixWorld(true);
      var votes = 0, tested = 0;
      for (var i = 0; i < SHELL_DIRS.length; i++) {
        var d = SHELL_DIRS[i];
        _shellRay.set(new THREE.Vector3(p[0], p[1], p[2]), new THREE.Vector3(d[0], d[1], d[2]));
        _shellRay.near = 1e-4;
        _shellRay.far = 3;
        var hits = _shellRay.intersectObject(mesh, false);
        if (!hits.length) continue;
        tested++;
        if (hits.length % 2 === 1 || hits[0].distance < 0.002) votes++;
      }
      return tested >= 4 && votes >= 4;
    }

    function updateShellVis() {
      if (S.shellVis) {
        if (S.shellVis.parent) S.shellVis.parent.remove(S.shellVis);
        if (S.shellVis.material) S.shellVis.material.dispose();
        S.shellVis = null;
      }
      if (!E.scalp.checked || !S.head || !S.head.group || !S.head.group.visible) return;
      if (!S.head.geo) return;
      S.shellVis = new THREE.Mesh(S.head.geo, new THREE.MeshBasicMaterial({
        color: 0x2fc2ff, transparent: true, opacity: 0.16,
        side: THREE.DoubleSide, depthWrite: false
      }));
      S.shellVis.name = 'HairHeadShell';
      S.shellVis.renderOrder = 3;
      S.shellVis.visible = true;
      S.head.group.add(S.shellVis);
    }

    function updateScalpVis() {
      if (S.scalpVis) {
        S.scene.remove(S.scalpVis);
        S.scalpVis.geometry.dispose();
        S.scalpVis.material.dispose();
        S.scalpVis = null;
      }
      updateShellVis();
      if (!S.scalp || !S.scalp.points || !S.scalp.points.length || !E.scalp.checked) return;
      var arr = new Float32Array(S.scalp.points.length * 3);
      S.scalp.points.forEach(function (p, i) {
        arr[i * 3] = p[0]; arr[i * 3 + 1] = p[1]; arr[i * 3 + 2] = p[2];
      });
      var geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      S.scalpVis = new THREE.Points(geo, new THREE.PointsMaterial({
        color: 0x2fc2ff, size: 0.005, sizeAttenuation: true,
        transparent: true, opacity: 0.95, depthTest: false, depthWrite: false
      }));
      S.scalpVis.name = 'HairScalpRange';
      S.scalpVis.renderOrder = 4;
      S.scene.add(S.scalpVis);
    }

    /* 发束点云可视化：第 2 步的结果；生成网格后自动收起，不挡模型 */
    function updateCloudVis() {
      if (S.cloudVis) {
        S.scene.remove(S.cloudVis);
        S.cloudVis.geometry.dispose();
        S.cloudVis.material.dispose();
        S.cloudVis = null;
      }
      if (!S.cloud || !S.cloud.points || !S.cloud.points.length) return;
      if (!E.showCloud.checked || S.flow.mesh) return;
      var arr = new Float32Array(S.cloud.points.length * 3);
      S.cloud.points.forEach(function (p, i) {
        arr[i * 3] = p[0]; arr[i * 3 + 1] = p[1]; arr[i * 3 + 2] = p[2];
      });
      var geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      S.cloudVis = new THREE.Points(geo, new THREE.PointsMaterial({
        color: 0xf59e0b, size: 0.0045, sizeAttenuation: true,
        transparent: true, opacity: 0.9, depthTest: false, depthWrite: false
      }));
      S.cloudVis.name = 'HairPointCloud';
      S.cloudVis.renderOrder = 5;
      S.scene.add(S.cloudVis);
    }

    /* 发梢可视化：第 3 步识别的发梢点，用高亮色标出来；生成网格后自动收起 */
    function updateTipsVis() {
      if (S.tipsVis) {
        S.scene.remove(S.tipsVis);
        S.tipsVis.geometry.dispose();
        S.tipsVis.material.dispose();
        S.tipsVis = null;
      }
      if (!S.tips || !S.tips.length) return;
      if (!E.showTips.checked || S.flow.mesh) return;
      var arr = new Float32Array(S.tips.length * 3);
      S.tips.forEach(function (t, i) {
        var p = t.p || t;
        arr[i * 3] = p[0]; arr[i * 3 + 1] = p[1]; arr[i * 3 + 2] = p[2];
      });
      var geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      S.tipsVis = new THREE.Points(geo, new THREE.PointsMaterial({
        color: 0xff2d55, size: 0.012, sizeAttenuation: true,
        transparent: true, opacity: 0.95, depthTest: false, depthWrite: false
      }));
      S.tipsVis.name = 'HairTips';
      S.tipsVis.renderOrder = 6;
      S.scene.add(S.tipsVis);
    }

    /* 骨链预览：第 4 步只产链、不动网格，把链画成折线，调完参数能立刻看出变化 */
    function updateChainVis() {
      if (S.chainVis) {
        S.scene.remove(S.chainVis);
        S.chainVis.geometry.dispose();
        S.chainVis.material.dispose();
        S.chainVis = null;
      }
      if (!S.chains || !S.chains.length || !S.flow.chains || S.flow.mesh) return;
      var segs = [], cols = [];
      var snapTol = 0.02;
      S.chains.forEach(function (ch, ci) {
        /* 5：按离网格距离着色 —— 贴身青、被拉回过（原悬空）红 */
        var air = (S.chainAir && S.chainAir[ci] != null) ? S.chainAir[ci] : 0;
        var c = air > snapTol ? [1, 0.23, 0.19] : [0.13, 0.83, 0.93];
        var J = ch.joints || [];
        for (var i = 1; i < J.length; i++) {
          segs.push(J[i - 1][0], J[i - 1][1], J[i - 1][2], J[i][0], J[i][1], J[i][2]);
          cols.push(c[0], c[1], c[2], c[0], c[1], c[2]);
        }
      });
      if (!segs.length) return;
      var geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(segs), 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(cols), 3));
      S.chainVis = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
        vertexColors: true, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false
      }));
      S.chainVis.name = 'HairChainPreview';
      S.chainVis.renderOrder = 6;
      S.scene.add(S.chainVis);
    }

    /* 未覆盖卡片标红：把骨链够不到的卡片顶点画成红点 */
    function updateRescueVis(pts) {
      if (S.rescueVis) {
        S.scene.remove(S.rescueVis);
        S.rescueVis.geometry.dispose();
        S.rescueVis.material.dispose();
        S.rescueVis = null;
      }
      if (!pts || pts.length < 3) return;
      var geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(pts), 3));
      S.rescueVis = new THREE.Points(geo, new THREE.PointsMaterial({
        color: 0xff3b30, size: 0.008, sizeAttenuation: true,
        depthTest: false, transparent: true, opacity: 0.95
      }));
      S.rescueVis.name = 'HairUncovered';
      S.rescueVis.renderOrder = 7;
      S.scene.add(S.rescueVis);
    }

    /* 链穿出模型：把落在闭合壳外、又离表面超过阈值的关节标红 */
    function updateOutVis(pts) {
      if (S.outVis) {
        S.scene.remove(S.outVis);
        S.outVis.geometry.dispose();
        S.outVis.material.dispose();
        S.outVis = null;
      }
      if (!pts || !pts.length) return;
      var arr = [];
      pts.forEach(function (p) { arr.push(p[0], p[1], p[2]); });
      var geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(arr), 3));
      S.outVis = new THREE.Points(geo, new THREE.PointsMaterial({
        color: 0xff3b30, size: 0.016, sizeAttenuation: true,
        depthTest: false, transparent: true, opacity: 0.95
      }));
      S.outVis.name = 'HairChainsOutside';
      S.outVis.renderOrder = 8;
      S.scene.add(S.outVis);
    }

    function ensureHead() {
      if (S.head) return Promise.resolve(S.head);
      if (S.headLoading) return S.headLoading;
      if (!window.MDLumenBridge || typeof window.MDLumenBridge.load !== 'function') {
        return Promise.reject(new Error('没有流明头模桥'));
      }
      headNote('加载流明头模…');
      S.headLoading = window.MDLumenBridge.load().then(function () {
        var geo = window.MDLumenBridge.geometry({ weights: {} });
        geo.computeBoundingBox();
        /* 头模里有少量不参与索引的游离顶点，直接拿包围盒会把头放大好几倍；
           用 2%/98% 分位当"实际头壳"的范围。 */
        var bd = headBounds(geo);
        var group = new THREE.Group();
        group.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
          color: 0xf0cdb4, roughness: 0.85, metalness: 0, side: THREE.DoubleSide
        })));
        group.visible = false;
        S.scene.add(group);
        S.head = { group: group, geo: geo, bounds: bd };
        S.headLoading = null;
        return S.head;
      }).catch(function (e) {
        S.headLoading = null;
        S.headError = (e && e.message) || String(e);
        throw e;
      });
      return S.headLoading;
    }

    /* 分位数包围盒：剔除游离顶点，得到真实头壳范围。 */
    function headBounds(geo) {
      var pos = geo.attributes.position;
      var axes = [[], [], []];
      for (var i = 0; i < pos.count; i++) {
        axes[0].push(pos.getX(i));
        axes[1].push(pos.getY(i));
        axes[2].push(pos.getZ(i));
      }
      var b = {};
      ['x', 'y', 'z'].forEach(function (k, ai) {
        var a = axes[ai].sort(function (m, n) { return m - n; });
        var at = function (p) { return a[Math.min(a.length - 1, Math.round(p * (a.length - 1)))]; };
        b[k + '0'] = at(0.02);
        b[k + '1'] = at(0.98);
      });
      return b;
    }

    /* 头模套到当前头发包围盒：发宽 / 1.08 当头皮宽，发顶下移 12mm 当颅顶。 */
    function fitHeadToHair() {
      if (!S.head || !S.sources.length) return null;
      var box = sourcesBox();
      var hb = S.head.bounds;
      var hw = Math.max(1e-6, hb.x1 - hb.x0);
      var hairW = Math.max(1e-6, box.max.x - box.min.x);
      var s = hairW / (hw * 1.08);
      var cx = (box.min.x + box.max.x) / 2;
      var cz = (box.min.z + box.max.z) / 2;
      var g = S.head.group;
      var mx = (hb.x0 + hb.x1) / 2, mz = (hb.z0 + hb.z1) / 2;
      g.scale.setScalar(s);
      /* 流明资产脸朝 −Z，头发（Tripo）朝 +Z：绕 Y 转 180°，保住左右手性与法线 */
      g.rotation.y = Math.PI;
      g.position.set(
        cx + mx * s,
        box.max.y - 0.012 - hb.y1 * s,
        cz + mz * s
      );
      g.visible = true;
      g.updateMatrixWorld(true);
      S.headFit = { scale: s, width: hw * s, top: box.max.y - 0.012 };
      headNote('已对齐 · 头宽 ' + Math.round(S.headFit.width * 100) + ' cm');
      if (!S.faceWUser) {
        /* 脸宽 ≈ 头宽的 87%（头宽含耳/颞）；HairDeck 头坐标系要的是脸宽 */
        E.faceW.value = String(clamp(Math.round(S.headFit.width * 100 * 0.87), 10, 20));
        syncLabels();
      }
      return S.headFit;
    }

    /* 头皮采样：取头模上半部顶点（额线以上），世界坐标，最多 1800 个够最近点查询。 */
    function buildScalp() {
      var pos = S.head.geo.attributes.position;
      var hb = S.head.bounds;
      var yCut = hb.y0 + (hb.y1 - hb.y0) * 0.42;
      var m = S.head.group.matrixWorld;
      var v = new THREE.Vector3();
      var step = Math.max(1, Math.ceil(pos.count / 1800));
      var pts = [];
      for (var i = 0; i < pos.count; i += step) {
        v.fromBufferAttribute(pos, i);
        /* 分位范围外 = 游离顶点，不能当头皮 */
        if (v.x < hb.x0 || v.x > hb.x1 || v.z < hb.z0 || v.z > hb.z1 || v.y < yCut) continue;
        v.applyMatrix4(m);
        pts.push([v.x, v.y, v.z]);
      }
      return { points: pts, radius: 0.025 };
    }

    function applyHead(on) {
      if (!on) {
        if (S.head) S.head.group.visible = false;
        S.scalp = null;
        updateScalpVis();
        headNote('未启用');
        return Promise.resolve(null);
      }
      return ensureHead().then(function () {
        /* 头模只在换头发后首次适配；之后移动 / 缩放头发不再带着头模跑，
           否则手动摆好的位置每次重绑都被拽回去。启用头模时就采一次头皮点云，
           只用于可视化与第 6 步的发根吸附，不属于主流程的一步。 */
        if (!S.headFit) fitHeadToHair();
        if (!S.headFit) return null;
        S.head.group.visible = true;
        S.scalp = buildScalp();
        updateScalpVis();
        headNote('已对齐 · 头宽 ' + Math.round(S.headFit.width * 100) + ' cm · 头皮 ' +
          S.scalp.points.length + ' 点');
        return S.headFit;
      }).catch(function (e) {
        if (S.head) S.head.group.visible = false;
        S.headFit = null;
        S.scalp = null;
        updateScalpVis();
        headNote('头模不可用：' + ((e && e.message) || e));
        return null;
      });
    }

    /* ---------------- 导入与绑定 ---------------- */
    function clearRig() {
      if (S.rig) {
        window.HairRig.dispose(S.rig);
        S.rig = null;
      }
      S.spring = null;
      S.clean = null;
      S.preClean = null;
      S.blend = null;
      S.preBlend = null;
      if (S.helper) {
        S.scene.remove(S.helper);
        S.helper = null;
      }
      E.statSec.hidden = true;
      E.glb.disabled = true;
      E.json.disabled = true;
      S.selBoneJoint = -1;
      S.selBoneName = '';
      S.boneHeat = null;
      if (E.bonePanel) E.bonePanel.hidden = true;
      if (E.boneList) E.boneList.innerHTML = '';
      delete body.dataset.rig;
    }

    function clearAll() {
      clearRig();
      closeLib();
      if (S.head) S.head.group.visible = false;
      S.headFit = null;
      S.scalp = null;
      headNote('头发套上头模，链根吸附头皮');
      S.sources.forEach(function (s) { if (s.geometry) s.geometry.dispose(); });
      S.sources = [];
      clearPreview();
      S.hairCenter = null;
      resetPlacement();
      setPosEnabled(false);
      if (S.gizmo) S.gizmo.setTarget(null);
      updateScalpVis();
      S.fileName = '';
      E.fileTag.textContent = '';
      E.empty.style.display = '';
      E.run.disabled = true;
      E.clear.disabled = true;
      S.flow = { place: false, cloud: false, tips: false, chains: false, prune: false, mesh: false, clean: false, wb: false };
      S.chains = null;
      S.chainsRaw = null;
      S.prune = null;
      S.pruneInShell = 0;
      S.cloud = null;
      S.tips = null;
      S.tipStats = null;
      S.tipsHeadCut = 0;
      S.blend = null;
      S.preBlend = null;
      S.chainSource = '';
      updateCloudVis();
      updateTipsVis();
      updateChainVis();
      updateRescueVis(null);
      refreshFlow();
      E.heat.checked = false;
      setStatus('等待导入');
      body.dataset.ready = '1';
    }

    /* 走本地引擎桥的 HairDeck 链扩散；未安装 / 未启动时返回 null，由几何链兜底。 */
    async function diffusionChains() {
      var base = (typeof rtBase === 'function') ? rtBase() : '';
      if (!base || typeof fetch !== 'function') return null;
      var pack = window.HairRig.extractCards(S.sources);
      if (!pack.cards.length) { S.diffError = '没有可送入扩散的卡片'; return null; }
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 900000);
      try {
        var stRes = await fetch(base + '/hair/status', { cache: 'no-store' });
        var st = await stRes.json();
        if (!st.ready) { S.diffError = 'HairDeck 引擎未安装'; return null; }
        setStatus('扩散模型生成链（' + pack.cards.length + ' 张卡片）…', 'busy');
        var res = await fetch(base + '/hair/chain', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            cards: pack.cards,
            faceWidth: parseFloat(E.faceW.value) / 100,
            options: { steps: 50, cfg: 2, seed: 0 }
          }),
          signal: ctrl.signal
        });
        var data = await res.json();
        if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
        S.engineInfo = data.engine || null;
        return data.chains || null;
      } catch (e) {
        S.diffError = (e && e.message) || String(e);
        return null;
      } finally {
        clearTimeout(timer);
      }
    }

    /* ---------------- 分阶段流程 ----------------
     * 1 就位：把预览中的平移 / 旋转 / 缩放烘进几何
     * 2 头发点云：按表面积均匀采样发束表面点
     * 3 发梢识别：测地距离场局部极大 + 卡片末点，标出每根发丝末端
     * 4 生成骨链：扩散（不可用时几何兜底），只出链、不建蒙皮；几何链复用第 3 步的发梢
     * 5 骨链清理：从发梢做测地扩散，前沿由窄环摊成片状（进入头壳 / 发帽）前的段数
     *   就是有效约束段，默认剔除不足 2 段的链
     * 6 生成骨骼：用清理后的链在原网格上直接转骨骼 / 权重，不重建网格
     * 7 权重拓扑清理：同一根骨的权重按网格边归并成片，散成多片只留离骨最近的一片
     * 8 权重混合：沿网格边做表面测地扩散，把权重摊满整张网格
     * 任一上游参数变化都会把下游标回"待执行"，导出只在第 8 步完成后可用。 */

    function stepTag(el, text) { if (el) el.textContent = text; }

    function refreshFlow() {
      var has = S.sources.length > 0;
      var f = S.flow;
      var busy = S.busy;
      E.doPlace.disabled = !has || busy;
      E.doCloud.disabled = !has || !f.place || busy;
      E.doTips.disabled = !has || !f.cloud || busy;
      E.doChains.disabled = !has || !f.tips || busy;
      E.doPrune.disabled = !has || !f.chains || busy;
      E.doMesh.disabled = !has || !f.prune || busy;
      E.doClean.disabled = !has || !f.mesh || busy;
      E.doBlend.disabled = !has || !f.clean || busy;
      E.run.disabled = !has || busy;
      /* 返回上一步：只要还有已完成的步骤就可用（从最后一步往回退） */
      E.undo.disabled = !has || busy || !(f.place || f.cloud || f.tips || f.chains || f.prune || f.mesh || f.clean || f.wb);
      E.glb.disabled = !has || !f.wb;
      E.json.disabled = !has || !f.wb;
      stepTag(E.s1t, f.place ? '完成' : '待确认');
      stepTag(E.s2t, f.cloud ? '已点云' : '待点云');
      stepTag(E.s3t, f.tips ? ('识别 ' + (S.tips ? S.tips.length : 0)) : '待识别');
      stepTag(E.s4t, f.chains ? (S.chainSource === 'diffusion' ? '扩散链' : '几何链') : '待生成');
      stepTag(E.s5t, f.prune ? ('保留 ' + (S.chains ? S.chains.length : 0)) : '待清理');
      stepTag(E.s6t, f.mesh ? '完成' : '待生成');
      stepTag(E.s7t, f.clean ? (S.clean && S.clean.polluted ? ('剔除 ' + S.clean.polluted) : '干净') : '待清理');
      stepTag(E.s8t, f.wb ? '完成' : '待混合');
      [[E.step1, f.place], [E.step2, f.cloud], [E.step3, f.tips], [E.step4, f.chains],
        [E.step5, f.prune], [E.step6, f.mesh], [E.step7, f.clean], [E.step8, f.wb]]
        .forEach(function (it) {
          if (it[0]) it[0].classList.toggle('done', !!it[1]);
        });
      /* 下一件该做的事高亮它的参数卡，其余保持常态 */
      var seq = [f.place, f.cloud, f.tips, f.chains, f.prune, f.mesh, f.clean, f.wb];
      var next = has && !busy ? seq.indexOf(false) : -1;
      [E.card1, E.card2, E.card3, E.card4, E.card5, E.card6, E.card7, E.card8].forEach(function (el, i) {
        if (el) el.classList.toggle('active', i === next);
      });
    }

    /* level: 'place' 位置变了（点云、发梢、链和网格都过期）；'tips' 发梢输入变了（发梢、链和网格过期）；
     * 'chains' 链参数变了（链、清理和网格过期）；'mesh' 只有骨骼 / 混合过期 */
    function invalidate(level) {
      if (level === 'place') {
        S.flow.place = false;
        S.flow.cloud = false;
        S.cloud = null;
        S.flow.tips = false;
        S.tips = null;
        S.flow.chains = false;
        S.chains = null;
        S.chainsRaw = null;
        S.chainSource = '';
      } else if (level === 'tips') {
        S.flow.tips = false;
        S.tips = null;
        S.flow.chains = false;
        S.chains = null;
        S.chainsRaw = null;
        S.chainSource = '';
      } else if (level === 'cloud') {
        S.flow.cloud = false;
        S.cloud = null;
      } else if (level === 'chains') {
        S.flow.chains = false;
        S.chains = null;
        S.chainsRaw = null;
        S.chainSource = '';
      }
      if (level === 'place' || level === 'tips' || level === 'chains') {
        S.flow.prune = false;
        S.prune = null;
      }
      S.flow.mesh = false;
      S.flow.clean = false;
      S.flow.wb = false;
      S.blend = null;
      S.preBlend = null;
      S.clean = null;
      S.preClean = null;
      if (level === 'place' || level === 'tips') S.tipsHeadCut = 0;
      S.chainAir = null;
      S.chainFix = null;
      S.chainOut = null;
      S.tipCov = null;
      S.geoChain = '';
      E.statSec.hidden = true;
      updateCloudVis();
      updateTipsVis();
      updateChainVis();
      updateRescueVis(null);
      updateOutVis(null);
      refreshFlow();
    }

    /* 第 1 步：确认位置（烘焙变换；没动过也算确认） */
    function doPlace() {
      if (!S.sources.length || S.busy) return false;
      var moved = bakePlacement();
      S.flow.place = true;
      if (moved) {
        /* 几何被烘焙过，基于旧坐标的点云 / 发梢 / 链全部作废 */
        S.flow.cloud = false;
        S.cloud = null;
        updateCloudVis();
      }
      invalidate(moved ? 'tips' : 'chains');
      setStatus(moved ? '第 1 步完成 · 位置已烘进几何' : '第 1 步完成 · 位置未变化', 'ok');
      return true;
    }

    /* 第 2 步：头发点云化（源网格 → 卡片截面点云，只产数据，不改几何） */
    function doCloud() {
      if (!S.sources.length || !S.flow.place || S.busy) return false;
      if (!window.HairRig || typeof window.HairRig.sampleCloud !== 'function') {
        setStatus('绑定内核未加载', 'err');
        return false;
      }
      S.busy = true;
      refreshFlow();
      setStatus('第 2 步 · 头发点云化…', 'busy');
      try {
        var cloud = window.HairRig.sampleCloud(S.sources, { maxPoints: parseInt(E.cloudMax.value, 10) || 6000 });
        if (!cloud.points.length) throw new Error('没有采到发束点');
        S.cloud = cloud;
        S.flow.cloud = true;
        updateCloudVis();
        setStatus('第 2 步完成 · 发束点云 ' + cloud.points.length + ' 点（按表面积均匀采样）', 'ok');
        return true;
      } catch (e) {
        S.flow.cloud = false;
        setStatus('第 2 步失败：' + ((e && e.message) || e), 'err');
        return false;
      } finally {
        S.busy = false;
        refreshFlow();
      }
    }

    /* 第 3 步：发梢识别（只标发梢，不出链；结果会直接给第 4 步的测地链复用）
     * 头模开着时先把头发套上头模，落在头壳内的候选梢直接剔除 —— 发梢只应长在头壳外。 */
    async function doTips() {
      if (!S.sources.length || !S.flow.place || !S.flow.cloud || S.busy) return false;
      if (!window.HairRig || typeof window.HairRig.detectTips !== 'function') {
        setStatus('绑定内核未加载', 'err');
        return false;
      }
      S.busy = true;
      refreshFlow();
      setStatus('第 3 步 · 识别发梢…', 'busy');
      try {
        if (E.head.checked && !S.scalp) await applyHead(true);
        var res = window.HairRig.detectTips(S.sources, readOptions());
        var st = res.stats || {};
        var tips = res.tips;
        var headCut = 0;
        if (tips.length && S.head && S.head.group && S.head.group.visible) {
          tips = tips.filter(function (t) {
            if (insideHeadShell(t.p)) { headCut++; return false; }
            return true;
          });
        }
        if (!tips.length) {
          throw new Error(headCut
            ? '识别到的发梢全部落在头壳内，已全部剔除'
            : ('没有识别到发梢（' + (st.fail || 'empty') + '）'));
        }
        S.tips = tips;
        S.tipStats = st;
        S.tipsHeadCut = headCut;
        S.flow.tips = true;
        /* 发梢换了一批，后面的链和网格都过期 */
        S.flow.chains = false;
        S.chains = null;
        S.chainsRaw = null;
        S.prune = null;
        S.flow.prune = false;
        S.chainSource = '';
        S.flow.mesh = false;
        updateTipsVis();
        updateChainVis();
        updateRescueVis(null);
        updateOutVis(null);
        E.statSec.hidden = true;
        var parts = [];
        if (st.rejectedNotMax) parts.push('非极值 ' + st.rejectedNotMax);
        if (st.rejectedBlunt) parts.push('钝端 ' + st.rejectedBlunt);
        if (st.rejectedShort) parts.push('短茎 ' + st.rejectedShort);
        if (st.rejectedIso) parts.push('碎片 ' + st.rejectedIso);
        var midCut = (st.rejectedWide || 0) + (st.rejectedSeam || 0);
        if (midCut) parts.push('中段/接缝 ' + midCut);
        setStatus('第 3 步完成 · 发梢 ' + tips.length + ' 个（候选 ' + (st.candidates || 0) +
          (parts.length ? ' · 过滤 ' + parts.join(' / ') : '') +
          (headCut ? ' · 头壳内 ' + headCut : '') + '）', 'ok');
        return true;
      } catch (e) {
        S.flow.tips = false;
        setStatus('第 3 步失败：' + messageOf(e), 'err');
        return false;
      } finally {
        S.busy = false;
        refreshFlow();
      }
    }

    /* 第 4 步：生成骨链（只产链；扩散不可用就退回几何拟合） */
    async function doChains() {
      if (!S.sources.length || !S.flow.place || !S.flow.cloud || !S.flow.tips || S.busy) return false;
      if (!window.HairRig) { setStatus('绑定内核未加载', 'err'); return false; }
      S.busy = true;
      refreshFlow();
      S.diffError = '';
      S.engineInfo = null;
      setStatus('第 4 步 · 生成骨链…', 'busy');
      try {
        var useDiff = E.diff.checked && window.__HAIRRIG_DIFFUSION !== false;
        var chains = useDiff ? await diffusionChains() : null;
        var src = 'diffusion';
        /* 硬约束：有发梢时，骨链必须与发梢一一对应。
           扩散模型输出的链数是模型定的（往往远少于发梢），与发梢对不上就弃用，
           回到「一根发梢回溯一条链」的几何链，保证链数 == 发梢数。 */
        if (chains && chains.length && S.tips && S.tips.length && chains.length !== S.tips.length) {
          S.diffError = '扩散链 ' + chains.length + ' 条 ≠ 发梢 ' + S.tips.length + ' 个，改用逐梢几何链';
          chains = null;
        }
        if (!chains || !chains.length) {
          src = 'geometric';
          /* 这一步只要链，别顺手把管网格也建出来 */
          var o0 = readOptions();
          o0.rebuildCards = false;
          /* 复用第 3 步识别的发梢，保证可视化点与链种子一致 */
          if (o0.geoChain !== 'mean' && S.tips && S.tips.length) o0.tipSeeds = S.tips;
          var tmp = window.HairRig.build(S.sources, o0);
          chains = tmp.chains;
          S.geoChain = tmp.stats ? tmp.stats.geoChain : '';
          window.HairRig.dispose(tmp);
        }
        if (!chains || !chains.length) throw new Error('没有生成任何骨链');
        /* 1：链关节投影回网格表面（发壳类资产的中线会缩进空腔），悬空段截断 */
        try {
          var sn = window.HairRig.snapChains(S.sources, chains, readOptions());
          chains = sn.chains;
          S.chainAir = sn.stats.air;
          S.chainFix = sn.stats;
        } catch (e3) {
          S.chainAir = null;
          S.chainFix = null;
        }
        if (!chains.length) throw new Error('骨链全部悬空，已全部截断');
        /* 发梢串链体检：第 3 步识别出的发梢应当全部落在某条链上 */
        var tipCov = null;
        try {
          if (S.tips && S.tips.length) {
            var fw0 = readOptions().faceWidth || 0.14;
            tipCov = window.HairRig.tipCoverage(chains, S.tips, Math.max(0.008, fw0 * 0.05));
          }
        } catch (e4) { tipCov = null; }
        S.tipCov = tipCov;
        S.chains = chains;
        S.chainsRaw = chains;
        S.prune = null;
        S.chainSource = src;
        S.flow.chains = true;
        S.flow.prune = false;
        S.flow.mesh = false;
        E.statSec.hidden = true;
        updateChainVis();
        /* 覆盖率体检：链够不到的卡片画红点（簇均值模式补链后应清零） */
        var cov = null;
        try { cov = window.HairRig.coverage(S.sources, chains, readOptions()); } catch (e2) { cov = null; }
        S.coverage = cov;
        updateRescueVis(cov ? cov.points : null);
        /* 体素闭合成实体后做穿出判定：壳外、且离表面超过阈值的关节标红 */
        var outRes = null;
        try { outRes = window.HairRig.checkChainsOutside(S.sources, chains, readOptions()); } catch (e5) { outRes = null; }
        S.chainOut = outRes ? outRes.stats : null;
        updateOutVis(outRes ? outRes.points : null);
        var note = useDiff && src !== 'diffusion' && S.diffError ? '（扩散回退：' + S.diffError + '）' : '';
        var fix = S.chainFix;
        var fixNote = fix && (fix.pushed || fix.trimmed || fix.dropped)
          ? (' · 内推 ' + (fix.pushed || 0) + ' 关节' +
            (fix.trimmed ? ' / 拉回 ' + fix.trimmed : '') +
            (fix.dropped ? ' / 截断 ' + fix.dropped + ' 条' : ''))
          : '';
        var covNote = cov ? (' · 覆盖 ' + cov.covered + '/' + cov.cards + ' 卡' +
          (cov.uncoveredCards ? '（' + cov.uncoveredCards + ' 张未覆盖）' : '')) : '';
        var outNote = S.chainOut && S.chainOut.jointsOut
          ? (' · 穿出模型 ' + S.chainOut.chainsOut + ' 条 / ' + S.chainOut.jointsOut + ' 关节')
          : '';
        var tipNote = tipCov ? (' · 发梢串链 ' + tipCov.threaded + '/' + tipCov.total) : '';
        setStatus('第 4 步完成 · ' + chains.length + ' 条候选链 · ' +
          (src === 'diffusion' ? '扩散' : ('几何·' + (S.geoChain === 'geodesic' ? '测地' : '簇均值'))) +
          note + fixNote + covNote + outNote + tipNote, 'ok');
        return true;
      } catch (e) {
        S.flow.chains = false;
        S.tipCov = null;
        setStatus('第 4 步失败：' + ((e && e.message) || e), 'err');
        return false;
      } finally {
        S.busy = false;
        refreshFlow();
      }
    }

    /* 第 5 步：骨链清理 —— 从发梢做测地扩散，前沿由窄环摊成片状（进入发帽 / 头壳）的位置
     * 就是发梢有效约束的终点；扩宽前不足 minSegs 段的链没有可绑定的头发，默认剔除。 */
    function doPrune() {
      if (S.busy || !S.flow.chains || !S.chainsRaw || !S.chainsRaw.length) return false;
      /* 已经生成过骨骼：先退回第 4 步，清理结果才能重新生效 */
      if (S.flow.mesh || S.flow.wb) resetPrune();
      if (!window.HairRig || typeof window.HairRig.pruneChains !== 'function') {
        setStatus('绑定内核未加载', 'err');
        return false;
      }
      S.busy = true;
      refreshFlow();
      setStatus('第 5 步 · 分析骨链扩散步数…', 'busy');
      try {
        var opts = readOptions();
        opts.tips = (S.tips && S.tips.length) ? S.tips : null;
        var res = window.HairRig.pruneChains(S.sources, S.chainsRaw, opts);
        var st = res.stats || {};
        if (!res.chains || !res.chains.length) {
          throw new Error('所有链都在 ' + (st.minSegs || 2) + ' 段内就扩散到发壳，没有可绑定的头发；可调低「最少有效段」再试');
        }
        S.chains = res.chains;
        S.prune = st;
        S.flow.prune = true;
        S.flow.mesh = false;
        S.flow.wb = false;
        S.blend = null;
        S.preBlend = null;
        S.chainAir = null;
        E.statSec.hidden = true;
        updateChainVis();
        /* 用清理后的链重算覆盖率，未覆盖红点跟着更新 */
        var cov = null;
        try { cov = window.HairRig.coverage(S.sources, S.chains, readOptions()); } catch (e2) { cov = null; }
        S.coverage = cov;
        updateRescueVis(cov ? cov.points : null);
        /* 扩宽点落进头壳的条数（头模开着时才有意义，作为「已进入头壳」的旁证） */
        var inShell = 0;
        if (S.head && S.head.group && S.head.group.visible && st.perChain) {
          var byId = {};
          st.perChain.forEach(function (r) { byId[r.id] = r; });
          S.chainsRaw.forEach(function (ch, ci) {
            var r = byId[ci];
            if (r && r.spreadAt >= 0 && r.spreadPoint && insideHeadShell(r.spreadPoint)) inShell++;
          });
        }
        S.pruneInShell = inShell;
        setStatus('第 5 步完成 · 保留 ' + st.after + ' / ' + st.before + ' 条链 · 剔除 ' + st.removed +
          ' 条（有效段 < ' + st.minSegs + '）' +
          (st.spread ? ' · 检出扩散 ' + st.spread + ' 条' : '') +
          (inShell ? ' · 扩宽点进头壳 ' + inShell + ' 条' : '') +
          (cov ? ' · 覆盖 ' + cov.covered + '/' + cov.cards + ' 卡' : ''), 'ok');
        return true;
      } catch (e) {
        S.flow.prune = false;
        S.prune = null;
        S.chains = S.chainsRaw;
        updateChainVis();
        setStatus('第 5 步失败：' + messageOf(e), 'err');
        return false;
      } finally {
        S.busy = false;
        refreshFlow();
      }
    }

    /* 第 6 步：用清理后的链在原网格上直接生成骨骼与权重（不重建发片网格） */
    async function doMesh() {
      if (!S.flow.prune || !S.chains || !S.chains.length || S.busy) return false;
      S.busy = true;
      refreshFlow();
      setStatus('第 6 步 · 生成骨骼 / 权重…', 'busy');
      if (S.hairGroup) S.hairGroup.visible = false;
      try {
        /* 头模开着但还没采头皮（例如先做第 4 步再开）→ 这里补一次，保证发根约束口径一致 */
        if (E.head.checked && !S.scalp) await applyHead(true);
        var opts = readOptions();
        opts.scalp = S.scalp;
        /* 不再重建发片网格：沿用导入的源网格，只把链转成骨骼、把逐链测地结果转成顶点权重 */
        opts.rebuildCards = false;
        /* 带上发梢：第 6 步沿用「一梢一链」，不再按卡片补链，避免链数被补链改变 */
        opts.tipSeeds = (S.tips && S.tips.length) ? S.tips : null;
        var rig = window.HairRig.buildWithChains(S.sources, S.chains, opts);
        /* 几何链是从临时 rig 里取的，链来源按第 4 步记录，别被 useExternal 误标 */
        rig.stats.chainSource = S.chainSource || rig.stats.chainSource;
        clearRig();
        S.rig = rig;
        S.spring = window.HairRig.createSpring(rig);
        S.action = 0;
        S.actionT = 0;
        S.poseT = 0;
        S.hairContent.add(rig.root);
        if (S.previewRoot) S.previewRoot.visible = false;
        rebuildHelper();
        refreshBoneTree();
        applyHeat(E.heat.checked);
        updateStats();
        S.flow.mesh = true;
        S.flow.clean = false;
        S.flow.wb = false;
        S.blend = null;
        S.preBlend = null;
        S.clean = null;
        S.preClean = null;
        updateCloudVis();
        updateTipsVis();
        updateChainVis();
        updateRescueVis(null);
        updateOutVis(null);
        body.dataset.rig = '1';
        E.empty.style.display = 'none';
        if (S.hairGroup) S.hairGroup.visible = true;
        var src = rig.stats.chainSource === 'diffusion' ? '扩散链' : '几何链';
        var meshNote = ' · 源网格蒙皮 ' + rig.stats.vertices + ' 顶点';
        if (rig.stats.rescuedCards) meshNote += ' · 补链 ' + rig.stats.rescuedCards + ' 张';
        setStatus('第 6 步完成 · ' + src + ' · ' + rig.stats.chains + ' 条生效链 / ' + rig.stats.bones +
          ' 根骨 / ' + rig.stats.maxInfluences + ' 影响 · 吸附 ' + (rig.stats.scalpSnap || 0) + ' 条链根' + meshNote, 'ok');
        return true;
      } catch (e) {
        if (S.hairGroup) S.hairGroup.visible = true;
        S.flow.mesh = false;
        setStatus('第 6 步失败：' + ((e && e.message) || e), 'err');
        return false;
      } finally {
        S.busy = false;
        refreshFlow();
      }
    }

    /* 第 7 步：权重拓扑清理 —— 同一根骨的权重必须落在连续的一片网格上；
     * 散成多片时只保留离骨线段平均距离最近的一片，其余清零并重新归一化。 */
    function doClean() {
      if (!S.flow.mesh || !S.rig || S.busy) return false;
      if (!window.HairRig || typeof window.HairRig.cleanWeights !== 'function') {
        setStatus('绑定内核未加载', 'err');
        return false;
      }
      S.busy = true;
      refreshFlow();
      setStatus('第 7 步 · 权重拓扑清理…', 'busy');
      try {
        /* 记下清理前的权重，供「返回上一步」还原第 6 步结果 */
        S.preClean = S.rig.skin.map(function (sk) {
          return { joints: new Uint16Array(sk.joints), weights: new Float32Array(sk.weights) };
        });
        var st = window.HairRig.cleanWeights(S.rig, readOptions());
        S.clean = st;
        S.flow.clean = true;
        S.flow.wb = false;
        S.blend = null;
        S.preBlend = null;
        if (S.selBoneJoint >= 0) applyBoneHeat(S.selBoneJoint);
        else applyHeat(E.heat.checked);
        setStatus('第 7 步完成 · ' + st.bones + ' 根骨 / ' + st.islands + ' 个权重区' +
          (st.polluted ? ' · 剔除 ' + st.polluted + ' 个跨拓扑污染区 / ' + st.removedVertices + ' 处权重' : ' · 无跨拓扑污染') +
          (st.renormalized ? ' · 归一化 ' + st.renormalized + ' 顶点' : '') +
          (st.rebound ? ' · 空权重回填 ' + st.rebound : ''), 'ok');
        return true;
      } catch (e) {
        if (S.preClean) {
          applySkinSnapshot(S.rig, S.preClean);
          S.preClean = null;
        }
        S.flow.clean = false;
        S.clean = null;
        setStatus('第 7 步失败：' + messageOf(e), 'err');
        return false;
      } finally {
        S.busy = false;
        refreshFlow();
      }
    }

    function applySkinSnapshot(rig, snap) {
      if (!rig || !snap) return;
      rig.skin.forEach(function (sk, mi) {
        var s = snap[mi];
        if (!s) return;
        sk.joints.set(s.joints);
        sk.weights.set(s.weights);
        var geo = rig.meshes[mi] && rig.meshes[mi].geometry;
        if (geo && geo.attributes.skinIndex) geo.attributes.skinIndex.needsUpdate = true;
        if (geo && geo.attributes.skinWeight) geo.attributes.skinWeight.needsUpdate = true;
      });
    }

    /* 第 8 步：权重混合 —— 沿网格表面做测地扩散，把已知骨骼的权重摊满整个网格 */
    async function doBlend() {
      if (!S.flow.clean || !S.rig || S.busy) return false;
      S.busy = true;
      refreshFlow();
      setStatus('第 8 步 · 权重混合（表面测地扩散）…', 'busy');
      try {
        var opts = readOptions();
        /* 记下混合前的权重，供「返回上一步」精确还原第 7 步结果 */
        S.preBlend = S.rig.skin.map(function (sk) {
          return { joints: new Uint16Array(sk.joints), weights: new Float32Array(sk.weights) };
        });
        var b = window.HairRig.blendWeights(S.rig, {
          blendIterations: parseInt(E.blendIter.value, 10) || 8,
          blendStrength: parseFloat(E.blendStr.value) || 0.55,
          maxInfluences: parseInt(E.maxInf.value, 10) || opts.maxInfluences || 4
        });
        S.blend = b;
        S.flow.wb = true;
        /* 权重改过：骨骼热图 / 单骨权重着色都按新权重重画 */
        if (S.selBoneJoint >= 0) applyBoneHeat(S.selBoneJoint);
        else applyHeat(E.heat.checked);
        setStatus('第 8 步完成 · ' + (S.chainSource === 'diffusion' ? '扩散链' : '几何链') +
          ' · 权重混合 ' + b.iterations + ' 轮 · ' +
          Math.round(b.coverage * 100) + '% 顶点挂到链骨 · 改写 ' + b.changed +
          ' 顶点 · ≤ ' + b.maxInfluences + ' 影响', 'ok');
        return true;
      } catch (e) {
        S.flow.wb = false;
        setStatus('第 8 步失败：' + ((e && e.message) || e), 'err');
        return false;
      } finally {
        S.busy = false;
        refreshFlow();
      }
    }

    /* 返回上一步：从最后完成的步骤往回退一格，可连续点。
     * 第 8 步用混合前的权重快照还原；第 7 步用清理前的权重快照还原；
     * 第 6 步移除骨骼 / 蒙皮，回到链预览；第 5 步恢复清理前的全部候选链；
     * 第 4/3/2 步丢弃对应结果；第 1 步只退回"待确认"。 */
    function restorePreBlend() {
      if (!S.rig || !S.preBlend) return;
      S.rig.skin.forEach(function (sk, mi) {
        var snap = S.preBlend[mi];
        if (!snap || !sk.joints || !sk.weights) return;
        sk.joints.set(snap.joints);
        sk.weights.set(snap.weights);
        var geo = S.rig.meshes[mi].geometry;
        if (geo.attributes.skinIndex) geo.attributes.skinIndex.needsUpdate = true;
        if (geo.attributes.skinWeight) geo.attributes.skinWeight.needsUpdate = true;
      });
    }

    /* 混合参数变了：权重退回第 7 步结果，第 8 步重新变待执行 */
    function resetBlend() {
      if (!S.flow.wb) return;
      restorePreBlend();
      S.flow.wb = false;
      S.blend = null;
      S.preBlend = null;
      if (S.selBoneJoint >= 0) applyBoneHeat(S.selBoneJoint);
      else applyHeat(E.heat.checked);
      refreshFlow();
      setStatus('权重混合参数已变更，请重新执行第 8 步', '');
    }

    /* 清理阈值变了：权重退回第 6 步结果，第 7、8 步重新变待执行 */
    function resetClean() {
      if (!S.flow.clean) { refreshFlow(); return; }
      if (S.flow.wb) {
        restorePreBlend();
        S.flow.wb = false;
        S.blend = null;
        S.preBlend = null;
      }
      applySkinSnapshot(S.rig, S.preClean);
      S.flow.clean = false;
      S.clean = null;
      S.preClean = null;
      if (S.selBoneJoint >= 0) applyBoneHeat(S.selBoneJoint);
      else applyHeat(E.heat.checked);
      refreshFlow();
      setStatus('权重清理阈值已变更，请重新执行第 7 步', '');
    }

    /* 清理参数变了：恢复第 4 步的全部候选链，骨骼 / 混合一并作废 */
    function resetPrune() {
      if (!S.flow.prune) { refreshFlow(); return; }
      if (S.flow.mesh) {
        S.poseOn = false;
        if (E.pose) E.pose.classList.remove('on');
        clearRig();
        E.heat.checked = false;
        if (S.previewRoot) S.previewRoot.visible = true;
        if (S.hairGroup) S.hairGroup.visible = true;
      }
      S.chains = S.chainsRaw;
      S.flow.prune = false;
      S.flow.mesh = false;
      S.flow.clean = false;
      S.flow.wb = false;
      S.prune = null;
      S.pruneInShell = 0;
      S.blend = null;
      S.preBlend = null;
      S.clean = null;
      S.preClean = null;
      S.chainAir = null;
      E.statSec.hidden = true;
      updateChainVis();
      updateRescueVis(null);
      updateOutVis(null);
      refreshFlow();
      setStatus('骨链清理参数已变更，请重新执行第 5 步', '');
    }

    function undoStep() {
      if (S.busy || !S.sources.length) return false;
      var f = S.flow;
      if (f.wb) {
        restorePreBlend();
        f.wb = false;
        S.blend = null;
        S.preBlend = null;
        if (S.selBoneJoint >= 0) applyBoneHeat(S.selBoneJoint);
        else applyHeat(E.heat.checked);
        refreshFlow();
        setStatus('已返回第 7 步 · 权重混合已撤销（权重还原为第 7 步结果）', 'ok');
        return true;
      }
      if (f.clean) {
        applySkinSnapshot(S.rig, S.preClean);
        f.clean = false;
        f.wb = false;
        S.clean = null;
        S.preClean = null;
        S.blend = null;
        S.preBlend = null;
        if (S.selBoneJoint >= 0) applyBoneHeat(S.selBoneJoint);
        else applyHeat(E.heat.checked);
        refreshFlow();
        setStatus('已返回第 6 步 · 权重拓扑清理已撤销（还原第 6 步权重）', 'ok');
        return true;
      }
      if (f.mesh) {
        S.poseOn = false;
        if (E.pose) E.pose.classList.remove('on');
        clearRig();
        S.blend = null;
        S.preBlend = null;
        f.mesh = false;
        f.clean = false;
        f.wb = false;
        S.clean = null;
        S.preClean = null;
        E.heat.checked = false;
        if (S.previewRoot) S.previewRoot.visible = true;
        if (S.hairGroup) S.hairGroup.visible = true;
        updateCloudVis();
        updateTipsVis();
        updateChainVis();
        refreshFlow();
        setStatus('已返回第 5 步 · 骨骼与蒙皮已移除，可重新清理或生成', 'ok');
        return true;
      }
      if (f.prune) {
        f.prune = false;
        S.chains = S.chainsRaw;
        S.prune = null;
        S.pruneInShell = 0;
        f.mesh = false;
        f.wb = false;
        updateChainVis();
        refreshFlow();
        setStatus('已返回第 4 步 · 骨链清理已撤销（恢复 ' + (S.chains ? S.chains.length : 0) + ' 条候选链）', 'ok');
        return true;
      }
      if (f.chains) {
        f.chains = false;
        f.prune = false;
        S.chains = null;
        S.chainsRaw = null;
        S.prune = null;
        S.chainSource = '';
        S.chainAir = null;
        S.chainFix = null;
        S.chainOut = null;
        S.tipCov = null;
        S.coverage = null;
        updateChainVis();
        updateRescueVis(null);
        updateOutVis(null);
        refreshFlow();
        setStatus('已返回第 3 步 · 骨链已清除，可重新生成', 'ok');
        return true;
      }
      if (f.tips) {
        f.tips = false;
        S.tips = null;
        S.tipStats = null;
        S.tipsHeadCut = 0;
        updateTipsVis();
        refreshFlow();
        setStatus('已返回第 2 步 · 发梢已清除，可重新识别', 'ok');
        return true;
      }
      if (f.cloud) {
        f.cloud = false;
        S.cloud = null;
        updateCloudVis();
        refreshFlow();
        setStatus('已返回第 1 步 · 头发点云已清除，可重新点云化', 'ok');
        return true;
      }
      if (f.place) {
        f.place = false;
        refreshFlow();
        setStatus('已返回导入态 · 位置已烘进几何，可重新调整后再确认', 'ok');
        return true;
      }
      return false;
    }

    /* 一键全流程：按 1→8 顺序跑，任一步失败就停 */
    async function runRig() {
      if (S.busy || !S.sources.length) return;
      doPlace();
      if (!doCloud()) return;
      if (!(await doTips())) return;
      if (!(await doChains())) return;
      if (!doPrune()) return;
      if (!(await doMesh())) return;
      if (!doClean()) return;
      await doBlend();
    }

    function loadArrayBuffer(buf, name) {
      if (!window.THREE.GLTFLoader) { setStatus('缺少 GLTFLoader', 'err'); return; }
      setStatus('解析模型…', 'busy');
      var loader = new THREE.GLTFLoader();
      loader.parse(buf, '', function (gltf) {
        var srcs = [];
        gltf.scene.updateMatrixWorld(true);
        gltf.scene.traverse(function (o) {
          if (!o.isMesh || o.isSkinnedMesh) return;
          var geo = o.geometry.clone();
          geo.applyMatrix4(o.matrixWorld);
          srcs.push({ name: o.name || ('mesh' + srcs.length), geometry: geo, material: o.material });
        });
        if (!srcs.length) { setStatus('模型里没有可绑定的网格', 'err'); return; }
        clearRig();
        S.sources.forEach(function (s) { if (s.geometry) s.geometry.dispose(); });
        S.sources = srcs;
        S.fileName = name || 'hair.glb';
        E.fileTag.textContent = S.fileName;
        E.empty.style.display = 'none';
        E.run.disabled = false;
        E.clear.disabled = false;
        var box = new THREE.Box3();
        srcs.forEach(function (s) {
          s.geometry.computeBoundingBox();
          box.union(s.geometry.boundingBox);
        });
        S.bbox = box;
        /* 换头发 = 重新适配头模，并清掉上一份头发的位置偏移 */
        S.headFit = null;
        S.scalp = null;
        S.cloud = null;
        S.tips = null;
        S.tipStats = null;
        S.tipsHeadCut = 0;
        S.blend = null;
        S.preBlend = null;
        S.flow = { place: false, cloud: false, tips: false, chains: false, prune: false, mesh: false, clean: false, wb: false };
        S.chains = null;
        S.chainsRaw = null;
        S.prune = null;
        S.pruneInShell = 0;
        S.chainSource = '';
        setPivot(box.getCenter(new THREE.Vector3()));
        resetPlacement();
        setPosEnabled(true);
        showPreview();
        updateScalpVis();
        updateCloudVis();
        updateTipsVis();
        updateChainVis();
        updateRescueVis(null);
        updateOutVis(null);
        S.coverage = null;
        /* 头模只作为摆位参考先显示并采头皮；头发点云留给第 2 步 */
        if (E.head.checked) applyHead(true);
        if (S.gizmo) { S.gizmo.setTarget(S.hairGroup); setGizmoMode(S.gizmoMode); }
        fitCamera(box);
        refreshFlow();
        setStatus('已导入 · 第 1 步：摆好位置后点「确认位置」', 'idle');
      }, function (err) {
        setStatus('解析失败：' + (err && err.message || err), 'err');
      });
    }

    function loadFile(file) {
      if (!file) return;
      if (!/\.(glb|gltf)$/i.test(file.name)) { setStatus('只支持 .glb / .gltf', 'err'); return; }
      var reader = new FileReader();
      reader.onload = function () { loadArrayBuffer(reader.result, file.name); };
      reader.onerror = function () { setStatus('读取文件失败', 'err'); };
      reader.readAsArrayBuffer(file);
    }

    /* ---------------- 资产库导入 ----------------
     * 走 js/library.js 暴露的 window.assetBridge（AGENTS.md 2 节：App 不直接摸 openagiDesktop）。
     * 只列 model 类型且扩展名是 glb / gltf 的资产；浏览器环境没有资产库，直接提示。 */
    function bridge() {
      var b = window.assetBridge;
      return b && typeof b.list === 'function' && typeof b.available === 'function' && b.available() ? b : null;
    }

    function openLib() {
      var b = bridge();
      if (!b) { setStatus('资产库需要桌面版；浏览器环境请直接「选择文件」', 'err'); return; }
      E.libModal.hidden = false;
      E.libList.innerHTML = '<div class="hr-lib-empty">读取模型库…</div>';
      E.libCount.textContent = '';
      b.list('model').then(function (list) {
        S.libRows = (list || []).filter(function (a) {
          return a && a.id && !a.missing && /^(glb|gltf)$/i.test(String(a.ext || ''));
        }).sort(function (x, y) {
          return (y.updated || y.created || 0) - (x.updated || x.created || 0);
        });
        renderLib();
      }).catch(function (e) {
        E.libList.innerHTML = '<div class="hr-lib-empty">读取失败：' + esc(e && e.message || e) + '</div>';
      });
    }

    function renderLib() {
      var rows = S.libRows;
      E.libCount.textContent = rows.length ? rows.length + ' 个' : '';
      if (!rows.length) {
        E.libList.innerHTML = '<div class="hr-lib-empty">模型库里还没有 .glb / .gltf。<br>先用建模 App 或 Tripo 工坊把头发存进模型库。</div>';
        return;
      }
      E.libList.innerHTML = rows.map(function (a) {
        var ext = String(a.ext || 'glb').toUpperCase();
        return '<button type="button" class="hr-lib-row" data-id="' + esc(a.id) + '">' +
          '<span class="hr-lib-thumb" data-thumb="' + esc(a.id) + '">' + esc(ext) + '</span>' +
          '<span class="hr-lib-main"><b>' + esc(a.name || a.id) + '</b>' +
          '<i>' + esc(ext) + ' · ' + fmtSize(a.size) + (a.updated ? ' · ' + fmtDate(a.updated) : '') + '</i></span>' +
          '</button>';
      }).join('');
      var b = bridge();
      if (!b || typeof b.thumb !== 'function') return;
      Array.prototype.forEach.call(E.libList.querySelectorAll('[data-thumb]'), function (el) {
        b.thumb(el.dataset.thumb).then(function (url) {
          if (url) el.innerHTML = '<img src="' + url + '" alt="">';
        }).catch(function () {});
      });
    }

    function closeLib() { E.libModal.hidden = true; }

    function loadAsset(id) {
      var b = bridge();
      if (!b || typeof b.read !== 'function') return;
      var meta = null;
      for (var i = 0; i < S.libRows.length; i++) if (String(S.libRows[i].id) === String(id)) meta = S.libRows[i];
      if (!meta) return;
      var name = String(meta.name || meta.id);
      if (!/\.(glb|gltf)$/i.test(name)) name += '.' + String(meta.ext || 'glb').toLowerCase();
      closeLib();
      setStatus('从资产库读取「' + name + '」…', 'busy');
      b.read(id).then(function (url) {
        if (!url) throw new Error('资产内容为空');
        loadArrayBuffer(dataUrlToBuffer(url), name);
      }).catch(function (e) {
        setStatus('读取资产失败：' + (e && e.message || e), 'err');
      });
    }

    /* ---------------- 导出 ---------------- */
    function makeGLB() {
      if (!S.rig) return Promise.reject(new Error('还没有绑定结果'));
      var heatWasOn = E.heat.checked;
      if (heatWasOn) applyHeat(false);
      return new Promise(function (resolve, reject) {
        /* 导出挂头发的组而不是根节点：预览中的移动 / 缩放也要进文件，保证所见即所得 */
        new THREE.GLTFExporter().parse(S.hairGroup, function (buf) {
          if (heatWasOn) applyHeat(true);
          resolve(buf);
        }, function (e) {
          if (heatWasOn) applyHeat(true);
          reject(e);
        }, { binary: true, onlyVisible: true });
      });
    }

    function baseName() {
      return (S.fileName || 'hair').replace(/\.(glb|gltf)$/i, '') || 'hair';
    }

    /* ---------------- 事件 ---------------- */
    E.pick.addEventListener('click', function () { E.file.click(); });
    E.file.addEventListener('change', function () {
      if (E.file.files && E.file.files[0]) loadFile(E.file.files[0]);
      E.file.value = '';
    });

    E.lib.addEventListener('click', openLib);
    E.libClose.addEventListener('click', closeLib);
    E.libModal.addEventListener('click', function (e) { if (e.target === E.libModal) closeLib(); });
    E.libList.addEventListener('click', function (e) {
      var row = e.target && e.target.closest ? e.target.closest('.hr-lib-row') : null;
      if (row && row.dataset.id) loadAsset(row.dataset.id);
    });

    ['dragenter', 'dragover'].forEach(function (ev) {
      E.drop.addEventListener(ev, function (e) { e.preventDefault(); E.drop.classList.add('over'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      E.drop.addEventListener(ev, function (e) { e.preventDefault(); E.drop.classList.remove('over'); });
    });
    E.drop.addEventListener('drop', function (e) {
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) loadFile(f);
    });
    E.canvas.addEventListener('dragover', function (e) { e.preventDefault(); });
    E.canvas.addEventListener('drop', function (e) {
      e.preventDefault();
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) loadFile(f);
    });

    /* 链参数变了 → 第 4、5 步过期；脸宽同时决定发梢去重半径 → 第 3 步也过期 */
    [E.k, E.spacing].forEach(function (el) {
      el.addEventListener('input', function () { syncLabels(); invalidate('chains'); });
    });
    E.faceW.addEventListener('input', function () { syncLabels(); invalidate('tips'); });
    E.autoK.addEventListener('change', function () { syncLabels(); invalidate('chains'); });
    if (E.geoChain) {
      E.geoChain.addEventListener('change', function () {
        invalidate('chains');
        setStatus('几何链算法切换为「' + (E.geoChain.value === 'mean' ? '卡片簇均值' : '测地反推') + '」，请重新生成骨链', '');
      });
    }
    [E.assign, E.ramp].forEach(function (el) {
      el.addEventListener('input', function () { syncLabels(); invalidate('mesh'); });
    });
    /* 每步自己的参数：只让本步及下游失效 */
    E.cloudMax.addEventListener('input', function () { syncLabels(); invalidate('cloud'); });
    E.tipR.addEventListener('input', function () { syncLabels(); invalidate('tips'); });
    [E.blendIter, E.blendStr, E.maxInf].forEach(function (el) {
      el.addEventListener('input', function () { syncLabels(); resetBlend(); });
    });
    [E.posX, E.posY, E.posZ, E.posScale].forEach(function (el) {
      el.addEventListener('input', function () {
        syncPosLabels();
        applyPlacement();
        invalidate('place');
      });
    });
    E.scalp.addEventListener('change', function () {
      /* 想看头壳 / 头皮范围时，头模还没加载就顺手加载一次 */
      if (E.scalp.checked && E.head.checked && !S.head) applyHead(true);
      else updateScalpVis();
    });
    E.showCloud.addEventListener('change', updateCloudVis);
    E.showTips.addEventListener('change', updateTipsVis);
    [[E.gizmoMove, 'translate'], [E.gizmoRotate, 'rotate'], [E.gizmoScale, 'scale']]
      .forEach(function (it) {
        if (it[0]) it[0].addEventListener('click', function () { setGizmoMode(it[1]); });
      });
    E.faceW.addEventListener('input', function () { S.faceWUser = true; });
    E.head.addEventListener('change', function () {
      S.flow.mesh = false;
      S.scalp = null;
      updateScalpVis();
      applyHead(E.head.checked);
      updateChainVis();
      refreshFlow();
      setStatus(E.head.checked ? '头模已显示 · 头皮点云已用于发根吸附' : '头模已关闭 · 发根不做头皮吸附', 'idle');
    });
    E.doPlace.addEventListener('click', doPlace);
    E.doCloud.addEventListener('click', doCloud);
    E.doTips.addEventListener('click', doTips);
    E.doChains.addEventListener('click', function () { doChains(); });
    E.doPrune.addEventListener('click', doPrune);
    E.minSegs.addEventListener('input', function () { syncLabels(); resetPrune(); });
    E.doMesh.addEventListener('click', function () { doMesh(); });
    E.doClean.addEventListener('click', doClean);
    E.cleanEps.addEventListener('input', function () { syncLabels(); resetClean(); });
    E.doBlend.addEventListener('click', function () { doBlend(); });
    E.undo.addEventListener('click', undoStep);
    E.run.addEventListener('click', runRig);
    E.clear.addEventListener('click', clearAll);

    E.bones.addEventListener('change', function () {
      if (S.helper) S.helper.visible = E.bones.checked;
    });
    E.heat.addEventListener('change', function () {
      if (S.selBoneJoint >= 0) applyBoneHeat(S.selBoneJoint);
      else applyHeat(E.heat.checked);
    });
    if (E.boneClear) E.boneClear.addEventListener('click', function () { clearBoneSel(); });
    if (E.boneList) E.boneList.addEventListener('click', function (ev) {
      var row = ev.target && ev.target.closest ? ev.target.closest('.hr-bonerow') : null;
      if (!row) return;
      selectBone(Number(row.getAttribute('data-joint')), row.getAttribute('data-name'));
    });
    E.pose.addEventListener('click', function () {
      if (!S.rig || !S.spring) return;
      S.poseOn = !S.poseOn;
      E.pose.classList.toggle('on', S.poseOn);
      S.action = 0;
      S.actionT = 0;
      S.poseT = 0;
      if (!S.poseOn) S.spring.reset();
      setStatus(S.poseOn ? '演示姿态：转头 / 点头 / 跳跃 / 侧摆' : '演示姿态已停止');
    });

    E.glb.addEventListener('click', function () {
      makeGLB().then(function (buf) {
        downloadBlob(new Blob([buf], { type: 'model/gltf-binary' }), baseName() + '-rigged.glb');
        setStatus('已导出带骨骼 GLB', 'ok');
      }).catch(function (e) { setStatus('导出失败：' + (e && messageOf(e)), 'err'); });
    });
    E.json.addEventListener('click', function () {
      if (!S.rig) return;
      var data = window.HairRig.toJSON(S.rig, { file: S.fileName });
      downloadBlob(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }), baseName() + '-weights.json');
      setStatus('已导出权重 JSON', 'ok');
    });

    function messageOf(e) { return (e && e.message) || String(e); }

    syncLabels();
    syncPosLabels();
    refreshFlow();

    /* 探针入口：挂在窗口 body 上，不污染全局 */
    body.__hrDebug = function () {
      return {
        ready: !!S.rig,
        stats: S.rig ? S.rig.stats : null,
        head: !!(S.head && S.head.group.visible),
        headWidth: S.headFit ? S.headFit.width : 0,
        headError: S.headError,
        scalpSnap: S.rig && S.rig.stats ? (S.rig.stats.scalpSnap || 0) : 0,
        posEnabled: !E.posX.disabled,
        gizmo: !!S.gizmo,
        gizmoMode: S.gizmoMode,
        gizmoTarget: !!(S.gizmo && S.gizmo.target),
        scalpPoints: S.scalp ? S.scalp.points.length : 0,
        scalpVisible: !!S.scalpVis,
        headShellVisible: !!S.shellVis,
        headShellBox: (function () {
          if (!S.head || !S.head.group || !S.head.group.visible) return null;
          S.head.group.updateMatrixWorld(true);
          var b = new THREE.Box3().setFromObject(S.head.group);
          return { min: b.min.toArray(), max: b.max.toArray() };
        })(),
        headShellTest: function (p) { return insideHeadShell(p); },
        tipsHeadCut: S.tipsHeadCut || 0,
        undoDisabled: E.undo.disabled,
        cloudPoints: S.cloud ? S.cloud.points.length : 0,
        cloudTris: S.cloud ? S.cloud.triangles : 0,
        cloudVisible: !!S.cloudVis,
        tipsCount: S.tips ? S.tips.length : 0,
        tipsVisible: !!S.tipsVis,
        tipStats: S.tipStats,
        chainVisible: !!S.chainVis,
        rescueVisible: !!S.rescueVis,
        coverage: S.coverage ? {
          cards: S.coverage.cards, covered: S.coverage.covered,
          uncoveredCards: S.coverage.uncoveredCards, points: S.coverage.points.length / 3
        } : null,
        uncoveredCards: S.coverage ? S.coverage.uncoveredCards : 0,
        rescuedCards: S.rig ? (S.rig.stats.rescuedCards || 0) : 0,
        chainAir: S.chainAir,
        chainFix: S.chainFix,
        chainOut: S.chainOut,
        tipCov: S.tipCov,
        geoChain: S.geoChain,
        tipSeeds: S.rig ? (S.rig.stats.tipSeeds || 0) : 0,
        geoFail: S.rig ? (S.rig.stats.geoFail || '') : '',
        tipCandidates: S.rig ? (S.rig.stats.tipCandidates || 0) : 0,
        floatingChains: S.chainAir ? S.chainAir.filter(function (d) { return d > 0.02; }).length : 0,
        flow: { place: S.flow.place, cloud: S.flow.cloud, tips: S.flow.tips, chains: S.flow.chains, prune: S.flow.prune, mesh: S.flow.mesh, clean: S.flow.clean, wb: S.flow.wb },
        busy: !!S.busy,
        sourcesCount: S.sources.length,
        clean: S.clean,
        prune: S.prune ? {
          band: S.prune.band, minSegs: S.prune.minSegs, spreadFactor: S.prune.spreadFactor,
          before: S.prune.before, after: S.prune.after, removed: S.prune.removed,
          spread: S.prune.spread, medianSegs: S.prune.medianSegs,
          removedIds: S.prune.removedIds, removedSample: S.prune.removedSample,
          perChain: S.prune.perChain, fail: S.prune.fail
        } : null,
        pruneInShell: S.pruneInShell || 0,
        chainsRawCount: S.chainsRaw ? S.chainsRaw.length : 0,
        blend: S.blend ? {
          iterations: S.blend.iterations, vertices: S.blend.vertices,
          weighted: S.blend.weighted, coverage: S.blend.coverage,
          changed: S.blend.changed, maxInfluences: S.blend.maxInfluences
        } : null,
        chainSource: S.chainSource,
        chainsCount: S.chains ? S.chains.length : 0,
        hairScale: placement().s,
        hairOffset: (function () { var p = placement(); return { x: p.x, y: p.y, z: p.z }; })(),
        hairGroupPos: S.hairGroup ? S.hairGroup.position.toArray() : null,
        hairWorldBox: (function () {
          if (!S.rig || !S.hairGroup) return null;
          var b = new THREE.Box3().setFromObject(S.hairGroup);
          return { min: b.min.toArray(), max: b.max.toArray() };
        })(),
        fileName: S.fileName,
        heat: !!E.heat.checked,
        bonePanelVisible: !!(E.bonePanel && !E.bonePanel.hidden),
        boneRows: E.boneList ? E.boneList.querySelectorAll('.hr-bonerow').length : 0,
        selBone: S.selBoneJoint >= 0 ? { joint: S.selBoneJoint, name: S.selBoneName } : null,
        boneHeat: S.boneHeat ? {
          joint: S.boneHeat.joint, affected: S.boneHeat.affected,
          total: S.boneHeat.total, avg: S.boneHeat.avg, max: S.boneHeat.max
        } : null,
        pose: !!S.poseOn,
        heatMaterial: S.rig ? S.rig.meshes.every(function (m) { return m.material && m.material.isMeshBasicMaterial; }) : false,
        chainBones: S.rig ? S.rig.chainBones.length : 0,
        spring: !!S.spring,
        action: ACTIONS[S.action],
        skinMix: S.rig ? (function () {
          var blended = 0, bad = 0;
          S.rig.skin.forEach(function (sk, mi) {
            var n = S.rig.meshes[mi].geometry.attributes.position.count;
            for (var v = 0; v < n; v++) {
              var lo = 1e9, hi = -1, cnt = 0;
              for (var k = 0; k < 4; k++) {
                var w = sk.weights[v * 4 + k], j = sk.joints[v * 4 + k];
                if (w > 1e-4 && j !== 0) { cnt++; lo = Math.min(lo, j); hi = Math.max(hi, j); }
              }
              if (cnt >= 2) { blended++; if (hi - lo > 1) bad++; }
            }
          });
          return { blended: blended, bad: bad };
        })() : null,
        /* 每个网格（发片连通块）里用了多少条不同的链：按表面拓扑绑定后应 ≤ 1，
           出现 >1 说明权重又跨空间泄漏了。 */
        chainSpread: S.rig ? (function () {
          var per = [], worst = 0;
          S.rig.skin.forEach(function (sk) {
            var set = {};
            for (var i = 0; i < sk.joints.length; i++) {
              var j = sk.joints[i];
              if (!j || sk.weights[i] <= 1e-3) continue;
              var b = S.rig.bones[j];
              var m = /^HairChain(\d+)_/.exec((b && b.name) || '');
              if (m) set[m[1]] = 1;
            }
            var n = Object.keys(set).length;
            per.push(n);
            if (n > worst) worst = n;
          });
          return { perMesh: per, worst: worst };
        })() : null,
        /* 同步跑一小段弹簧：发梢位移 / 骨骼转动 / 复位后是否回到静止 */
        springProbe: function () {
          if (!S.rig || !S.spring) return null;
          var q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.6);
          var before = S.rig.chains.map(function (c) { return c.cur[c.cur.length - 1].slice(); });
          S.spring.reset();
          for (var i = 0; i < 20; i++) S.spring.step(1 / 60, q, [0, 0, 0]);
          var maxTip = 0;
          S.rig.chains.forEach(function (c, ci) {
            var tip = c.cur[c.cur.length - 1], b = before[ci];
            maxTip = Math.max(maxTip, Math.hypot(tip[0] - b[0], tip[1] - b[1], tip[2] - b[2]));
          });
          var moved = S.rig.chainBones.some(function (list) {
            return list.some(function (b) { return Math.abs(1 - Math.abs(b.quaternion.w)) > 1e-4; });
          });
          S.spring.reset();
          var restClean = S.rig.chainBones.every(function (list) {
            return list.every(function (b) { return Math.abs(1 - Math.abs(b.quaternion.w)) < 1e-6; });
          });
          return { maxTip: maxTip, moved: moved, restClean: restClean };
        },
        poseMoved: S.rig ? S.rig.chainBones.some(function (list) {
          return list.some(function (b) { return Math.abs(1 - Math.abs(b.quaternion.w)) > 1e-4; });
        }) : false,
        /* 蒙皮形变体检：摆一个转头姿态，量蒙皮后网格包围盒相对静止时放大了多少。
         * 权重绑错的顶点会被甩到很远 → grow 变大（就是肉眼看到的「炸面」）。 */
        skinProbe: function () {
          if (!S.rig || !S.spring) return null;
          var q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 1.4);
          var v = new THREE.Vector3();
          function boundsInfo() {
            var box = new THREE.Box3();
            S.rig.meshes.forEach(function (mesh) {
              var pos = mesh.geometry.attributes.position;
              var n = pos.count;
              for (var i = 0; i < n; i++) {
                v.fromBufferAttribute(pos, i);
                if (mesh.boneTransform) mesh.boneTransform(i, v);
                v.applyMatrix4(mesh.matrixWorld);
                box.expandByPoint(v);
              }
            });
            var sz = box.getSize(new THREE.Vector3());
            return {
              size: [sz.x, sz.y, sz.z],
              diag: Math.sqrt(sz.x * sz.x + sz.y * sz.y + sz.z * sz.z)
            };
          }
          S.spring.reset();
          S.rig.root.updateMatrixWorld(true);
          if (S.rig.skeleton) S.rig.skeleton.update();
          var b0 = boundsInfo();
          for (var k = 0; k < 24; k++) S.spring.step(1 / 60, q, [0, 0, 0]);
          S.rig.root.updateMatrixWorld(true);
          if (S.rig.skeleton) S.rig.skeleton.update();
          var b1 = boundsInfo();
          S.spring.reset();
          S.rig.root.updateMatrixWorld(true);
          if (S.rig.skeleton) S.rig.skeleton.update();
          function ratio(a, b) { return b > 1e-9 ? a / b : 1; }
          return {
            size0: b0.size,
            size1: b1.size,
            /* 对角线是旋转不变量：单纯转头不会让它变大，只有顶点被甩飞（炸面）才会 */
            diag0: b0.diag,
            diag1: b1.diag,
            grow: ratio(b1.diag, b0.diag)
          };
        },
        engineInfo: S.engineInfo,
        diffError: S.diffError,
        cardsJSON: function () {
          return S.sources.length ? window.HairRig.extractCards(S.sources) : null;
        },
        exportGLB: makeGLB,
        exportJSON: function () { return S.rig ? window.HairRig.toJSON(S.rig) : null; }
      };
    };
  }

  registerApp({
    id: 'hairrig',
    name: '发束绑定',
    order: 60,
    cls: 'hairrig',
    title: '发束绑定',
    sub: '头发网格 → 骨链与蒙皮权重',
    desc: '导入头发网格，生成骨链、蒙皮权重与带骨骼 GLB',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.6 14.4c0-4.1 2.7-7.6 7.4-7.6s7.4 3.5 7.4 7.6"/><path d="M6.3 12.1c.5 4.8 2.4 7.7 5.7 7.7s5.2-2.9 5.7-7.7"/><path d="M8.4 8.1c1.4-2.4 3-3.7 5.7-3.7"/><path d="M12 4.2v6.2M15.5 5.3v5.1M8.5 5.5v4.8"/></svg>',
    body: BODY_HTML,
    css: ['apps/hairrig/app.css'],
    scripts: ['apps/hairrig/hair-rig.js'],
    mount: mount
  });
})();
