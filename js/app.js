/* ==========================================================================
 * 华夏沙盘 · ChinaCiv — 60fps HTML5 Canvas Hex Strategy Atlas
 * Inspired by Civilization VI & Chinese Gold-and-Ink Imperial Cartography
 * ========================================================================== */
(function () {
  "use strict";

  const DATA = window.CHINA_CIV_DATA;
  if (!DATA) {
    console.error("CHINA_CIV_DATA missing! Run python3 scripts/build_hex_world.py first.");
    return;
  }

  const H = DATA.hexes;
  const N = DATA.meta.hex_count;
  const HEX_R_KM = DATA.meta.hex_size_km;
  const SQRT3 = Math.sqrt(3);

  // China Albers projection constants (matching scripts/build_hex_world.py)
  const R_EARTH = 6371.0072;
  const PHI1 = (25 * Math.PI) / 180;
  const PHI2 = (47 * Math.PI) / 180;
  const PHI0 = (35 * Math.PI) / 180;
  const LAM0 = (105 * Math.PI) / 180;
  const ALB_N = 0.5 * (Math.sin(PHI1) + Math.sin(PHI2));
  const ALB_C = Math.cos(PHI1) ** 2 + 2 * ALB_N * Math.sin(PHI1);
  const ALB_RHO0 = (R_EARTH / ALB_N) * Math.sqrt(ALB_C - 2 * ALB_N * Math.sin(PHI0));

  function lonLatToXY(lon, lat) {
    const lam = (lon * Math.PI) / 180;
    const phi = (lat * Math.PI) / 180;
    const rho = (R_EARTH / ALB_N) * Math.sqrt(Math.max(0, ALB_C - 2 * ALB_N * Math.sin(phi)));
    const theta = ALB_N * (lam - LAM0);
    return [rho * Math.sin(theta), ALB_RHO0 - rho * Math.cos(theta)];
  }

  function xyToLonLat(x, y) {
    const dy = ALB_RHO0 - y;
    const rho = Math.hypot(x, dy);
    if (rho < 1e-6) return [105, 90];
    const theta = Math.atan2(x, dy);
    const sinPhi = Math.min(1, Math.max(-1, (ALB_C - ((rho * ALB_N) / R_EARTH) ** 2) / (2 * ALB_N)));
    const phi = Math.asin(sinPhi);
    const lam = LAM0 + theta / ALB_N;
    return [(lam * 180) / Math.PI, (phi * 180) / Math.PI];
  }

  // Precompute hex world centers & O(1) axial lookup map
  const hx = new Float32Array(N);
  const hy = new Float32Array(N);
  const qrMap = new Map();
  let totalFood = 0, totalProd = 0, totalGold = 0, totalSci = 0, totalCul = 0;

  for (let i = 0; i < N; i++) {
    const q = H.q[i];
    const r = H.r[i];
    hx[i] = HEX_R_KM * SQRT3 * (q + 0.5 * r);
    hy[i] = HEX_R_KM * 1.5 * r;
    qrMap.set(q + "," + r, i);
    if ((H.flags[i] & 1) === 0) {
      totalFood += H.food[i];
      totalProd += H.prod[i];
      totalGold += H.gold[i];
      totalSci += H.sci[i];
      totalCul += H.cul[i];
    }
  }

  function xyToHid(wx, wy) {
    const qf = ((SQRT3 / 3) * wx - (1 / 3) * wy) / HEX_R_KM;
    const rf = ((2 / 3) * wy) / HEX_R_KM;
    const sf = -qf - rf;
    let rq = Math.round(qf), rr = Math.round(rf), rs = Math.round(sf);
    const dq = Math.abs(rq - qf), dr = Math.abs(rr - rf), ds = Math.abs(rs - sf);
    if (dq > dr && dq > ds) rq = -rr - rs;
    else if (dr > ds) rr = -rq - rs;
    const hid = qrMap.get(rq + "," + rr);
    return hid === undefined ? -1 : hid;
  }

  // Unit pointy-top hexagon offsets
  const HEX_COS = new Float32Array(6);
  const HEX_SIN = new Float32Array(6);
  for (let k = 0; k < 6; k++) {
    const a = ((30 + k * 60) * Math.PI) / 180;
    HEX_COS[k] = Math.cos(a);
    HEX_SIN[k] = Math.sin(a);
  }

  // ========================================================================
  // 9 Viewing Lenses Definition & Color Ramps
  // ========================================================================
  const BIOME_PALETTE = [
    "#15364c", // 0 shelf_sea
    "#2c8d9b", // 1 coral_island
    "#478559", // 2 paddy_water (江南水乡青绿)
    "#809954", // 3 wheat_plain (黄淮平原)
    "#576e43", // 4 black_soil (东北黑土)
    "#4f8a60", // 5 basin_fertile (天府紫土盆地)
    "#356b48", // 6 forest_hills (东南烟雨丘陵)
    "#235e3e", // 7 tropical_rain (琼滇热带雨林)
    "#ad894e", // 8 loess_table (黄土塬梁)
    "#8c9958", // 9 steppe_grass (塞北草原)
    "#c29f64", // 10 desert_gobi (大漠戈壁)
    "#589b69", // 11 oasis (西域雪水绿洲)
    "#2f5442", // 12 boreal_taiga (兴安寒温针叶林)
    "#747062", // 13 plateau_tundra (青藏高寒草甸)
    "#cfd7df", // 14 snow_peaks (极高山雪峰)
  ];

  function lerpHexColor(c1, c2, t) {
    const u = Math.max(0, Math.min(1, t));
    const r1 = parseInt(c1.slice(1, 3), 16), g1 = parseInt(c1.slice(3, 5), 16), b1 = parseInt(c1.slice(5, 7), 16);
    const r2 = parseInt(c2.slice(1, 3), 16), g2 = parseInt(c2.slice(3, 5), 16), b2 = parseInt(c2.slice(5, 7), 16);
    const r = Math.round(r1 + (r2 - r1) * u);
    const g = Math.round(g1 + (g2 - g1) * u);
    const b = Math.round(b1 + (b2 - b1) * u);
    return `rgb(${r},${g},${b})`;
  }

  function multiStopRamp(stops, t) {
    const u = Math.max(0, Math.min(1, t));
    const scaled = u * (stops.length - 1);
    const idx = Math.min(stops.length - 2, Math.floor(scaled));
    return lerpHexColor(stops[idx], stops[idx + 1], scaled - idx);
  }

  const ELEV_STOPS = ["#2e7552", "#689c59", "#bfa35a", "#a97142", "#7d5547", "#8e8896", "#e4ebf2"];
  const GOLD_STOPS = ["#152230", "#27414e", "#5b6d49", "#b3923e", "#e4b949", "#fbe285"];
  const FOOD_STOPS = ["#1b242c", "#354b38", "#4f7c45", "#76ad4c", "#a7d45e", "#e3f388"];
  const SCI_STOPS = ["#131e2c", "#1c3b57", "#24668e", "#3198c7", "#6ad1f7", "#d4f5ff"];
  const PROD_STOPS = ["#181f28", "#3d332c", "#734c30", "#ae6b2e", "#e39539", "#ffd275"];
  const CUL_STOPS = ["#181929", "#36274d", "#633b7d", "#9953ab", "#cf7be0", "#f8c7ff"];

  const LENSES = [
    {
      id: "terrain",
      key: "1",
      name: "山河地貌",
      legendTitle: "中华地理生态区",
      legend: [
        ["#478559", "江南水乡"], ["#809954", "华北平原"], ["#576e43", "东北黑土"],
        ["#356b48", "东南丘陵"], ["#ad894e", "黄土高原"], ["#c29f64", "塔里木戈壁"],
        ["#747062", "青藏高寒"], ["#cfd7df", "昆仑喜马拉雅雪峰"], ["#2c8d9b", "南海珊瑚岛礁"]
      ],
    },
    {
      id: "elevation",
      key: "2",
      name: "三级阶梯",
      legendTitle: "中国地势三级阶梯 (SRTM)",
      legend: [
        ["#2e7552", "<200m 第三级平原"], ["#689c59", "200–800m 丘陵盆地"],
        ["#bfa35a", "800–2000m 第二级高原"], ["#a97142", "2000–3500m 高山"],
        ["#8e8896", "3500–4800m 第一级青藏"], ["#e4ebf2", ">4800m 极高山冰川"]
      ],
    },
    {
      id: "gdp",
      key: "3",
      name: "经济金币",
      legendTitle: "地级 GDP 密度与金币产出",
      legend: [
        ["#152230", "低密度边疆"], ["#5b6d49", "区域中心"], ["#b3923e", "制造业强市"],
        ["#e4b949", "万亿城市群"], ["#fbe285", "京沪深广港台核心极"]
      ],
    },
    {
      id: "pop",
      key: "4",
      name: "人口粮仓",
      legendTitle: "粮食丰度与胡焕庸线（黑河—腾冲）",
      legend: [
        ["#1b242c", "地广人稀 (<2粮)"], ["#4f7c45", "农牧交错带"],
        ["#76ad4c", "商品粮产区"], ["#e3f388", "高密沃野粮仓"], ["#ef6452", "胡焕庸线"]
      ],
    },
    {
      id: "science",
      key: "5",
      name: "科教双一流",
      legendTitle: "985 / 双一流高校与大科学装置",
      legend: [
        ["#131e2c", "基础区"], ["#24668e", "省会科教圈"], ["#3198c7", "双一流重镇"], ["#d4f5ff", "顶尖科创极核/天眼/航天港"]
      ],
    },
    {
      id: "production",
      key: "6",
      name: "工业能源",
      legendTitle: "现代制造集群与清洁/化石能源基地",
      legend: [
        ["#181f28", "生态保育区"], ["#734c30", "工业走廊"], ["#e39539", "重工/煤油气风光基地"], ["#ffd275", "世界级智造/三峡水电核"]
      ],
    },
    {
      id: "culture",
      key: "7",
      name: "文脉奇观",
      legendTitle: "历史文脉强度与 78 座中华奇观",
      legend: [
        ["#181929", "原野"], ["#633b7d", "历史名城"], ["#cf7be0", "古都文脉圈"], ["#f6cf57", "◆ 中华奇观 / 天下雄关"]
      ],
    },
    {
      id: "resources",
      key: "8",
      name: "战略物产",
      legendTitle: "37 大战略矿产、奢侈名物与丰产带",
      legend: [
        ["#e86f52", "战略资源（稀土/锂/油气/煤/晶圆）"],
        ["#f2c957", "奢侈物产（青花瓷/茗茶/丝绸/和田玉/名酒）"],
        ["#7ad365", "丰产加成（黑土/冬麦/鱼米/南繁）"]
      ],
    },
    {
      id: "corridors",
      key: "9",
      name: "高铁与丝路",
      legendTitle: "现代八纵八横高铁 vs 陆海丝绸之路与大运河",
      legend: [
        ["#4ee2ff", "八纵八横高铁网"], ["#f5a642", "陆上丝绸之路/茶马古道"],
        ["#3be09c", "海上丝绸之路(刺桐港/广州)"], ["#d287ff", "京杭与隋唐大运河"]
      ],
    },
  ];

  // Prebake fill colors for all 9 lenses x N hexes so lens switching is 0ms!
  const lensColors = {};
  for (const lens of LENSES) {
    const arr = new Array(N);
    for (let i = 0; i < N; i++) {
      const sea = (H.flags[i] & 1) !== 0;
      if (sea && lens.id !== "terrain" && lens.id !== "corridors") {
        arr[i] = "#0f2434";
        continue;
      }
      if (lens.id === "terrain") {
        let base = BIOME_PALETTE[H.biome[i]] || "#478559";
        if (!sea) {
          if (H.feat[i] === 4) base = "#266885";
          else if (H.feat[i] === 2) base = lerpHexColor(base, "#5d554b", 0.32);
          else if (H.feat[i] === 1) base = lerpHexColor(base, "#7a7052", 0.14);
        }
        arr[i] = base;
      } else if (lens.id === "elevation") {
        const ev = H.elev[i];
        let t = 0;
        if (ev <= 200) t = Math.max(0, (ev + 150) / 350) * 0.17;
        else if (ev <= 1000) t = 0.17 + ((ev - 200) / 800) * 0.20;
        else if (ev <= 2500) t = 0.37 + ((ev - 1000) / 1500) * 0.23;
        else if (ev <= 4300) t = 0.60 + ((ev - 2500) / 1800) * 0.24;
        else t = 0.84 + Math.min(1, (ev - 4300) / 1600) * 0.16;
        arr[i] = multiStopRamp(ELEV_STOPS, t);
      } else if (lens.id === "gdp") {
        const city = DATA.cities[H.city[i]];
        const gdpLog = Math.log10(Math.max(40, city ? city.gdp : 80)); // ~1.6 .. 4.73
        const u = (gdpLog - 1.7) / 2.95;
        const mix = u * 0.62 + (H.gold[i] / 14) * 0.38;
        arr[i] = multiStopRamp(GOLD_STOPS, mix);
      } else if (lens.id === "pop") {
        const city = DATA.cities[H.city[i]];
        const area = Math.max(1, city ? city.hex_count : 10);
        const dens = (city ? city.pop : 20) / area; // 万人 per hex
        const dNorm = Math.min(1, Math.log1p(dens) / Math.log1p(120));
        const mix = dNorm * 0.55 + (H.food[i] / 10) * 0.45;
        arr[i] = multiStopRamp(FOOD_STOPS, mix);
      } else if (lens.id === "science") {
        const city = DATA.cities[H.city[i]];
        const sScore = ((city ? city.sci : 40) - 35) / 65;
        const mix = Math.max(0, sScore) * 0.65 + (H.sci[i] / 11) * 0.35;
        arr[i] = multiStopRamp(SCI_STOPS, H.wonder[i] >= 0 ? Math.max(mix, 0.85) : mix);
      } else if (lens.id === "production") {
        const city = DATA.cities[H.city[i]];
        const pScore = ((city ? city.ind : 40) - 35) / 65;
        const mix = Math.max(0, pScore) * 0.52 + (H.prod[i] / 12) * 0.48;
        arr[i] = multiStopRamp(PROD_STOPS, mix);
      } else if (lens.id === "culture") {
        const prov = DATA.provinces[H.prov[i]];
        const pBonus = Math.min(0.45, (prov ? prov.wonders : 1) / 8);
        const mix = pBonus + (H.cul[i] / 12) * 0.65;
        arr[i] = H.wonder[i] >= 0 ? "#e8bd51" : multiStopRamp(CUL_STOPS, mix);
      } else if (lens.id === "resources") {
        const ri = H.res[i];
        if (ri >= 0) {
          const cat = DATA.resources[ri].cat;
          arr[i] = cat === "strategic" ? "#d95b43" : cat === "luxury" ? "#dfb244" : "#65b756";
        } else {
          arr[i] = lerpHexColor(BIOME_PALETTE[H.biome[i]], "#141d26", 0.72);
        }
      } else if (lens.id === "corridors") {
        if (sea) arr[i] = "#0b1c2a";
        else if (H.flags[i] & 8) arr[i] = "#1b3f54";      // HSR hex
        else if (H.flags[i] & 32) arr[i] = "#33294d";     // Grand Canal hex
        else if (H.flags[i] & 16) arr[i] = "#3d2f20";     // Silk Road hex
        else arr[i] = lerpHexColor(BIOME_PALETTE[H.biome[i]], "#101923", 0.80);
      }
    }
    lensColors[lens.id] = arr;
  }

  // Geographic Watermark Labels (in lon/lat -> Albers xy)
  const GEO_LABELS = [
    { text: "青 藏 高 原", lon: 88.2, lat: 33.2, size: 17, minS: 0.08, maxS: 0.48, rot: -0.05 },
    { text: "塔 里 木 盆 地", lon: 83.2, lat: 39.2, size: 13, minS: 0.10, maxS: 0.55, rot: -0.08 },
    { text: "准 噶 尔 盆 地", lon: 86.2, lat: 45.3, size: 11, minS: 0.14, maxS: 0.60, rot: -0.06 },
    { text: "内 蒙 古 高 原", lon: 111.5, lat: 43.4, size: 13, minS: 0.10, maxS: 0.50, rot: 0.06 },
    { text: "东 北 平 原", lon: 125.2, lat: 45.6, size: 13, minS: 0.11, maxS: 0.55, rot: 0.15 },
    { text: "黄 土 高 原", lon: 108.6, lat: 36.8, size: 12, minS: 0.13, maxS: 0.60, rot: 0.02 },
    { text: "华 北 平 原", lon: 115.6, lat: 36.4, size: 12, minS: 0.13, maxS: 0.60, rot: 0.04 },
    { text: "四 川 盆 地", lon: 105.4, lat: 30.3, size: 12, minS: 0.13, maxS: 0.62, rot: 0.0 },
    { text: "江 南 水 乡", lon: 119.5, lat: 30.9, size: 11, minS: 0.16, maxS: 0.72, rot: 0.06 },
    { text: "云 贵 高 原", lon: 103.8, lat: 25.8, size: 12, minS: 0.13, maxS: 0.58, rot: 0.0 },
    { text: "秦 岭", lon: 108.2, lat: 33.8, size: 11, minS: 0.18, maxS: 0.90, rot: 0.02 },
    { text: "东 海", lon: 124.2, lat: 28.6, size: 14, minS: 0.08, maxS: 0.65, rot: 0.12, sea: true },
    { text: "台 湾 海 峡", lon: 119.5, lat: 24.4, size: 11, minS: 0.15, maxS: 0.95, rot: -0.45, sea: true },
    { text: "南 海", lon: 114.2, lat: 13.6, size: 16, minS: 0.08, maxS: 0.75, rot: 0.0, sea: true },
  ].map((g) => {
    const [x, y] = lonLatToXY(g.lon, g.lat);
    return { ...g, x, y };
  });

  // Always-clear Maritime & Archipelagic Sovereignty Callouts
  const SOVEREIGNTY_LABELS = [
    { name: "钓鱼岛", lon: 123.475, lat: 25.746, minS: 0.11 },
    { name: "东沙群岛", lon: 116.725, lat: 20.701, minS: 0.11 },
    { name: "西沙群岛", lon: 112.338, lat: 16.835, minS: 0.09 },
    { name: "中沙·黄岩岛", lon: 117.758, lat: 15.145, minS: 0.10 },
    { name: "南沙群岛", lon: 114.062, lat: 10.35, minS: 0.09 },
    { name: "曾母暗沙", lon: 112.275, lat: 3.967, minS: 0.09 },
  ].map((s) => {
    const [x, y] = lonLatToXY(s.lon, s.lat);
    return { ...s, x, y };
  });

  // Hu Huanyong Line (黑河 127.53E, 50.24N -> 腾冲 98.49E, 25.02N)
  const HU_LINE = [lonLatToXY(127.53, 50.24), lonLatToXY(98.49, 25.02)];

  // ========================================================================
  // Application State & Camera
  // ========================================================================
  const state = {
    lens: "terrain",
    showWonders: true,
    showResources: true,
    showBorders: true,
    showLabels: true,
    hoverHid: -1,
    selectedHid: -1,
    drawerOpen: false,
    drawerTab: "provinces",
    drawerSort: "gdp",
  };

  const bounds = DATA.meta.bounds_xy; // [xmin, ymin, xmax, ymax]
  const cam = {
    x: 220,
    y: -340,
    scale: 0.17, // px per km
    minScale: 0.05,
    maxScale: 3.8,
    anim: null,
  };

  const PRESETS = {
    // Overview framing: fits Mohe (53.5N) down to Nansha / Hainan cleanly on desktop
    all: { lon: 106.5, lat: 33.2, scale: null }, // dynamic fit
    scs: { lon: 113.6, lat: 12.8, scale: 0.38 },
    tw: { lon: 120.8, lat: 24.4, scale: 0.88 },
    yrd: { lon: 120.1, lat: 31.3, scale: 1.08 },
    gba: { lon: 113.6, lat: 22.8, scale: 1.25 },
    jjj: { lon: 116.5, lat: 39.3, scale: 1.02 },
    cy: { lon: 105.2, lat: 30.3, scale: 0.96 },
    hexi: { lon: 97.6, lat: 39.6, scale: 0.78 },
  };

  const canvas = document.getElementById("map-canvas");
  const ctx = canvas.getContext("2d", { alpha: false });
  const miniCanvas = document.getElementById("minimap-canvas");
  const miniCtx = miniCanvas.getContext("2d");

  let viewW = window.innerWidth;
  let viewH = window.innerHeight - 54;
  let dpr = Math.min(2, window.devicePixelRatio || 1);
  let needsRender = true;

  function computeOverviewCamera() {
    const isMobile = viewW <= 768;
    const [x0, y0] = lonLatToXY(73.8, isMobile ? 12.5 : 14.8);
    const [x1, y1] = lonLatToXY(134.8, 53.6);
    const spanX = Math.abs(x1 - x0) + (isMobile ? 180 : 500);
    const spanY = Math.abs(y1 - y0) + (isMobile ? 420 : 560);
    const s = Math.min(viewW / spanX, viewH / spanY);
    return {
      x: (x0 + x1) * 0.5 + (isMobile ? 25 : 120),
      y: (y0 + y1) * 0.5 - (isMobile ? 90 : 135),
      scale: Math.max(cam.minScale, Math.min(0.45, s)),
    };
  }

  function resizeCanvas() {
    const topbar = document.getElementById("topbar");
    const stage = document.getElementById("stage");
    if (topbar && stage) {
      stage.style.top = topbar.offsetHeight + "px";
    }
    dpr = Math.min(2, window.devicePixelRatio || 1);
    viewW = stage ? stage.clientWidth : window.innerWidth;
    viewH = stage ? stage.clientHeight : window.innerHeight - 54;
    canvas.width = Math.round(viewW * dpr);
    canvas.height = Math.round(viewH * dpr);
    const mRect = miniCanvas.getBoundingClientRect();
    const mw = mRect.width > 20 ? mRect.width : 208;
    const mh = mRect.height > 20 ? mRect.height : 162;
    miniCanvas.width = Math.round(mw * dpr);
    miniCanvas.height = Math.round(mh * dpr);
    needsRender = true;
  }

  function flyToXY(tx, ty, tScale, durationMs = 520) {
    const startX = cam.x, startY = cam.y, startS = cam.scale;
    const endS = Math.max(cam.minScale, Math.min(cam.maxScale, tScale));
    if (durationMs <= 0) {
      cam.x = tx; cam.y = ty; cam.scale = endS; cam.anim = null;
      needsRender = true;
      return;
    }
    cam.anim = {
      t0: performance.now(),
      dur: durationMs,
      x0: startX, y0: startY, s0: startS,
      x1: tx, y1: ty, s1: endS,
    };
    needsRender = true;
  }

  function flyToPreset(key, instant = false) {
    document.querySelectorAll(".jump-chip").forEach((b) => b.classList.toggle("active", b.dataset.jump === key));
    if (key === "all") {
      const ov = computeOverviewCamera();
      flyToXY(ov.x, ov.y, ov.scale, instant ? 0 : 520);
      return;
    }
    const p = PRESETS[key];
    if (!p) return;
    const [tx, ty] = lonLatToXY(p.lon, p.lat);
    flyToXY(tx, ty, p.scale, instant ? 0 : 560);
  }

  function selectAndFocusHex(hid, targetScale = 1.45, instant = false) {
    if (hid < 0 || hid >= N) return;
    state.selectedHid = hid;
    renderInspectCard(hid);
    const s = Math.max(cam.scale, targetScale);
    const isMobile = viewW <= 768;
    const tx = isMobile ? hx[hid] : hx[hid] + 140 / s;
    const ty = isMobile ? hy[hid] - (viewH * 0.22) / s : hy[hid];
    flyToXY(tx, ty, s, instant ? 0 : 540);
  }

  // ========================================================================
  // 60fps Canvas Renderer (Multi-LOD Gold-and-Ink Strategy Map)
  // ========================================================================
  function worldToScreen(wx, wy) {
    return [
      viewW * 0.5 + (wx - cam.x) * cam.scale,
      viewH * 0.5 - (wy - cam.y) * cam.scale,
    ];
  }

  function screenToWorld(sx, sy) {
    return [
      cam.x + (sx - viewW * 0.5) / cam.scale,
      cam.y - (sy - viewH * 0.5) / cam.scale,
    ];
  }

  function traceHex(c, sx, sy, rPx) {
    c.moveTo(sx + rPx * HEX_COS[0], sy - rPx * HEX_SIN[0]);
    for (let k = 1; k < 6; k++) {
      c.lineTo(sx + rPx * HEX_COS[k], sy - rPx * HEX_SIN[k]);
    }
    c.closePath();
  }

  function drawGraticule(c) {
    c.save();
    c.strokeStyle = "rgba(212, 175, 99, 0.055)";
    c.lineWidth = 1;
    for (let lon = 75; lon <= 135; lon += 10) {
      c.beginPath();
      for (let lat = 4; lat <= 54; lat += 2) {
        const [x, y] = lonLatToXY(lon, lat);
        const [sx, sy] = worldToScreen(x, y);
        if (lat === 4) c.moveTo(sx, sy);
        else c.lineTo(sx, sy);
      }
      c.stroke();
    }
    for (let lat = 10; lat <= 50; lat += 10) {
      c.beginPath();
      for (let lon = 72; lon <= 136; lon += 2) {
        const [x, y] = lonLatToXY(lon, lat);
        const [sx, sy] = worldToScreen(x, y);
        if (lon === 72) c.moveTo(sx, sy);
        else c.lineTo(sx, sy);
      }
      c.stroke();
    }
    // Tropic of Cancer (23.44N 北回归线)
    c.strokeStyle = "rgba(212, 175, 99, 0.11)";
    c.setLineDash([5, 6]);
    c.beginPath();
    for (let lon = 97; lon <= 123; lon += 1) {
      const [x, y] = lonLatToXY(lon, 23.44);
      const [sx, sy] = worldToScreen(x, y);
      if (lon === 97) c.moveTo(sx, sy);
      else c.lineTo(sx, sy);
    }
    c.stroke();
    c.restore();
  }

  function drawHexRelief(c, i, sx, sy, rPx) {
    const feat = H.feat[i];
    const biome = H.biome[i];
    if (feat === 3 || biome === 14) {
      // Snow-capped high peak
      const h = rPx * 0.56;
      c.fillStyle = "rgba(38, 44, 54, 0.58)";
      c.beginPath();
      c.moveTo(sx - rPx * 0.48, sy + h * 0.45);
      c.lineTo(sx - rPx * 0.06, sy - h * 0.68);
      c.lineTo(sx + rPx * 0.46, sy + h * 0.45);
      c.closePath();
      c.fill();
      c.fillStyle = "rgba(246, 250, 255, 0.90)";
      c.beginPath();
      c.moveTo(sx - rPx * 0.06, sy - h * 0.68);
      c.lineTo(sx - rPx * 0.23, sy - h * 0.22);
      c.lineTo(sx - rPx * 0.05, sy - h * 0.30);
      c.lineTo(sx + rPx * 0.13, sy - h * 0.20);
      c.closePath();
      c.fill();
    } else if (feat === 2) {
      // Mountain twin ridges
      const h = rPx * 0.46;
      c.strokeStyle = "rgba(28, 35, 30, 0.55)";
      c.lineWidth = Math.max(1, rPx * 0.09);
      c.beginPath();
      c.moveTo(sx - rPx * 0.44, sy + h * 0.38);
      c.lineTo(sx - rPx * 0.12, sy - h * 0.45);
      c.lineTo(sx + rPx * 0.18, sy + h * 0.32);
      c.moveTo(sx - rPx * 0.02, sy + h * 0.36);
      c.lineTo(sx + rPx * 0.24, sy - h * 0.30);
      c.lineTo(sx + rPx * 0.48, sy + h * 0.38);
      c.stroke();
    } else if (feat === 1 && rPx >= 6.5) {
      // Rolling hills arc
      c.strokeStyle = "rgba(34, 42, 30, 0.38)";
      c.lineWidth = Math.max(1, rPx * 0.07);
      c.beginPath();
      c.arc(sx, sy + rPx * 0.22, rPx * 0.34, Math.PI * 1.15, Math.PI * 1.85);
      c.stroke();
    } else if (biome === 10 && rPx >= 7.5) {
      // Desert dune ripple
      c.strokeStyle = "rgba(138, 98, 42, 0.42)";
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(sx - rPx * 0.34, sy + rPx * 0.06);
      c.quadraticCurveTo(sx, sy - rPx * 0.14, sx + rPx * 0.34, sy + rPx * 0.08);
      c.stroke();
    } else if (biome === 1 && rPx >= 2.4 && rPx < 9.5) {
      // Coral island luminous gold-jade beacon at overview/regional zooms
      c.strokeStyle = "rgba(244, 219, 148, 0.85)";
      c.lineWidth = 1.3;
      c.beginPath();
      c.arc(sx, sy, Math.max(2.6, rPx * 0.52), 0, Math.PI * 2);
      c.stroke();
    } else if (biome === 1 && rPx >= 9.5) {
      // Subtle reef atoll ring at close zoom
      c.strokeStyle = "rgba(182, 245, 238, 0.45)";
      c.lineWidth = 1.2;
      c.beginPath();
      c.arc(sx, sy, rPx * 0.32, 0, Math.PI * 2);
      c.stroke();
    }
  }

  function drawPolylines(c, lines, strokeStyle, lineWidth, dash = null) {
    c.save();
    c.strokeStyle = strokeStyle;
    c.lineWidth = lineWidth;
    c.lineJoin = "round";
    c.lineCap = "round";
    if (dash) c.setLineDash(dash);
    c.beginPath();
    for (let li = 0; li < lines.length; li++) {
      const pts = lines[li].pts || lines[li];
      if (!pts || pts.length < 2) continue;
      const [sx0, sy0] = worldToScreen(pts[0][0], pts[0][1]);
      c.moveTo(sx0, sy0);
      for (let k = 1; k < pts.length; k++) {
        const [sx, sy] = worldToScreen(pts[k][0], pts[k][1]);
        c.lineTo(sx, sy);
      }
    }
    c.stroke();
    c.restore();
  }

  function renderMainMap() {
    ctx.save();
    ctx.scale(dpr, dpr);

    // 1. Deep Cartographic Sea Background
    const bgGrad = ctx.createRadialGradient(
      viewW * 0.52, viewH * 0.46, 60,
      viewW * 0.52, viewH * 0.46, Math.max(viewW, viewH) * 0.82
    );
    bgGrad.addColorStop(0, "#102334");
    bgGrad.addColorStop(0.65, "#0b1824");
    bgGrad.addColorStop(1, "#071018");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, viewW, viewH);

    drawGraticule(ctx);

    const rPx = HEX_R_KM * cam.scale;
    const padKm = HEX_R_KM * 2.2;
    const [wxMin, wyMax] = screenToWorld(0, 0);
    const [wxMax, wyMin] = screenToWorld(viewW, viewH);
    const xLo = wxMin - padKm, xHi = wxMax + padKm;
    const yLo = wyMin - padKm, yHi = wyMax + padKm;

    const palette = lensColors[state.lens] || lensColors.terrain;
    const drawStroke = rPx >= 3.4;
    const drawRelief = (state.lens === "terrain" || state.lens === "elevation") && rPx >= 4.2;
    const drawHexYields = rPx >= 21;

    // 2. Visible Hex Tiles Pass
    const visibleHids = [];
    const drawR = rPx < 3.4 ? rPx + 0.35 : rPx - 0.25;

    ctx.lineWidth = rPx >= 9 ? 0.9 : 0.45;
    ctx.strokeStyle = state.lens === "corridors"
      ? "rgba(95, 145, 180, 0.16)"
      : "rgba(12, 20, 28, 0.38)";

    for (let i = 0; i < N; i++) {
      const wx = hx[i], wy = hy[i];
      if (wx < xLo || wx > xHi || wy < yLo || wy > yHi) continue;
      visibleHids.push(i);
      const sx = viewW * 0.5 + (wx - cam.x) * cam.scale;
      const sy = viewH * 0.5 - (wy - cam.y) * cam.scale;

      ctx.fillStyle = palette[i];
      ctx.beginPath();
      traceHex(ctx, sx, sy, drawR);
      ctx.fill();
      if (drawStroke) ctx.stroke();

      if (drawRelief || H.biome[i] === 1) {
        drawHexRelief(ctx, i, sx, sy, rPx);
      }
    }

    // 3. Rivers & Lakes Pass
    const majorRivers = [];
    const minorRivers = [];
    for (const rv of DATA.vectors.rivers) {
      if (rv.major) majorRivers.push(rv);
      else if (rPx >= 4.8) minorRivers.push(rv);
    }
    const riverAlpha = state.lens === "terrain" || state.lens === "pop" ? 0.88 : 0.42;
    if (minorRivers.length) {
      drawPolylines(ctx, minorRivers, `rgba(68, 168, 196, ${riverAlpha * 0.65})`, Math.max(0.8, rPx * 0.10));
    }
    drawPolylines(ctx, majorRivers, `rgba(82, 198, 224, ${riverAlpha})`, Math.max(1.35, Math.min(4.2, rPx * 0.19)));

    // 4. Provincial Borders & Ten-Dash Line Pass
    if (state.showBorders) {
      const provRings = [];
      for (const p of DATA.vectors.provinces) {
        for (const ring of p.rings) provRings.push(ring);
      }
      drawPolylines(ctx, provRings, "rgba(232, 198, 126, 0.34)", Math.max(0.8, Math.min(2.0, rPx * 0.08)));
      // Official South China Sea Ten-Dash Line (南海诸岛十段线)
      drawPolylines(ctx, DATA.vectors.ten_dash, "rgba(242, 198, 114, 0.88)", 2.1, [8, 5]);
    }

    // 5. Hu Huanyong Line on Population & Food Lens
    if (state.lens === "pop") {
      const [h0x, h0y] = worldToScreen(HU_LINE[0][0], HU_LINE[0][1]);
      const [h1x, h1y] = worldToScreen(HU_LINE[1][0], HU_LINE[1][1]);
      ctx.save();
      ctx.strokeStyle = "rgba(245, 98, 78, 0.92)";
      ctx.lineWidth = 2.4;
      ctx.setLineDash([9, 5]);
      ctx.beginPath();
      ctx.moveTo(h0x, h0y);
      ctx.lineTo(h1x, h1y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#ffd6c9";
      ctx.font = `600 12px ${getComputedStyle(document.body).fontFamily}`;
      const mx = (h0x + h1x) * 0.5, my = (h0y + h1y) * 0.5;
      ctx.fillText("胡焕庸线（黑河—腾冲 · 东南94%人口）", mx + 10, my + 4);
      ctx.restore();
    }

    // 6. HSR 8x8 & Ancient Silk Road / Grand Canal Corridors Pass
    if (state.lens === "corridors" || rPx >= 11) {
      const isCorrLens = state.lens === "corridors";
      const silkLand = DATA.vectors.historic_routes.filter((r) => r.kind === "silk_land");
      const silkSea = DATA.vectors.historic_routes.filter((r) => r.kind === "silk_sea");
      const canals = DATA.vectors.historic_routes.filter((r) => r.kind === "canal");

      drawPolylines(ctx, silkSea, isCorrLens ? "rgba(59, 224, 156, 0.90)" : "rgba(59, 224, 156, 0.35)", isCorrLens ? 2.5 : 1.4, [7, 5]);
      drawPolylines(ctx, silkLand, isCorrLens ? "rgba(245, 166, 66, 0.92)" : "rgba(245, 166, 66, 0.35)", isCorrLens ? 2.5 : 1.4, [6, 4]);
      drawPolylines(ctx, canals, isCorrLens ? "rgba(210, 135, 255, 0.95)" : "rgba(210, 135, 255, 0.45)", isCorrLens ? 2.8 : 1.6);
      drawPolylines(ctx, DATA.vectors.hsr, isCorrLens ? "rgba(78, 226, 255, 0.92)" : "rgba(78, 226, 255, 0.32)", isCorrLens ? 2.1 : 1.2);
    }

    // 7. Close-Zoom Per-Hex Civ VI Yield Pips (zero overlap spacing)
    if (drawHexYields) {
      ctx.font = "700 9.5px -apple-system, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const maxPips = rPx >= 34 ? 5 : rPx >= 26 ? 3 : 2;
      for (let idx = 0; idx < visibleHids.length; idx++) {
        const i = visibleHids[idx];
        if (H.flags[i] & 1) continue;
        const sx = viewW * 0.5 + (hx[i] - cam.x) * cam.scale;
        const sy = viewH * 0.5 - (hy[i] - cam.y) * cam.scale;
        let vals = [
          [H.food[i], "#7ad365"],
          [H.prod[i], "#f09d43"],
          [H.gold[i], "#f6cf57"],
          [H.sci[i], "#58c4f6"],
          [H.cul[i], "#d184f5"],
        ].filter((v) => v[0] > 0);
        if (vals.length > maxPips) {
          vals.sort((a, b) => b[0] - a[0]);
          vals = vals.slice(0, maxPips);
        }
        const step = 12.6;
        const startX = sx - ((vals.length - 1) * step) * 0.5;
        const py = sy + rPx * 0.42;
        for (let k = 0; k < vals.length; k++) {
          const px = startX + k * step;
          ctx.fillStyle = "rgba(9, 15, 22, 0.84)";
          ctx.beginPath();
          ctx.arc(px, py, 5.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = vals[k][1];
          ctx.fillText(String(vals[k][0]), px, py + 0.5);
        }
      }
    }

    // 8. Resource Badges Pass
    if (state.showResources && (state.lens === "resources" || rPx >= 6.8)) {
      const showAllDeposits = state.lens === "resources" || rPx >= 11;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (showAllDeposits) {
        for (let idx = 0; idx < visibleHids.length; idx++) {
          const i = visibleHids[idx];
          const ri = H.res[i];
          if (ri < 0) continue;
          const res = DATA.resources[ri];
          const sx = viewW * 0.5 + (hx[i] - cam.x) * cam.scale;
          const sy = viewH * 0.5 - (hy[i] - cam.y) * cam.scale;
          const rad = Math.max(6.5, Math.min(12, rPx * 0.42));
          ctx.fillStyle = "rgba(12, 20, 30, 0.88)";
          ctx.strokeStyle = res.cat === "strategic" ? "#ff7a5c" : res.cat === "luxury" ? "#f5cf64" : "#7ad365";
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(sx, sy - (drawHexYields ? 4 : 0), rad, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.font = `${Math.round(rad * 1.1)}px sans-serif`;
          ctx.fillStyle = "#fff";
          ctx.fillText(res.icon, sx, sy - (drawHexYields ? 3.5 : -0.5));
        }
      } else {
        for (const res of DATA.resources) {
          const i = res.hid;
          const [sx, sy] = worldToScreen(hx[i], hy[i]);
          if (sx < -20 || sx > viewW + 20 || sy < -20 || sy > viewH + 20) continue;
          ctx.fillStyle = "rgba(12, 20, 30, 0.86)";
          ctx.strokeStyle = "#f2d27a";
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(sx, sy, 7.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.font = "9px sans-serif";
          ctx.fillText(res.icon, sx, sy + 0.5);
        }
      }
    }

    // 9. Wonders & Historic Strategic Passes Pass
    if (state.showWonders) {
      // Strategic Passes (天下雄关 — crimson gate shield)
      if (rPx >= 4.0 || state.lens === "culture" || state.lens === "corridors") {
        for (const sp of DATA.passes) {
          const [sx, sy] = worldToScreen(sp.x, sp.y);
          if (sx < -30 || sx > viewW + 30 || sy < -30 || sy > viewH + 30) continue;
          const sz = Math.max(5.5, Math.min(10, rPx * 0.45));
          ctx.fillStyle = "#9e2f25";
          ctx.strokeStyle = "#f3d48c";
          ctx.lineWidth = 1.3;
          ctx.fillRect(sx - sz, sy - sz * 0.85, sz * 2, sz * 1.7);
          ctx.strokeRect(sx - sz, sy - sz * 0.85, sz * 2, sz * 1.7);
          if (rPx >= 5.5) {
            ctx.fillStyle = "#fbf0d8";
            ctx.font = "700 9px serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText("关", sx, sy + 0.5);
          }
          if (rPx >= 8.5 || state.lens === "corridors") {
            ctx.fillStyle = "#f5d796";
            ctx.font = "600 10.5px sans-serif";
            ctx.textAlign = "center";
            ctx.fillText(sp.name, sx, sy - sz - 5);
          }
        }
      }

      // 78 Chinese Wonders (Golden Civ Diamond Medallions)
      for (const w of DATA.wonders) {
        const [sx, sy] = worldToScreen(w.x, w.y);
        if (sx < -30 || sx > viewW + 30 || sy < -30 || sy > viewH + 30) continue;
        const d = state.lens === "culture" ? 6.5 : Math.max(4.0, Math.min(9.5, rPx * 0.42));
        ctx.save();
        ctx.translate(sx, sy);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = w.cat === "modern" ? "#4ec9f5" : w.cat === "natural" ? "#5ed48c" : "#f5c851";
        ctx.strokeStyle = "#121a24";
        ctx.lineWidth = 1.3;
        ctx.fillRect(-d * 0.65, -d * 0.65, d * 1.3, d * 1.3);
        ctx.strokeRect(-d * 0.65, -d * 0.65, d * 1.3, d * 1.3);
        ctx.restore();

        if (rPx >= 10.5 || (state.lens === "culture" && rPx >= 5.2)) {
          ctx.font = "600 10.5px serif";
          ctx.textAlign = "center";
          ctx.fillStyle = "rgba(9, 15, 22, 0.82)";
          ctx.fillText(w.name.split("（")[0], sx + 1, sy + d + 10);
          ctx.fillStyle = "#fce29c";
          ctx.fillText(w.name.split("（")[0], sx, sy + d + 9);
        }
      }
    }

    // 10. Geographic Watermarks & Island Sovereignty Labels
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const g of GEO_LABELS) {
      if (cam.scale < g.minS || cam.scale > g.maxS) continue;
      const [sx, sy] = worldToScreen(g.x, g.y);
      if (sx < -80 || sx > viewW + 80 || sy < -40 || sy > viewH + 40) continue;
      ctx.save();
      ctx.translate(sx, sy);
      if (g.rot) ctx.rotate(g.rot);
      ctx.font = `700 ${g.size}px "Songti SC", "STSong", Georgia, serif`;
      ctx.fillStyle = g.sea ? "rgba(148, 198, 226, 0.24)" : "rgba(242, 222, 178, 0.19)";
      ctx.fillText(g.text, 0, 0);
      ctx.restore();
    }

    for (const s of SOVEREIGNTY_LABELS) {
      if (cam.scale < s.minS) continue;
      const [sx, sy] = worldToScreen(s.x, s.y);
      if (sx < -50 || sx > viewW + 50 || sy < -30 || sy > viewH + 30) continue;
      ctx.font = `600 10.5px -apple-system, "PingFang SC", sans-serif`;
      ctx.fillStyle = "rgba(8, 16, 24, 0.85)";
      ctx.fillText(s.name, sx + 1, sy + 13);
      ctx.fillStyle = "#9fe3ec";
      ctx.fillText(s.name, sx, sy + 12);
    }
    ctx.restore();

    // 11. Collision-Culled Civ VI City Banners Pass (Capitals prioritized at overview)
    if (state.showLabels) {
      const placedBoxes = [];
      ctx.textBaseline = "middle";
      const orderedCities = [...DATA.cities].sort((a, b) => (b.capital - a.capital) || (b.gdp - a.gdp));

      for (let ci = 0; ci < orderedCities.length; ci++) {
        const city = orderedCities[ci];
        // Progressive LOD filtering
        const isMajor = city.capital > 0 || city.gdp >= 12000 || city.adcode === "460300";
        const isMid = city.gdp >= 4200;
        if (!isMajor && cam.scale < 0.28) continue;
        if (!isMajor && !isMid && cam.scale < 0.52) continue;

        const [sx, sy] = worldToScreen(city.x, city.y);
        if (sx < -60 || sx > viewW + 60 || sy < -30 || sy > viewH + 30) continue;

        const label = city.short;
        const isCap = city.capital > 0;
        const fontSize = city.capital === 2 ? 12.5 : isCap ? 11.5 : rPx >= 11 ? 11 : 10;
        ctx.font = `${isCap ? 700 : 600} ${fontSize}px -apple-system, "PingFang SC", sans-serif`;
        const textW = ctx.measureText(label).width;
        const popW = rPx >= 5.5 ? 20 : 0;
        const capW = isCap ? 12 : 0;
        const boxW = textW + popW + capW + 14;
        const boxH = rPx >= 5.5 ? 19 : 16;
        const bx = sx - boxW * 0.5;
        const by = sy - rPx * 0.65 - boxH * 0.5 - 3;

        // Overlap culling
        let collides = false;
        for (let b = 0; b < placedBoxes.length; b++) {
          const pb = placedBoxes[b];
          if (bx < pb[2] + 5 && bx + boxW + 5 > pb[0] && by < pb[3] + 4 && by + boxH + 4 > pb[1]) {
            collides = true;
            break;
          }
        }
        if (collides) continue;
        placedBoxes.push([bx, by, bx + boxW, by + boxH]);

        // City dot on hex center
        ctx.fillStyle = city.capital === 2 ? "#e85342" : isCap ? "#f2cf75" : "#d8d0be";
        ctx.beginPath();
        ctx.arc(sx, sy, isCap ? 3.2 : 2.2, 0, Math.PI * 2);
        ctx.fill();

        // Civ VI Banner Pill
        ctx.fillStyle = city.capital === 2
          ? "rgba(138, 32, 24, 0.92)"
          : isCap
          ? "rgba(18, 30, 44, 0.92)"
          : "rgba(13, 22, 32, 0.84)";
        ctx.strokeStyle = city.capital === 2
          ? "#f7d78a"
          : isCap
          ? "rgba(226, 188, 108, 0.82)"
          : "rgba(195, 172, 122, 0.42)";
        ctx.lineWidth = isCap ? 1.2 : 0.85;

        const rad = boxH * 0.48;
        ctx.beginPath();
        ctx.roundRect(bx, by, boxW, boxH, rad);
        ctx.fill();
        ctx.stroke();

        let cursorX = bx + 6;
        const midY = by + boxH * 0.5 + 0.5;

        // Citizen count circle (Civ style)
        if (popW > 0) {
          ctx.fillStyle = "rgba(42, 118, 102, 0.92)";
          ctx.beginPath();
          ctx.arc(cursorX + 6.5, by + boxH * 0.5, 6.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#f7f3e6";
          ctx.font = "700 9px -apple-system, sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(String(city.civ_pop), cursorX + 6.5, midY);
          cursorX += 17;
        }

        if (isCap) {
          ctx.fillStyle = city.capital === 2 ? "#ffe28a" : "#f0c869";
          ctx.font = "10px sans-serif";
          ctx.textAlign = "left";
          ctx.fillText("★", cursorX, midY);
          cursorX += 11;
        }

        ctx.fillStyle = isCap ? "#fbf1d8" : "#e8dfc9";
        ctx.font = `${isCap ? 700 : 600} ${fontSize}px -apple-system, "PingFang SC", sans-serif`;
        ctx.textAlign = "left";
        ctx.fillText(label, cursorX, midY);
      }
    }

    // 12. Hover & Selected Hex Highlight Rings
    if (state.hoverHid >= 0) {
      const i = state.hoverHid;
      const [sx, sy] = worldToScreen(hx[i], hy[i]);
      ctx.strokeStyle = "rgba(255, 236, 179, 0.88)";
      ctx.lineWidth = Math.max(1.6, rPx * 0.14);
      ctx.beginPath();
      traceHex(ctx, sx, sy, rPx + 0.6);
      ctx.stroke();
    }

    if (state.selectedHid >= 0) {
      const i = state.selectedHid;
      const [sx, sy] = worldToScreen(hx[i], hy[i]);
      ctx.strokeStyle = "#53f2c7";
      ctx.lineWidth = Math.max(2.2, rPx * 0.18);
      ctx.beginPath();
      traceHex(ctx, sx, sy, rPx + 1.2);
      ctx.stroke();
    }

    ctx.restore();
    renderMinimap();
  }

  // ========================================================================
  // Full-Realm + South China Sea Cartographic Minimap
  // ========================================================================
  const MINI_W = 208, MINI_H = 162;
  const [mx0, my0] = [bounds[0] - 120, bounds[1] - 120];
  const [mx1, my1] = [bounds[2] + 120, bounds[3] + 120];
  const miniScale = Math.min(MINI_W / (mx1 - mx0), MINI_H / (my1 - my0));
  const miniOffX = (MINI_W - (mx1 - mx0) * miniScale) * 0.5;
  const miniOffY = (MINI_H - (my1 - my0) * miniScale) * 0.5;

  function worldToMini(wx, wy) {
    return [
      miniOffX + (wx - mx0) * miniScale,
      MINI_H - (miniOffY + (wy - my0) * miniScale),
    ];
  }

  function miniToWorld(px, py) {
    return [
      mx0 + (px - miniOffX) / miniScale,
      my0 + (MINI_H - py - miniOffY) / miniScale,
    ];
  }

  function renderMinimap() {
    const cssW = miniCanvas.width / dpr;
    const cssH = miniCanvas.height / dpr;
    miniCtx.save();
    miniCtx.scale((dpr * cssW) / MINI_W, (dpr * cssH) / MINI_H);
    miniCtx.fillStyle = "#07121c";
    miniCtx.fillRect(0, 0, MINI_W, MINI_H);

    const pal = lensColors[state.lens] || lensColors.terrain;
    // Draw every 2nd hex + all island hexes for crisp 0.3ms minimap render
    for (let i = 0; i < N; i += 2) {
      const [px, py] = worldToMini(hx[i], hy[i]);
      miniCtx.fillStyle = pal[i];
      miniCtx.fillRect(px - 0.9, py - 0.9, 1.9, 1.9);
    }
    // Always highlight island & reef hexes (Taiwan, Diaoyu, Hainan, Dongsha, Xisha, Zhongsha, Nansha) brightly on minimap!
    for (let i = 0; i < N; i++) {
      if (H.biome[i] === 1) {
        const [px, py] = worldToMini(hx[i], hy[i]);
        miniCtx.fillStyle = "#5ee0d4";
        miniCtx.fillRect(px - 1.4, py - 1.4, 2.8, 2.8);
      }
    }

    // Ten-Dash Line on minimap
    miniCtx.strokeStyle = "rgba(242, 202, 118, 0.85)";
    miniCtx.lineWidth = 1.0;
    miniCtx.beginPath();
    for (const seg of DATA.vectors.ten_dash) {
      if (!seg.length) continue;
      const [p0x, p0y] = worldToMini(seg[0][0], seg[0][1]);
      miniCtx.moveTo(p0x, p0y);
      for (let k = 1; k < seg.length; k++) {
        const [px, py] = worldToMini(seg[k][0], seg[k][1]);
        miniCtx.lineTo(px, py);
      }
    }
    miniCtx.stroke();

    // Current viewport rectangle
    const [vx0, vy1] = screenToWorld(0, 0);
    const [vx1, vy0] = screenToWorld(viewW, viewH);
    const [rx0, ry0] = worldToMini(vx0, vy1);
    const [rx1, ry1] = worldToMini(vx1, vy0);
    miniCtx.strokeStyle = "#f5d782";
    miniCtx.lineWidth = 1.3;
    miniCtx.strokeRect(
      Math.max(1, rx0),
      Math.max(1, ry0),
      Math.min(MINI_W - 2, Math.max(8, rx1 - rx0)),
      Math.min(MINI_H - 2, Math.max(6, ry1 - ry0))
    );
    miniCtx.restore();

    const [clon, clat] = xyToLonLat(cam.x, cam.y);
    document.getElementById("coords-readout").textContent =
      `北纬 ${clat.toFixed(1)}° · 东经 ${clon.toFixed(1)}° · 缩放 ${(cam.scale / 0.17).toFixed(1)}x`;
  }

  // ========================================================================
  // UI Panels: National Yields, Lenses, Tooltip, Inspect Card, Search, Leaderboard
  // ========================================================================
  function fmtNum(n) {
    if (n >= 10000) return (n / 10000).toFixed(1) + "万";
    return n.toLocaleString("zh-CN");
  }

  function initTopYieldsAndLenses() {
    const ny = document.getElementById("national-yields");
    const items = [
      ["粮食", totalFood, "var(--y-food)"],
      ["生产", totalProd, "var(--y-prod)"],
      ["金币", totalGold, "var(--y-gold)"],
      ["科技", totalSci, "var(--y-sci)"],
      ["文化", totalCul, "var(--y-cul)"],
    ];
    ny.innerHTML =
      `<span style="color:var(--gold-bright);font-weight:700;font-size:11.5px;">九州总产出</span>` +
      items
        .map(
          ([lbl, val, col]) =>
            `<span class="ny-pill"><span class="ny-dot" style="background:${col}"></span><span style="color:${col}">${fmtNum(val)}</span><span style="color:var(--text-dim);font-weight:400">${lbl}</span></span>`
        )
        .join("");
    ny.addEventListener("click", () => toggleLeaderboard(true));

    const lb = document.getElementById("lens-buttons");
    lb.innerHTML = LENSES.map(
      (l) =>
        `<button class="lens-btn${l.id === state.lens ? " active" : ""}" data-lens="${l.id}">
          <span class="lens-key">${l.key}</span><span>${l.name}</span>
        </button>`
    ).join("");
    lb.querySelectorAll(".lens-btn").forEach((btn) => {
      btn.addEventListener("click", () => setLens(btn.dataset.lens));
    });
    updateLensLegend();
  }

  function setLens(lensId) {
    if (!lensColors[lensId]) return;
    state.lens = lensId;
    document.querySelectorAll(".lens-btn").forEach((b) => b.classList.toggle("active", b.dataset.lens === lensId));
    updateLensLegend();
    needsRender = true;
  }

  function updateLensLegend() {
    const lens = LENSES.find((l) => l.id === state.lens);
    const el = document.getElementById("lens-legend");
    if (!lens) return;
    el.innerHTML =
      `<span class="leg-title">${lens.legendTitle}：</span>` +
      lens.legend
        .map(([col, txt]) => `<span class="leg-item"><span class="leg-swatch" style="background:${col}"></span>${txt}</span>`)
        .join("");
  }

  function updateTooltip(hid, clientX, clientY) {
    const tt = document.getElementById("hex-tooltip");
    if (hid < 0) {
      tt.hidden = true;
      return;
    }
    const city = DATA.cities[H.city[hid]];
    const prov = DATA.provinces[H.prov[hid]];
    const biome = DATA.biomes[H.biome[hid]];
    const sea = (H.flags[hid] & 1) !== 0;

    const specials = [];
    if (H.wonder[hid] >= 0) specials.push(`◆ 奇观：${DATA.wonders[H.wonder[hid]].name}`);
    if (H.pass[hid] >= 0) specials.push(`⛩ 雄关：${DATA.passes[H.pass[hid]].name}`);
    if (H.res[hid] >= 0) {
      const r = DATA.resources[H.res[hid]];
      specials.push(`${r.icon} 物产：${r.name}（${r.type}）`);
    }
    if (H.river_name[hid]) specials.push(`〰 水系：${H.river_name[hid]}`);
    const corr = [];
    if (H.flags[hid] & 8) corr.push("高铁干线");
    if (H.flags[hid] & 16) corr.push("丝绸之路");
    if (H.flags[hid] & 32) corr.push("大运河");
    if (corr.length) specials.push(`⇄ 动脉：${corr.join(" · ")}`);

    tt.innerHTML = `
      <div class="tt-head">
        <span class="tt-city">${city ? city.name : prov.name}</span>
        <span class="tt-prov">${prov ? prov.name : ""}</span>
      </div>
      <div class="tt-meta">${biome.name} · ${sea ? "近海" : `海拔 ${H.elev[hid]}m · 降水 ${H.precip[hid]}mm`}</div>
      <div class="tt-yields">
        <span style="color:var(--y-food)">🌾${H.food[hid]}</span>
        <span style="color:var(--y-prod)">⚙${H.prod[hid]}</span>
        <span style="color:var(--y-gold)">🪙${H.gold[hid]}</span>
        <span style="color:var(--y-sci)">🔬${H.sci[hid]}</span>
        <span style="color:var(--y-cul)">📜${H.cul[hid]}</span>
      </div>
      ${specials.length ? `<div class="tt-special">${specials.join("<br>")}</div>` : ""}
    `;
    tt.hidden = false;
    const left = Math.min(window.innerWidth - 300, clientX + 16);
    const top = Math.min(window.innerHeight - 170, Math.max(62, clientY + 14));
    tt.style.left = left + "px";
    tt.style.top = top + "px";
  }

  function renderInspectCard(hid) {
    const card = document.getElementById("inspect-card");
    const body = document.getElementById("inspect-body");
    if (hid < 0) {
      card.hidden = true;
      return;
    }
    const city = DATA.cities[H.city[hid]];
    const prov = DATA.provinces[H.prov[hid]];
    const biome = DATA.biomes[H.biome[hid]];
    const wonder = H.wonder[hid] >= 0 ? DATA.wonders[H.wonder[hid]] : null;
    const pass = H.pass[hid] >= 0 ? DATA.passes[H.pass[hid]] : null;
    const res = H.res[hid] >= 0 ? DATA.resources[H.res[hid]] : null;

    let stepName = "第三级阶梯（平原丘陵）";
    if (H.elev[hid] >= 3500) stepName = "第一级阶梯（青藏高原屋脊）";
    else if (H.elev[hid] >= 800) stepName = "第二级阶梯（高原与大盆地）";

    let calloutsHtml = "";
    if (wonder) {
      calloutsHtml += `
        <div class="ic-callout">
          <div class="ic-callout-title">◆ 中华奇观 · ${wonder.name}</div>
          <div class="ic-callout-sub">${wonder.era} ｜ ${wonder.yield}<br>${wonder.desc}</div>
        </div>`;
    }
    if (pass) {
      calloutsHtml += `
        <div class="ic-callout">
          <div class="ic-callout-title">⛩ 天下雄关 · ${pass.name}</div>
          <div class="ic-callout-sub">${pass.bonus}<br>${pass.note}</div>
        </div>`;
    }
    if (res) {
      calloutsHtml += `
        <div class="ic-callout">
          <div class="ic-callout-title">${res.icon} ${res.cat === "strategic" ? "战略资源" : res.cat === "luxury" ? "奢侈物产" : "丰产加成"} · ${res.name}</div>
          <div class="ic-callout-sub">品类：${res.type} ｜ 地块加成：${res.yield}</div>
        </div>`;
    }

    const corridors = [];
    if (H.river_name[hid]) corridors.push(`水系：${H.river_name[hid]}`);
    if (H.flags[hid] & 8) corridors.push("八纵八横高铁网");
    if (H.flags[hid] & 16) corridors.push("丝绸之路走廊");
    if (H.flags[hid] & 32) corridors.push("大运河水道");

    body.innerHTML = `
      <div class="ic-eyebrow">${prov.name} · 六角坐标 (${H.q[hid]}, ${H.r[hid]})</div>
      <div class="ic-title">${city ? city.name : prov.name}</div>
      <div class="ic-tag">${city && city.tag ? city.tag : biome.name}</div>

      <div class="ic-yield-grid">
        <div class="ic-yield-box"><span class="ic-yield-val" style="color:var(--y-food)">${H.food[hid]}</span><span class="ic-yield-lbl">🌾 粮食</span></div>
        <div class="ic-yield-box"><span class="ic-yield-val" style="color:var(--y-prod)">${H.prod[hid]}</span><span class="ic-yield-lbl">⚙ 生产力</span></div>
        <div class="ic-yield-box"><span class="ic-yield-val" style="color:var(--y-gold)">${H.gold[hid]}</span><span class="ic-yield-lbl">🪙 金币</span></div>
        <div class="ic-yield-box"><span class="ic-yield-val" style="color:var(--y-sci)">${H.sci[hid]}</span><span class="ic-yield-lbl">🔬 科技</span></div>
        <div class="ic-yield-box"><span class="ic-yield-val" style="color:var(--y-cul)">${H.cul[hid]}</span><span class="ic-yield-lbl">📜 文化</span></div>
      </div>

      ${calloutsHtml}

      <div class="ic-section">
        <div class="ic-sec-title">自然地理与气候实测（27.6km 六角格）</div>
        <div class="ic-kv-grid">
          <div class="ic-kv"><span>生态地貌</span><span>${biome.name}</span></div>
          <div class="ic-kv"><span>经纬坐标</span><span>${H.lon[hid]}°E, ${H.lat[hid]}°N</span></div>
          <div class="ic-kv"><span>平均海拔</span><span>${H.elev[hid]} m</span></div>
          <div class="ic-kv"><span>地势起伏</span><span>${H.relief[hid]} m</span></div>
          <div class="ic-kv"><span>年均降水</span><span>${H.precip[hid]} mm</span></div>
          <div class="ic-kv"><span>年均气温</span><span>${H.temp[hid]} °C</span></div>
        </div>
        <div style="font-size:11px;color:var(--text-secondary);margin-top:6px;">阶梯归属：${stepName}${corridors.length ? `<br>贯通脉络：${corridors.join(" · ")}` : ""}</div>
      </div>

      ${
        city
          ? `<div class="ic-section">
              <div class="ic-sec-title">所属城池实力（${city.name}）</div>
              <div class="ic-kv-grid">
                <div class="ic-kv"><span>地区 GDP</span><span>${city.gdp.toLocaleString()} 亿元</span></div>
                <div class="ic-kv"><span>常住人口</span><span>${city.pop.toLocaleString()} 万人</span></div>
                <div class="ic-kv"><span>文明市民</span><span>${city.civ_pop} 人口格</span></div>
                <div class="ic-kv"><span>辖境六角</span><span>${city.hex_count} 格</span></div>
                <div class="ic-kv"><span>科创指数</span><span>${city.sci} / 100</span></div>
                <div class="ic-kv"><span>制造指数</span><span>${city.ind} / 100</span></div>
              </div>
              ${city.uni ? `<div style="font-size:11.5px;color:#8cd8ff;margin-top:7px;">🎓 代表学府/科研：${city.uni}</div>` : ""}
            </div>`
          : ""
      }

      <div class="ic-section">
        <div class="ic-sec-title">所属省级全局（${prov.name}）</div>
        <div class="ic-kv-grid">
          <div class="ic-kv"><span>全省 GDP</span><span>${prov.gdp.toLocaleString()} 亿元</span></div>
          <div class="ic-kv"><span>全省人口</span><span>${prov.pop.toLocaleString()} 万人</span></div>
          <div class="ic-kv"><span>985 / 双一流</span><span>${prov.u985} / ${prov.udfc} 所</span></div>
          <div class="ic-kv"><span>省域奇观</span><span>${prov.wonders} 座</span></div>
        </div>
      </div>
    `;
    card.hidden = false;
  }

  // ========================================================================
  // Instant Search Engine (Cities, Provinces, Counties/Aliases, Wonders, Passes)
  // ========================================================================
  const searchIndex = [];
  for (const w of DATA.wonders) {
    searchIndex.push({
      title: w.name,
      sub: `${w.prov} · ${w.pref} ｜ ${w.yield}`,
      badge: "奇观",
      q: `${w.name} ${w.en} ${w.prov} ${w.pref}`.toLowerCase(),
      hid: w.hid,
      scale: 1.75,
      prio: 95,
    });
  }
  for (const sp of DATA.passes) {
    searchIndex.push({
      title: sp.name,
      sub: `${sp.prov} · ${sp.pref} ｜ ${sp.bonus}`,
      badge: "雄关",
      q: `${sp.name} ${sp.prov} ${sp.pref}`.toLowerCase(),
      hid: sp.hid,
      scale: 1.75,
      prio: 90,
    });
  }
  for (const al of DATA.aliases) {
    searchIndex.push({
      title: al.name,
      sub: `${al.pref} ｜ ${al.note}`,
      badge: "名城",
      q: `${al.name} ${al.aliases.join(" ")} ${al.pref}`.toLowerCase(),
      hid: al.hid,
      scale: 1.55,
      prio: 98,
    });
  }
  for (const c of DATA.cities) {
    searchIndex.push({
      title: c.name,
      sub: `${c.prov} · GDP ${c.gdp.toLocaleString()}亿 · 人口 ${c.pop}万${c.uni ? " · " + c.uni : ""}`,
      badge: c.capital ? "首府/直辖" : "城池",
      q: `${c.name} ${c.short} ${c.prov} ${c.uni} ${c.tag}`.toLowerCase(),
      hid: c.hid,
      scale: 1.45,
      prio: c.capital ? 88 : 75,
    });
  }
  for (const p of DATA.provinces) {
    searchIndex.push({
      title: p.name,
      sub: `${p.region} · 首府${p.capital} · GDP ${p.gdp.toLocaleString()}亿 · ${p.hexes}格`,
      badge: "省区",
      q: `${p.name} ${p.short} ${p.abbr} ${p.capital}`.toLowerCase(),
      hid: p.hid,
      scale: 0.58,
      prio: 70,
    });
  }

  function querySearch(raw) {
    const term = (raw || "").trim().toLowerCase();
    if (!term) return [];
    const scored = [];
    for (const item of searchIndex) {
      const idx = item.q.indexOf(term);
      if (idx === -1) continue;
      let score = item.prio;
      if (item.title.toLowerCase() === term || item.title.toLowerCase().startsWith(term)) score += 50;
      else if (idx === 0) score += 25;
      scored.push({ item, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 12).map((s) => s.item);
  }

  function setupSearch() {
    const input = document.getElementById("search-input");
    const dd = document.getElementById("search-dropdown");
    let currentItems = [];

    function renderDropdown(items) {
      currentItems = items;
      if (!items.length) {
        dd.hidden = true;
        return;
      }
      dd.innerHTML = items
        .map(
          (it, idx) => `
          <div class="search-item${idx === 0 ? " focused" : ""}" data-idx="${idx}">
            <div>
              <div class="si-title">${it.title}</div>
              <div class="si-sub">${it.sub}</div>
            </div>
            <span class="si-badge">${it.badge}</span>
          </div>`
        )
        .join("");
      dd.hidden = false;
      dd.querySelectorAll(".search-item").forEach((el) => {
        el.addEventListener("mousedown", (ev) => {
          ev.preventDefault();
          const chosen = currentItems[Number(el.dataset.idx)];
          if (chosen) {
            selectAndFocusHex(chosen.hid, chosen.scale);
            dd.hidden = true;
            input.blur();
          }
        });
      });
    }

    input.addEventListener("input", () => renderDropdown(querySearch(input.value)));
    input.addEventListener("focus", () => {
      if (input.value.trim()) renderDropdown(querySearch(input.value));
    });
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && currentItems.length > 0) {
        ev.preventDefault();
        selectAndFocusHex(currentItems[0].hid, currentItems[0].scale);
        dd.hidden = true;
        input.blur();
      } else if (ev.key === "Escape") {
        dd.hidden = true;
        input.blur();
      }
    });
    document.addEventListener("click", (ev) => {
      if (!ev.target.closest(".search-box")) dd.hidden = true;
    });
  }

  // ========================================================================
  // Sortable Leaderboard Drawer (34 Provinces | 384 Cities | 78 Wonders + 14 Passes)
  // ========================================================================
  function toggleLeaderboard(forceOpen) {
    const drawer = document.getElementById("leaderboard-drawer");
    state.drawerOpen = forceOpen !== undefined ? forceOpen : !state.drawerOpen;
    drawer.hidden = !state.drawerOpen;
    if (state.drawerOpen) renderLeaderboardContent();
  }

  function renderLeaderboardContent() {
    const sortBar = document.getElementById("drawer-sort-bar");
    const content = document.getElementById("drawer-content");

    if (state.drawerTab === "wonders") {
      sortBar.innerHTML = `<span style="color:var(--text-secondary);font-size:11.5px;">点击任意奇观或雄关即可飞往对应六角格并展开考据卡片</span>`;
      const rows = [
        ...DATA.wonders.map((w, i) => ({
          idx: i + 1,
          kind: w.cat === "ancient" ? "人文古迹" : w.cat === "natural" ? "自然奇观" : "大国重器",
          name: w.name,
          loc: `${w.prov} · ${w.pref}`,
          bonus: w.yield,
          era: w.era,
          hid: w.hid,
        })),
        ...DATA.passes.map((p, i) => ({
          idx: DATA.wonders.length + i + 1,
          kind: "天下雄关",
          name: p.name,
          loc: `${p.prov} · ${p.pref}`,
          bonus: p.bonus,
          era: "历代险隘",
          hid: p.hid,
        })),
      ];
      content.innerHTML = `
        <table class="civ-table">
          <thead><tr><th>#</th><th>名录</th><th>类别</th><th>所在政区</th><th>时代/属性</th><th>文明加成</th></tr></thead>
          <tbody>
            ${rows
              .map(
                (r) => `<tr data-hid="${r.hid}">
                  <td class="rank-num">${r.idx}</td>
                  <td style="font-weight:700;color:var(--gold-bright)">${r.name}</td>
                  <td>${r.kind}</td>
                  <td>${r.loc}</td>
                  <td style="color:var(--text-secondary)">${r.era}</td>
                  <td style="color:#8de3c4">${r.bonus}</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>`;
    } else if (state.drawerTab === "provinces") {
      const sorts = [
        ["gdp", "GDP总量"], ["pop", "常住人口"], ["udfc", "双一流高校"],
        ["food", "粮食总产"], ["prod", "总生产力"], ["sci", "总科技"], ["cul", "总文化"], ["hexes", "疆域格数"]
      ];
      sortBar.innerHTML = sorts
        .map(([k, lbl]) => `<button class="sort-chip${state.drawerSort === k ? " active" : ""}" data-sort="${k}">按${lbl}</button>`)
        .join("");

      const list = [...DATA.provinces];
      const yIdx = { food: 0, prod: 1, gold: 2, sci: 3, cul: 4 };
      list.sort((a, b) => {
        if (state.drawerSort in yIdx) return b.yields[yIdx[state.drawerSort]] - a.yields[yIdx[state.drawerSort]];
        return (b[state.drawerSort] || 0) - (a[state.drawerSort] || 0);
      });

      content.innerHTML = `
        <table class="civ-table">
          <thead><tr><th>#</th><th>省级行政区</th><th>首府</th><th>GDP(亿元)</th><th>人口(万)</th><th>双一流</th><th>粮食</th><th>生产</th><th>科技</th><th>奇观/格数</th></tr></thead>
          <tbody>
            ${list
              .map(
                (p, idx) => `<tr data-hid="${p.hid}" data-scale="0.58">
                  <td class="rank-num">${idx + 1}</td>
                  <td style="font-weight:700;color:var(--gold-bright)">${p.name}</td>
                  <td>${p.capital}</td>
                  <td>${p.gdp.toLocaleString()}</td>
                  <td>${p.pop.toLocaleString()}</td>
                  <td style="color:var(--y-sci)">${p.udfc} (${p.u985})</td>
                  <td style="color:var(--y-food)">${p.yields[0]}</td>
                  <td style="color:var(--y-prod)">${p.yields[1]}</td>
                  <td style="color:var(--y-sci)">${p.yields[3]}</td>
                  <td style="color:var(--text-secondary)">${p.wonders}座 / ${p.hexes}格</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>`;
    } else {
      const sorts = [
        ["gdp", "GDP总量"], ["pop", "常住人口"], ["sci", "科创指数"], ["ind", "制造指数"], ["hex_count", "辖境格数"]
      ];
      sortBar.innerHTML = sorts
        .map(([k, lbl]) => `<button class="sort-chip${state.drawerSort === k ? " active" : ""}" data-sort="${k}">按${lbl}</button>`)
        .join("");

      const list = [...DATA.cities].sort((a, b) => (b[state.drawerSort] || 0) - (a[state.drawerSort] || 0));
      content.innerHTML = `
        <table class="civ-table">
          <thead><tr><th>#</th><th>城池 / 州盟 / 岛屿</th><th>省区</th><th>GDP(亿元)</th><th>人口(万)</th><th>科创</th><th>制造</th><th>代表高校/定位</th></tr></thead>
          <tbody>
            ${list
              .map(
                (c, idx) => `<tr data-hid="${c.hid}" data-scale="1.45">
                  <td class="rank-num">${idx + 1}</td>
                  <td style="font-weight:700;color:var(--gold-bright)">${c.name}</td>
                  <td>${c.prov}</td>
                  <td>${c.gdp.toLocaleString()}</td>
                  <td>${c.pop.toLocaleString()}</td>
                  <td style="color:var(--y-sci)">${c.sci}</td>
                  <td style="color:var(--y-prod)">${c.ind}</td>
                  <td style="color:var(--text-secondary);max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${c.uni || c.tag}</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>`;
    }

    sortBar.querySelectorAll(".sort-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.drawerSort = btn.dataset.sort;
        renderLeaderboardContent();
      });
    });

    content.querySelectorAll("tbody tr").forEach((tr) => {
      tr.addEventListener("click", () => {
        const hid = Number(tr.dataset.hid);
        const sc = Number(tr.dataset.scale || 1.65);
        selectAndFocusHex(hid, sc);
      });
    });
  }

  // ========================================================================
  // Pointer, Wheel, Minimap & Keyboard Event Wiring
  // ========================================================================
  function setupInteractions() {
    let dragging = false;
    let dragMoved = false;
    let lastX = 0, lastY = 0;

    canvas.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      dragging = true;
      dragMoved = false;
      lastX = e.clientX;
      lastY = e.clientY;
      cam.anim = null;
    });

    window.addEventListener("mousemove", (e) => {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (dragging) {
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        if (Math.hypot(dx, dy) > 3) dragMoved = true;
        cam.x -= dx / cam.scale;
        cam.y += dy / cam.scale;
        lastX = e.clientX;
        lastY = e.clientY;
        needsRender = true;
        return;
      }

      if (sx >= 0 && sx <= viewW && sy >= 0 && sy <= viewH && e.target === canvas) {
        const [wx, wy] = screenToWorld(sx, sy);
        const hid = xyToHid(wx, wy);
        if (hid !== state.hoverHid) {
          state.hoverHid = hid;
          needsRender = true;
        }
        updateTooltip(hid, e.clientX, e.clientY);
      } else if (state.hoverHid !== -1) {
        state.hoverHid = -1;
        updateTooltip(-1, 0, 0);
        needsRender = true;
      }
    });

    window.addEventListener("mouseup", (e) => {
      if (!dragging) return;
      dragging = false;
      if (!dragMoved && e.target === canvas) {
        const rect = canvas.getBoundingClientRect();
        const [wx, wy] = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
        const hid = xyToHid(wx, wy);
        if (hid >= 0) {
          state.selectedHid = hid;
          renderInspectCard(hid);
          needsRender = true;
        } else {
          state.selectedHid = -1;
          document.getElementById("inspect-card").hidden = true;
          needsRender = true;
        }
      }
    });

    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        cam.anim = null;
        const rect = canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const [wxBefore, wyBefore] = screenToWorld(sx, sy);
        const factor = Math.exp(-e.deltaY * 0.0014);
        cam.scale = Math.max(cam.minScale, Math.min(cam.maxScale, cam.scale * factor));
        // Keep world point under cursor pinned!
        cam.x = wxBefore - (sx - viewW * 0.5) / cam.scale;
        cam.y = wyBefore + (sy - viewH * 0.5) / cam.scale;
        needsRender = true;
      },
      { passive: false }
    );

    // Touch 1-finger pan, 1-finger tap-to-inspect, and 2-finger midpoint pinch-to-zoom
    let touchDist = 0;
    let touchStartX = 0, touchStartY = 0, touchStartTime = 0;
    let touchMoved = false;
    let hadMultiTouch = false;

    canvas.addEventListener("touchstart", (e) => {
      cam.anim = null;
      if (e.touches.length === 1) {
        dragging = true;
        touchMoved = false;
        hadMultiTouch = false;
        touchStartX = lastX = e.touches[0].clientX;
        touchStartY = lastY = e.touches[0].clientY;
        touchStartTime = performance.now();
      } else if (e.touches.length >= 2) {
        dragging = false;
        hadMultiTouch = true;
        touchMoved = true;
        touchDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        lastX = (e.touches[0].clientX + e.touches[1].clientX) * 0.5;
        lastY = (e.touches[0].clientY + e.touches[1].clientY) * 0.5;
      }
    }, { passive: true });

    canvas.addEventListener("touchmove", (e) => {
      e.preventDefault();
      if (e.touches.length === 1 && dragging && !hadMultiTouch) {
        const cx = e.touches[0].clientX;
        const cy = e.touches[0].clientY;
        if (Math.hypot(cx - touchStartX, cy - touchStartY) > 8) touchMoved = true;
        const dx = cx - lastX;
        const dy = cy - lastY;
        cam.x -= dx / cam.scale;
        cam.y += dy / cam.scale;
        lastX = cx;
        lastY = cy;
        needsRender = true;
      } else if (e.touches.length >= 2 && touchDist > 0) {
        const rect = canvas.getBoundingClientRect();
        const midX = (e.touches[0].clientX + e.touches[1].clientX) * 0.5;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) * 0.5;
        const sx = midX - rect.left;
        const sy = midY - rect.top;
        const [wxBefore, wyBefore] = screenToWorld(sx, sy);

        const nd = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        cam.scale = Math.max(cam.minScale, Math.min(cam.maxScale, cam.scale * (nd / touchDist)));
        // Anchor world point at current finger midpoint (simultaneous pinch + 2-finger pan!)
        cam.x = wxBefore - (sx - viewW * 0.5) / cam.scale;
        cam.y = wyBefore + (sy - viewH * 0.5) / cam.scale;

        touchDist = nd;
        lastX = midX;
        lastY = midY;
        needsRender = true;
      }
    }, { passive: false });

    canvas.addEventListener("touchend", (e) => {
      if (e.touches.length === 0) {
        if (!touchMoved && !hadMultiTouch && performance.now() - touchStartTime < 500) {
          const rect = canvas.getBoundingClientRect();
          const [wx, wy] = screenToWorld(touchStartX - rect.left, touchStartY - rect.top);
          const hid = xyToHid(wx, wy);
          if (hid >= 0) {
            state.selectedHid = hid;
            renderInspectCard(hid);
          } else {
            state.selectedHid = -1;
            document.getElementById("inspect-card").hidden = true;
          }
          needsRender = true;
        }
        dragging = false;
        touchDist = 0;
      } else if (e.touches.length === 1) {
        lastX = e.touches[0].clientX;
        lastY = e.touches[0].clientY;
        dragging = true;
      }
    });

    // Minimap click/drag/touch jump
    function jumpFromMiniClient(clientX, clientY) {
      const r = miniCanvas.getBoundingClientRect();
      const px = ((clientX - r.left) / Math.max(1, r.width)) * MINI_W;
      const py = ((clientY - r.top) / Math.max(1, r.height)) * MINI_H;
      const [wx, wy] = miniToWorld(px, py);
      cam.anim = null;
      cam.x = wx;
      cam.y = wy;
      needsRender = true;
    }
    let miniDrag = false;
    miniCanvas.addEventListener("mousedown", (e) => { miniDrag = true; jumpFromMiniClient(e.clientX, e.clientY); });
    window.addEventListener("mousemove", (e) => { if (miniDrag) jumpFromMiniClient(e.clientX, e.clientY); });
    window.addEventListener("mouseup", () => { miniDrag = false; });
    miniCanvas.addEventListener("touchstart", (e) => {
      e.preventDefault();
      if (e.touches[0]) jumpFromMiniClient(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: false });
    miniCanvas.addEventListener("touchmove", (e) => {
      e.preventDefault();
      if (e.touches[0]) jumpFromMiniClient(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: false });

    const toggleMiniBtn = document.getElementById("toggle-minimap");
    if (toggleMiniBtn) {
      toggleMiniBtn.addEventListener("click", () => {
        const mc = document.getElementById("minimap-card");
        mc.classList.toggle("mobile-open");
        resizeCanvas();
      });
    }

    // Buttons & Toggles
    document.getElementById("btn-home").addEventListener("click", () => flyToPreset("all"));
    document.getElementById("btn-scs-focus").addEventListener("click", () => flyToPreset("scs"));
    document.querySelectorAll(".jump-chip").forEach((btn) => {
      btn.addEventListener("click", () => flyToPreset(btn.dataset.jump));
    });

    document.getElementById("zoom-in").addEventListener("click", () => flyToXY(cam.x, cam.y, cam.scale * 1.45, 220));
    document.getElementById("zoom-out").addEventListener("click", () => flyToXY(cam.x, cam.y, cam.scale / 1.45, 220));
    document.getElementById("zoom-reset").addEventListener("click", () => flyToPreset("all"));

    document.getElementById("inspect-close").addEventListener("click", () => {
      state.selectedHid = -1;
      document.getElementById("inspect-card").hidden = true;
      needsRender = true;
    });

    document.getElementById("btn-leaderboard").addEventListener("click", () => toggleLeaderboard());
    document.getElementById("drawer-close").addEventListener("click", () => toggleLeaderboard(false));
    document.querySelectorAll(".drawer-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        document.querySelectorAll(".drawer-tab").forEach((t) => t.classList.remove("active"));
        tab.classList.add("active");
        state.drawerTab = tab.dataset.tab;
        if (state.drawerTab === "cities" && !["gdp", "pop", "sci", "ind", "hex_count"].includes(state.drawerSort)) {
          state.drawerSort = "gdp";
        }
        renderLeaderboardContent();
      });
    });

    const bindToggle = (id, prop) => {
      const el = document.getElementById(id);
      el.addEventListener("click", () => {
        state[prop] = !state[prop];
        el.classList.toggle("active", state[prop]);
        needsRender = true;
      });
    };
    bindToggle("tog-wonders", "showWonders");
    bindToggle("tog-resources", "showResources");
    bindToggle("tog-borders", "showBorders");
    bindToggle("tog-labels", "showLabels");

    const helpModal = document.getElementById("help-modal");
    document.getElementById("btn-help").addEventListener("click", () => { helpModal.hidden = false; });
    document.getElementById("help-close").addEventListener("click", () => { helpModal.hidden = true; });
    helpModal.addEventListener("click", (e) => { if (e.target === helpModal) helpModal.hidden = true; });

    // Keyboard Shortcuts
    window.addEventListener("keydown", (e) => {
      if (e.target.tagName === "INPUT") return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        document.getElementById("search-input").focus();
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        document.getElementById("search-input").focus();
      } else if (e.key >= "1" && e.key <= "9") {
        const l = LENSES[Number(e.key) - 1];
        if (l) setLens(l.id);
      } else if (e.key === "0") {
        flyToPreset("all");
      } else if (e.key.toLowerCase() === "l") {
        toggleLeaderboard();
      } else if (e.key.toLowerCase() === "w") {
        document.getElementById("tog-wonders").click();
      } else if (e.key.toLowerCase() === "r") {
        document.getElementById("tog-resources").click();
      } else if (e.key.toLowerCase() === "b") {
        document.getElementById("tog-borders").click();
      } else if (e.key.toLowerCase() === "c") {
        document.getElementById("tog-labels").click();
      } else if (e.key === "?" || (e.shiftKey && e.key === "/")) {
        helpModal.hidden = !helpModal.hidden;
      } else if (e.key === "Escape") {
        helpModal.hidden = true;
        toggleLeaderboard(false);
      }
    });

    window.addEventListener("resize", () => resizeCanvas());
  }

  // ========================================================================
  // Animation Loop & Programmatic Inspection API (window.chinaCiv)
  // ========================================================================
  function frame(now) {
    if (cam.anim) {
      const u = Math.min(1, (now - cam.anim.t0) / cam.anim.dur);
      const ease = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
      cam.x = cam.anim.x0 + (cam.anim.x1 - cam.anim.x0) * ease;
      cam.y = cam.anim.y0 + (cam.anim.y1 - cam.anim.y0) * ease;
      cam.scale = cam.anim.s0 + (cam.anim.s1 - cam.anim.s0) * ease;
      if (u >= 1) cam.anim = null;
      needsRender = true;
    }
    if (needsRender) {
      needsRender = false;
      renderMainMap();
    }
    requestAnimationFrame(frame);
  }

  // Boot
  resizeCanvas();
  initTopYieldsAndLenses();
  setupSearch();
  setupInteractions();
  flyToPreset("all", true);
  renderMainMap();
  requestAnimationFrame(frame);

  // URL Query Deep-Linking (?lens=corridors&q=泉州) & Programmatic API
  const params = new URLSearchParams(window.location.search);
  if (params.get("lens")) setLens(params.get("lens"));
  if (params.get("preset")) flyToPreset(params.get("preset"), true);
  if (params.get("q")) {
    const hits = querySearch(params.get("q"));
    if (hits.length > 0) selectAndFocusHex(hits[0].hid, hits[0].scale, true);
  }
  if (params.get("board") === "1") toggleLeaderboard(true);

  window.chinaCiv = {
    meta: DATA.meta,
    setLens,
    flyToPreset,
    search: querySearch,
    focusQuery(q, instant = true) {
      const hits = querySearch(q);
      if (!hits.length) return null;
      selectAndFocusHex(hits[0].hid, hits[0].scale, instant);
      renderMainMap();
      return hits[0];
    },
    toggleLeaderboard,
    state,
    cam,
  };
})();
